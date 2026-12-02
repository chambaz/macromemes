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
use phoenix_rise::accounts::withdraw_queue::WithdrawQueueHeader;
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
use crate::math::{isolated_target, limit_price_ticks, mark_move_pnl, redeem_close_lots, redeem_payout};
use crate::phoenix::MARKET_ACTIVE;
use crate::state::{ISOLATED_SUBACCOUNT, WORLDVIEW_SEED, Worldview};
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
        let lots = redeem_close_lots(base, params.shares, supply);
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
    // Below the minimum mint, a redeem must take the holder's whole balance. Dust holders can
    // always exit in full, but nobody can wear the basket's leverage down with micro-redeems.
    if payout < worldview.min_mint && params.shares < TokenAccount::from_account_info(user_shares)?.amount() {
        return Err(MacroMemesError::RedeemTooSmall.into());
    }

    // The payout comes out of the cross account. Before withdrawing, move collateral from the
    // isolated account so that after the payout each account still holds its share of the
    // remaining equity (so neither is left near liquidation), and the cross account can pay.
    // Phoenix counts no unrealized profit as movable, so the move is capped at what it allows.
    let isolated_leg = worldview
        .legs
        .iter()
        .find(|leg| leg.subaccount == ISOLATED_SUBACCOUNT);
    let isolated_after = match (venue.traders.isolated, isolated_leg) {
        (Some(isolated), Some(leg)) => {
            let remaining = (i128::from(equity_after) - i128::from(payout)).max(0) as u64;
            let target = isolated_target(remaining, leg.weight_bps);
            let margin = venue.hawkeye.margin(isolated)?;
            let excess = (margin.equity.max(0) as u64).saturating_sub(target);
            let shortfall = payout.saturating_sub(venue.hawkeye.margin(venue.traders.cross)?.withdrawable);
            let amount = excess.max(shortfall).min(margin.withdrawable);
            if amount > 0 {
                transfer_collateral(&venue.phoenix, &authority, isolated, venue.traders.cross, amount)?;
            }
            Some((isolated, target))
        }
        _ => None,
    };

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
    // Anything short of the payout beyond Phoenix's withdrawal fee means it queued the request.
    if received == 0 || received.saturating_add(withdrawal_fee(withdraw_queue)?) < payout {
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
    // If the isolated leg lost, it now holds less than its share: top it up from the cross account.
    if let Some((isolated, target)) = isolated_after {
        let current = venue.hawkeye.equity(isolated)?.max(0) as u64;
        if target > current {
            let movable = venue.hawkeye.margin(venue.traders.cross)?.withdrawable;
            let amount = (target - current).min(movable);
            if amount > 0 {
                transfer_collateral(&venue.phoenix, &authority, venue.traders.cross, isolated, amount)?;
            }
        }
    }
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

/// Phoenix's fee for an immediate USDC withdrawal, from its withdraw queue header.
fn withdrawal_fee(withdraw_queue: &AccountInfo) -> Result<u64, ProgramError> {
    if !withdraw_queue.is_owned_by(&crate::phoenix::PHOENIX_PROGRAM_ID) {
        return Err(MacroMemesError::InvalidAccount.into());
    }
    let data = withdraw_queue.try_borrow_data()?;
    let header = WithdrawQueueHeader::try_from_account_bytes(&data)
        .map_err(|_| ProgramError::from(MacroMemesError::InvalidAccount))?;
    Ok(header.withdrawal_fee().as_inner())
}
