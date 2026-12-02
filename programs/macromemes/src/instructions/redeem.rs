//! `redeem`: burn shares, close the redeemer's share of each leg, pay out USDC.
//!
//! Payout: the pro-rata share of the equity (revalued at post-trade marks) minus the redeemer's
//! own closing costs and Phoenix's withdrawal fee. The remaining holders keep exactly their
//! pro-rata share. If Phoenix would queue the withdrawal, the redeem fails instead.
//!
//! Redeem is never paused, and a leg with no position is skipped whatever its market status.
//!
//! Accounts:
//! 0. user             signer, writable
//! 1. worldview
//! 2. share_mint       writable
//! 3. user_shares      writable
//! 4. user_usdc        writable
//! 5. vault_usdc       writable
//! 6. vault_collateral writable
//! 7. withdraw_queue   writable: Phoenix's withdrawal queue
//!
//! Then the shared venue accounts (see `venue.rs`).

use borsh::{BorshDeserialize, BorshSerialize};
use phoenix_rise::ix::types::Side;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, seeds};
use pinocchio_token::instructions::{Burn, Transfer};
use pinocchio_token::state::{Mint, TokenAccount};

use crate::cpi::{
    Authority, Order, Vaults, ember_withdraw, market_order, phoenix_deposit, phoenix_withdraw,
    transfer_collateral,
};
use crate::error::MacroMemesError;
use crate::instructions::mint::positions;
use crate::math::{limit_price_ticks, mark_move_pnl, redeem_payout};
use crate::phoenix::MARKET_ACTIVE;
use crate::state::{WORLDVIEW_SEED, Worldview};
use crate::venue::Venue;

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct RedeemParams {
    pub shares: u64,
    /// Fails if the user would receive less USDC (atoms).
    pub min_usdc_out: u64,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let params = RedeemParams::try_from_slice(data)
        .map_err(|_| ProgramError::from(MacroMemesError::InvalidInstructionData))?;
    let [
        user,
        worldview_account,
        share_mint,
        user_shares,
        user_usdc,
        vault_usdc,
        vault_collateral,
        withdraw_queue,
        rest @ ..,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !user.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    // Redeem is never paused: holders can always exit.
    let worldview = Worldview::load(worldview_account)?;
    if share_mint.key() != &worldview.share_mint
        || vault_usdc.key() != &worldview.vault_usdc
        || vault_collateral.key() != &worldview.vault_collateral
    {
        return Err(MacroMemesError::InvalidAccount.into());
    }
    let supply = Mint::from_account_info(share_mint)?.supply();
    if params.shares == 0 || params.shares > supply {
        return Err(MacroMemesError::InvalidAmount.into());
    }
    let venue = Venue::parse(
        rest,
        worldview_account.key(),
        &worldview,
        params.global_trader_index_count,
        params.active_trader_buffer_count,
    )?;

    let equity_before = venue.traders.equity(&venue.hawkeye)?;
    let before = positions(&venue, &worldview)?;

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

    // Close the redeemer's share of each leg. Rounding down leaves any dust with the holders
    // who stay; the last redeemer closes everything.
    for ((leg, position), accounts) in worldview.legs.iter().zip(&before).zip(&venue.legs) {
        let base = position.base_lots.unsigned_abs();
        if base == 0 {
            // Nothing to close: for example a leg Phoenix has settled. Its market's status
            // does not matter, so a delisted leg cannot block exits.
            continue;
        }
        let lots = if params.shares == supply {
            base
        } else {
            (u128::from(base) * u128::from(params.shares) / u128::from(supply)) as u64
        };
        if lots == 0 {
            // Otherwise the redeemer takes equity without paying to close any position.
            return Err(MacroMemesError::RedeemTooSmall.into());
        }
        if accounts.market.status != MARKET_ACTIVE {
            return Err(MacroMemesError::MarketNotActive.into());
        }
        let side = if position.base_lots > 0 {
            Side::Ask
        } else {
            Side::Bid
        };
        let prices = venue.hawkeye.prices(accounts.orderbook, accounts.spline)?;
        let order = Order {
            side,
            base_lots: lots,
            limit_ticks: limit_price_ticks(prices.index_ticks, worldview.max_slippage_bps, side)?,
            reduce_only: true,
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

    // Price the payout with the old positions revalued at the new marks.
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
    let payout = redeem_payout(params.shares, supply, equity_before_post, equity_after)?;
    if payout == 0 {
        return Err(MacroMemesError::InvalidAmount.into());
    }

    // The payout comes out of the cross account. Its share of the isolated equity may sit in the
    // isolated account (and Phoenix counts no unrealized profit as withdrawable), so move any
    // shortfall across first.
    if let Some(isolated) = venue.traders.isolated {
        let available = venue.hawkeye.margin(venue.traders.cross)?.withdrawable;
        if payout > available {
            let movable = venue.hawkeye.margin(isolated)?.withdrawable;
            let amount = (payout - available).min(movable);
            if amount > 0 {
                transfer_collateral(&venue.phoenix, &authority, isolated, venue.traders.cross, amount)?;
            }
        }
    }

    // Withdraw. A queued withdrawal delivers nothing now: fail rather than burn shares for it.
    let collateral_before = TokenAccount::from_account_info(vault_collateral)?.amount();
    phoenix_withdraw(
        &venue.phoenix,
        &authority,
        &vaults,
        venue.token_program,
        venue.traders.cross,
        withdraw_queue,
        payout,
    )?;
    let received = TokenAccount::from_account_info(vault_collateral)?.amount() - collateral_before;
    if received == 0 {
        return Err(MacroMemesError::WithdrawalQueued.into());
    }
    // The redeemer pays Phoenix's withdrawal fee, whichever way Phoenix takes it: from the
    // amount sent (received < payout) or from the account (equity fell by more than payout).
    // A fee taken from the account is put back, so the remaining holders lose exactly `payout`.
    let equity_final = venue.traders.equity(&venue.hawkeye)?;
    let excess = (i128::from(equity_after) - i128::from(equity_final) - i128::from(payout)).max(0) as u64;
    if excess > 0 {
        phoenix_deposit(
            &venue.phoenix,
            &authority,
            &vaults,
            venue.token_program,
            venue.traders.cross,
            excess,
        )?;
    }
    let to_user = received
        .checked_sub(excess)
        .ok_or(MacroMemesError::SlippageExceeded)?;
    if to_user == 0 || to_user < params.min_usdc_out {
        return Err(MacroMemesError::SlippageExceeded.into());
    }

    ember_withdraw(&venue.ember, &authority, &vaults, to_user)?;
    Transfer {
        from: vault_usdc,
        to: user_usdc,
        authority: worldview_account,
        amount: to_user,
    }
    .invoke_signed(&signer)?;
    Burn {
        account: user_shares,
        mint: share_mint,
        authority: user,
        amount: params.shares,
    }
    .invoke()
}
