//! `initialize_worldview`: create the worldview state, its share mint and, for each isolated
//! leg, its own isolated Phoenix subaccount.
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
//! 7. dead_shares      writable: worldview's share associated token account (holds `DEAD_SHARES`)
//! 8. system_program
//! 9. token_program
//! 10. associated_token_program
//! 11. program_data     this program's ProgramData account: the admin must be its upgrade authority
//!
//! Only when a leg is isolated:
//! 12. phoenix_program
//! 13. phoenix_log_authority
//! 14. phoenix_global_config
//! 15. cross_trader     Phoenix trader PDA, subaccount 0 (must exist)
//! Then one isolated trader PDA (writable) per isolated leg, in leg order, at that leg's
//! subaccount; then the global_trader_index accounts (count in params).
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
    ASSOCIATED_TOKEN_PROGRAM_ID, BPS, CROSS_SUBACCOUNT, Leg, MAX_ISOLATED_SUBACCOUNT, MAX_LEGS,
    MAX_LEVERAGE_BPS, MAX_MIN_MINT, MAX_SLIPPAGE_BPS, MAX_SYMBOL_LEN, MIN_SLIPPAGE_BPS, MINT_SEED,
    SHARE_DECIMALS, WORLDVIEW_SEED, Worldview, associated_token_address, mint_address,
    phoenix_trader_address, worldview_address,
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
    /// 1 to `MAX_LEGS` legs.
    pub legs: Vec<Leg>,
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
        dead_shares,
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
        || dead_shares.key() != &associated_token_address(&worldview_key, &mint_key)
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
    for (vault, mint) in [
        (vault_usdc, usdc_mint),
        (vault_collateral, collateral_mint),
        (dead_shares, share_mint),
    ] {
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
        &params.legs,
    )
    .store(worldview)?;

    if params.legs.iter().any(Leg::is_isolated) {
        register_isolated_subaccounts(
            admin,
            worldview,
            system_program,
            rest,
            &params.legs,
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
    if !(MIN_SLIPPAGE_BPS..=MAX_SLIPPAGE_BPS).contains(&params.max_slippage_bps) {
        return Err(MacroMemesError::InvalidSlippage.into());
    }
    if params.min_mint > MAX_MIN_MINT {
        return Err(MacroMemesError::InvalidAmount.into());
    }
    let legs = &params.legs;
    if legs.is_empty() || legs.len() > MAX_LEGS {
        return Err(MacroMemesError::InvalidLegs.into());
    }
    let mut weights = 0i64;
    for (i, leg) in legs.iter().enumerate() {
        let earlier = &legs[..i];
        // A Phoenix isolated account holds exactly one position, so each isolated leg has its own.
        let valid_subaccount = leg.subaccount == CROSS_SUBACCOUNT
            || (leg.subaccount <= MAX_ISOLATED_SUBACCOUNT
                && earlier.iter().all(|other| other.subaccount != leg.subaccount));
        if leg.weight_bps == 0
            || !valid_subaccount
            || earlier.iter().any(|other| other.asset_id == leg.asset_id)
        {
            return Err(MacroMemesError::InvalidLegs.into());
        }
        weights += i64::from(leg.weight_bps).abs();
    }
    if weights != BPS {
        return Err(MacroMemesError::InvalidLegs.into());
    }
    Ok(())
}

/// Registers each isolated leg's Phoenix subaccount and copies the cross account's capabilities
/// (trading, deposit, withdraw) to it.
fn register_isolated_subaccounts(
    admin: &AccountInfo,
    worldview: &AccountInfo,
    system_program: &AccountInfo,
    accounts: &[AccountInfo],
    legs: &[Leg],
    global_trader_index_count: usize,
    worldview_signer: &[Signer],
) -> ProgramResult {
    let [
        phoenix_program,
        log_authority,
        global_config,
        cross_trader,
        rest @ ..,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let isolated_count = legs.iter().filter(|leg| leg.is_isolated()).count();
    if rest.len() != isolated_count + global_trader_index_count {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let (isolated_traders, global_trader_index) = rest.split_at(isolated_count);
    if phoenix_program.key() != &ix::PHOENIX_PROGRAM_ID.to_bytes() {
        return Err(MacroMemesError::InvalidProgram.into());
    }
    if cross_trader.key() != &phoenix_trader_address(worldview.key(), CROSS_SUBACCOUNT) {
        return Err(MacroMemesError::InvalidAccount.into());
    }
    if cross_trader.data_is_empty() || !cross_trader.is_owned_by(&ix::PHOENIX_PROGRAM_ID.to_bytes()) {
        return Err(MacroMemesError::MissingTraderAccount.into());
    }

    for (leg, isolated_trader) in legs.iter().filter(|leg| leg.is_isolated()).zip(isolated_traders) {
        if isolated_trader.key() != &phoenix_trader_address(worldview.key(), leg.subaccount) {
            return Err(MacroMemesError::InvalidAccount.into());
        }
        register_subaccount(
            admin,
            worldview,
            system_program,
            phoenix_program,
            log_authority,
            global_config,
            isolated_trader,
            leg.subaccount,
        )?;
        sync_subaccount(
            worldview,
            phoenix_program,
            log_authority,
            global_config,
            cross_trader,
            isolated_trader,
            global_trader_index,
            worldview_signer,
        )?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
#[inline(never)]
fn register_subaccount(
    admin: &AccountInfo,
    worldview: &AccountInfo,
    system_program: &AccountInfo,
    phoenix_program: &AccountInfo,
    log_authority: &AccountInfo,
    global_config: &AccountInfo,
    trader_account: &AccountInfo,
    subaccount: u8,
) -> ProgramResult {
    let mut scratch = ix::cpi::CpiScratch::<
        { ix::cpi::phoenix::RegisterTrader::ACCOUNT_COUNT },
        { ix::cpi::phoenix::RegisterTrader::DATA_LEN },
    >::new(phoenix_program);
    ix::cpi::phoenix::RegisterTrader {
        phoenix_program,
        log_authority,
        global_config,
        payer: admin,
        trader: worldview,
        trader_account,
        system_program,
    }
    .invoke(
        ix::cpi::phoenix::RegisterTraderArgs {
            // Phoenix isolated accounts hold exactly one position.
            max_positions: 1,
            trader_preference_bits: 0,
            trader_pda_index: 0,
            subaccount_index: subaccount,
        },
        &mut scratch,
    )
}

#[allow(clippy::too_many_arguments)]
#[inline(never)]
fn sync_subaccount(
    worldview: &AccountInfo,
    phoenix_program: &AccountInfo,
    log_authority: &AccountInfo,
    global_config: &AccountInfo,
    cross_trader: &AccountInfo,
    isolated_trader: &AccountInfo,
    global_trader_index: &[AccountInfo],
    worldview_signer: &[Signer],
) -> ProgramResult {
    let mut scratch = ix::cpi::CpiScratch::<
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
        global_trader_index,
    }
    .invoke_signed(
        ix::cpi::phoenix::SyncParentToChildArgs,
        worldview_signer,
        &mut scratch,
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
