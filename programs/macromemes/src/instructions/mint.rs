//! `mint`: deposit USDC, open the depositor's share of each leg on Phoenix, mint shares.
//!
//! Pricing: shares = supply × (equity_after − equity_before_post) / equity_before_post, where
//! equity_before_post is the pre-mint equity revalued at the post-trade marks. The minter pays
//! their own slippage and fees, and their trades never revalue other holders.
//!
//! Accounts:
//! 0. user             signer, writable
//! 1. worldview
//! 2. share_mint       writable
//! 3. user_usdc        writable
//! 4. user_shares      writable: the user's token account for the share mint
//! 5. vault_usdc       writable
//! 6. vault_collateral writable
//!
//! Then the shared venue accounts (see `venue.rs`).

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, seeds};
use pinocchio_token::instructions::{MintTo, Transfer};
use pinocchio_token::state::Mint;

use crate::cpi::{
    Authority, Order, Vaults, ember_deposit, market_order, phoenix_deposit, transfer_to_isolated,
};
use crate::error::MacroMemesError;
use crate::math::{limit_price_ticks, mark_move_pnl, open_side, order_base_lots, shares_to_mint};
use crate::phoenix::{MARKET_ACTIVE, Position};
use crate::state::{BPS, ISOLATED_SUBACCOUNT, LEG_COUNT, WORLDVIEW_SEED, Worldview};
use crate::venue::Venue;

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct MintParams {
    /// USDC atoms to deposit.
    pub usdc_in: u64,
    /// Fails if fewer shares would be minted.
    pub min_shares_out: u64,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let params = MintParams::try_from_slice(data)
        .map_err(|_| ProgramError::from(MacroMemesError::InvalidInstructionData))?;
    let [
        user,
        worldview_account,
        share_mint,
        user_usdc,
        user_shares,
        vault_usdc,
        vault_collateral,
        rest @ ..,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !user.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let worldview = Worldview::load(worldview_account)?;
    if worldview.paused {
        return Err(MacroMemesError::Paused.into());
    }
    if share_mint.key() != &worldview.share_mint
        || vault_usdc.key() != &worldview.vault_usdc
        || vault_collateral.key() != &worldview.vault_collateral
    {
        return Err(MacroMemesError::InvalidAccount.into());
    }
    if params.usdc_in < worldview.min_mint {
        return Err(MacroMemesError::InvalidAmount.into());
    }
    let venue = Venue::parse(
        rest,
        worldview_account.key(),
        &worldview,
        params.global_trader_index_count,
        params.active_trader_buffer_count,
    )?;
    if venue.legs.iter().any(|leg| leg.market.status != MARKET_ACTIVE) {
        return Err(MacroMemesError::MarketNotActive.into());
    }

    // Snapshot before any money moves.
    let equity_before = venue.traders.equity(&venue.hawkeye)?;
    let before = positions(&venue, &worldview)?;
    if i128::from(equity_before) + i128::from(params.usdc_in) > i128::from(worldview.deposit_cap) {
        return Err(MacroMemesError::DepositCapExceeded.into());
    }

    // Move the deposit into Phoenix: user → vault USDC → Ember collateral → cross account.
    Transfer {
        from: user_usdc,
        to: vault_usdc,
        authority: user,
        amount: params.usdc_in,
    }
    .invoke()?;
    let bump = [worldview.bump];
    let seeds = seeds!(WORLDVIEW_SEED, worldview.symbol(), &bump);
    let signer = [Signer::from(&seeds)];
    let authority = Authority {
        worldview: worldview_account,
        signer: &signer,
    };
    let vaults = Vaults {
        usdc: vault_usdc,
        collateral: vault_collateral,
    };
    ember_deposit(&venue.ember, &authority, &vaults, params.usdc_in)?;
    phoenix_deposit(
        &venue.phoenix,
        &authority,
        &vaults,
        venue.token_program,
        venue.traders.cross,
        params.usdc_in,
    )?;
    if let (Some(isolated), Some(leg)) = (
        venue.traders.isolated,
        worldview
            .legs
            .iter()
            .find(|leg| leg.subaccount == ISOLATED_SUBACCOUNT),
    ) {
        // The isolated account gets its leg's share of collateral, so it runs at the same leverage.
        let amount = u128::from(params.usdc_in) * u128::from(leg.weight_bps.unsigned_abs()) / BPS as u128;
        transfer_to_isolated(
            &venue.phoenix,
            &authority,
            venue.traders.cross,
            isolated,
            amount as u64,
        )?;
    }

    // Open the minter's share of each leg: fill-or-kill, limited to max slippage from the index.
    for (leg, accounts) in worldview.legs.iter().zip(&venue.legs) {
        let prices = venue.hawkeye.prices(accounts.orderbook, accounts.spline)?;
        let base_lots = order_base_lots(
            params.usdc_in,
            worldview.leverage_bps,
            leg.weight_bps,
            prices.mark_ticks,
            accounts.market.tick_size,
        )?;
        if base_lots == 0 {
            return Err(MacroMemesError::MintTooSmall.into());
        }
        let side = open_side(leg.weight_bps);
        let order = Order {
            side,
            base_lots,
            limit_ticks: limit_price_ticks(prices.index_ticks, worldview.max_slippage_bps, side)?,
            reduce_only: false,
        };
        market_order(
            &venue.phoenix,
            &authority,
            venue.traders.for_leg(leg),
            accounts.orderbook,
            accounts.spline,
            &order,
        )?;
    }

    // Price the shares with old positions revalued at the new marks.
    let equity_after = venue.traders.equity(&venue.hawkeye)?;
    let after = positions(&venue, &worldview)?;
    let mut equity_before_post = equity_before;
    for ((old, new), accounts) in before.iter().zip(&after).zip(&venue.legs) {
        let pnl = mark_move_pnl(
            old.base_lots,
            old.mark_ticks,
            new.mark_ticks,
            accounts.market.tick_size,
        )?;
        equity_before_post = equity_before_post
            .checked_add(pnl)
            .ok_or(MacroMemesError::MathOverflow)?;
    }
    let supply = Mint::from_account_info(share_mint)?.supply();
    let shares = shares_to_mint(supply, equity_before_post, equity_after)?;
    if shares < params.min_shares_out {
        return Err(MacroMemesError::SlippageExceeded.into());
    }
    MintTo {
        mint: share_mint,
        account: user_shares,
        mint_authority: worldview_account,
        amount: shares,
    }
    .invoke_signed(&signer)
}

/// Each leg's position on the trader account that holds it.
pub(crate) fn positions(venue: &Venue, worldview: &Worldview) -> Result<[Position; LEG_COUNT], ProgramError> {
    let mut out = [Position::default(); LEG_COUNT];
    for (leg, slot) in worldview.legs.iter().zip(out.iter_mut()) {
        *slot = venue.hawkeye.position(venue.traders.for_leg(leg), leg.asset_id)?;
    }
    Ok(out)
}
