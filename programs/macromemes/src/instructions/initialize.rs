//! `initialize_worldview`: create the worldview state, its share mint and, for a commodity leg,
//! the isolated Phoenix subaccount.
//!
//! Precondition: the worldview PDA's cross-margin Phoenix trader account (subaccount 0) already
//! exists. On mainnet it is created by Phoenix's onboarding API, which must co-sign.
//!
//! Accounts:
//! 0. admin            signer, writable: pays rent, becomes the worldview admin
//! 1. worldview        writable: PDA ["worldview", symbol]
//! 2. share_mint       writable: PDA ["mint", worldview]
//! 3. usdc_mint
//! 4. collateral_mint  Phoenix collateral (Ember canonical) mint
//! 5. vault_usdc       writable: worldview's USDC associated token account
//! 6. vault_collateral writable: worldview's collateral associated token account
//! 7. system_program
//! 8. token_program
//! 9. associated_token_program
//! 10. program_data     this program's ProgramData account: the admin must be its upgrade authority
//!
//! Only when a leg uses the isolated subaccount:
//! 11. phoenix_program
//! 12. phoenix_log_authority
//! 13. phoenix_global_config
//! 14. cross_trader     Phoenix trader PDA, subaccount 0 (must exist)
//! 15. isolated_trader  writable: Phoenix trader PDA, subaccount 1
//! 16.. global_trader_index accounts (count in params)
//!
//! Only the upgrade authority can initialize: otherwise anyone could claim a symbol (and an
//! already-onboarded worldview PDA) before the team does.

use borsh::{BorshDeserialize, BorshSerialize};
use phoenix_rise::ix;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::{ProgramResult, seeds};
use pinocchio_token::instructions::InitializeMint2;
use pinocchio_token::state::Mint;

use crate::accounts::{create_associated_token_account, create_pda_account};
use crate::error::MacroMemesError;
use crate::state::{
    ASSOCIATED_TOKEN_PROGRAM_ID, BPS, CROSS_SUBACCOUNT, ISOLATED_SUBACCOUNT, LEG_COUNT, Leg,
    MAX_LEVERAGE_BPS, MAX_SLIPPAGE_BPS, MAX_SYMBOL_LEN, MINT_SEED, SHARE_DECIMALS, WORLDVIEW_SEED, Worldview,
    associated_token_address, mint_address, phoenix_trader_address, worldview_address,
};

/// Mint and redeem check each leg's order book against its `asset_id`, so a wrong pairing fails
/// there rather than mispricing.
#[derive(BorshSerialize, BorshDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct InitializeParams {
    pub symbol: Vec<u8>,
    pub keeper: Pubkey,
    pub leverage_bps: u16,
    pub max_slippage_bps: u16,
    pub deposit_cap: u64,
    pub min_mint: u64,
    pub legs: [Leg; LEG_COUNT],
    pub global_trader_index_count: u8,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let params = InitializeParams::try_from_slice(data)
        .map_err(|_| ProgramError::from(MacroMemesError::InvalidInstructionData))?;
    let [
        admin,
        worldview,
        share_mint,
        usdc_mint,
        collateral_mint,
        vault_usdc,
        vault_collateral,
        system_program,
        token_program,
        associated_token_program,
        program_data,
        rest @ ..,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    validate_params(&params)?;
    if !admin.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if !is_upgrade_authority(program_data, admin.key())? {
        return Err(MacroMemesError::Unauthorized.into());
    }
    if system_program.key() != &pinocchio_system::ID
        || token_program.key() != &pinocchio_token::ID
        || associated_token_program.key() != &ASSOCIATED_TOKEN_PROGRAM_ID
    {
        return Err(MacroMemesError::InvalidProgram.into());
    }
    let (worldview_key, bump) = worldview_address(&params.symbol);
    let (mint_key, mint_bump) = mint_address(&worldview_key);
    if worldview.key() != &worldview_key
        || share_mint.key() != &mint_key
        || vault_usdc.key() != &associated_token_address(&worldview_key, usdc_mint.key())
        || vault_collateral.key() != &associated_token_address(&worldview_key, collateral_mint.key())
    {
        return Err(MacroMemesError::InvalidAccount.into());
    }

    let bump_seed = [bump];
    let worldview_seeds = seeds!(WORLDVIEW_SEED, params.symbol.as_slice(), &bump_seed);
    let worldview_signer = [Signer::from(&worldview_seeds)];
    create_pda_account(admin, worldview, Worldview::LEN, &crate::ID, &worldview_signer)?;

    let mint_bump_seed = [mint_bump];
    let mint_seeds = seeds!(MINT_SEED, &worldview_key, &mint_bump_seed);
    create_pda_account(
        admin,
        share_mint,
        Mint::LEN,
        &pinocchio_token::ID,
        &[Signer::from(&mint_seeds)],
    )?;
    InitializeMint2 {
        mint: share_mint,
        decimals: SHARE_DECIMALS,
        mint_authority: &worldview_key,
        freeze_authority: None,
    }
    .invoke()?;
    for (vault, mint) in [(vault_usdc, usdc_mint), (vault_collateral, collateral_mint)] {
        create_associated_token_account(
            admin,
            vault,
            worldview,
            mint,
            system_program,
            token_program,
            associated_token_program,
        )?;
    }

    Worldview::new(
        &params.symbol,
        bump,
        mint_bump,
        *admin.key(),
        params.keeper,
        mint_key,
        *vault_usdc.key(),
        *vault_collateral.key(),
        params.leverage_bps,
        params.max_slippage_bps,
        params.deposit_cap,
        params.min_mint,
        params.legs,
    )
    .store(worldview)?;

    if params
        .legs
        .iter()
        .any(|leg| leg.subaccount == ISOLATED_SUBACCOUNT)
    {
        register_isolated_subaccount(
            admin,
            worldview,
            system_program,
            rest,
            params.global_trader_index_count as usize,
            &worldview_signer,
        )?;
    }
    Ok(())
}

fn validate_params(params: &InitializeParams) -> ProgramResult {
    let symbol = &params.symbol;
    if symbol.is_empty()
        || symbol.len() > MAX_SYMBOL_LEN
        || !symbol
            .iter()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
    {
        return Err(MacroMemesError::InvalidSymbol.into());
    }
    if params.leverage_bps == 0 || params.leverage_bps > MAX_LEVERAGE_BPS {
        return Err(MacroMemesError::InvalidLeverage.into());
    }
    if params.max_slippage_bps == 0 || params.max_slippage_bps > MAX_SLIPPAGE_BPS {
        return Err(MacroMemesError::InvalidSlippage.into());
    }
    let [a, b] = &params.legs;
    let weights = i64::from(a.weight_bps).abs() + i64::from(b.weight_bps).abs();
    let valid_subaccount = |leg: &Leg| matches!(leg.subaccount, CROSS_SUBACCOUNT | ISOLATED_SUBACCOUNT);
    // An isolated account holds one position, so at most one leg may use it.
    let isolated_legs = params
        .legs
        .iter()
        .filter(|leg| leg.subaccount == ISOLATED_SUBACCOUNT)
        .count();
    if a.weight_bps == 0
        || b.weight_bps == 0
        || weights != BPS
        || a.asset_id == b.asset_id
        || !valid_subaccount(a)
        || !valid_subaccount(b)
        || isolated_legs > 1
    {
        return Err(MacroMemesError::InvalidLegs.into());
    }
    Ok(())
}

fn register_isolated_subaccount(
    admin: &AccountInfo,
    worldview: &AccountInfo,
    system_program: &AccountInfo,
    accounts: &[AccountInfo],
    global_trader_index_count: usize,
    worldview_signer: &[Signer],
) -> ProgramResult {
    let [
        phoenix_program,
        log_authority,
        global_config,
        cross_trader,
        isolated_trader,
        rest @ ..,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if rest.len() != global_trader_index_count {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    if phoenix_program.key() != &ix::PHOENIX_PROGRAM_ID.to_bytes() {
        return Err(MacroMemesError::InvalidProgram.into());
    }
    if cross_trader.key() != &phoenix_trader_address(worldview.key(), CROSS_SUBACCOUNT)
        || isolated_trader.key() != &phoenix_trader_address(worldview.key(), ISOLATED_SUBACCOUNT)
    {
        return Err(MacroMemesError::InvalidAccount.into());
    }
    if cross_trader.data_is_empty() || !cross_trader.is_owned_by(&ix::PHOENIX_PROGRAM_ID.to_bytes()) {
        return Err(MacroMemesError::MissingTraderAccount.into());
    }

    let mut register_scratch = ix::cpi::CpiScratch::<
        { ix::cpi::phoenix::RegisterTrader::ACCOUNT_COUNT },
        { ix::cpi::phoenix::RegisterTrader::DATA_LEN },
    >::new(phoenix_program);
    ix::cpi::phoenix::RegisterTrader {
        phoenix_program,
        log_authority,
        global_config,
        payer: admin,
        trader: worldview,
        trader_account: isolated_trader,
        system_program,
    }
    .invoke(
        ix::cpi::phoenix::RegisterTraderArgs {
            // Phoenix isolated accounts hold exactly one position.
            max_positions: 1,
            trader_preference_bits: 0,
            trader_pda_index: 0,
            subaccount_index: ISOLATED_SUBACCOUNT,
        },
        &mut register_scratch,
    )?;

    // Copies the cross account's capabilities (trading, deposit, withdraw) to the isolated account.
    let mut sync_scratch = ix::cpi::CpiScratch::<
        { crate::MAX_CPI_ACCOUNTS },
        { ix::cpi::phoenix::SyncParentToChild::DATA_LEN },
    >::new(phoenix_program);
    ix::cpi::phoenix::SyncParentToChild {
        phoenix_program,
        log_authority,
        global_config,
        trader_wallet: worldview,
        parent_trader_account: cross_trader,
        child_trader_account: isolated_trader,
        global_trader_index: rest,
    }
    .invoke_signed(
        ix::cpi::phoenix::SyncParentToChildArgs,
        worldview_signer,
        &mut sync_scratch,
    )
}

/// BPF upgradeable loader, which owns each deployed program's ProgramData account.
const UPGRADEABLE_LOADER: Pubkey = pinocchio_pubkey::pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");

/// True if `program_data` is this program's ProgramData account and `authority` its upgrade
/// authority. Layout: u32 tag (3 = ProgramData), u64 slot, Option<Pubkey> authority.
fn is_upgrade_authority(program_data: &AccountInfo, authority: &Pubkey) -> Result<bool, ProgramError> {
    let expected = crate::state::find_program_address(&[&crate::ID], &UPGRADEABLE_LOADER).0;
    if program_data.key() != &expected || !program_data.is_owned_by(&UPGRADEABLE_LOADER) {
        return Err(MacroMemesError::InvalidAccount.into());
    }
    let data = program_data.try_borrow_data()?;
    if data.len() < 45 || data[..4] != 3u32.to_le_bytes() {
        return Err(MacroMemesError::InvalidAccount.into());
    }
    Ok(data[12] == 1 && &data[13..45] == authority)
}
