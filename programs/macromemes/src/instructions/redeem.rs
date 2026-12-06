//! `redeem`: burn shares, close the redeemer's share of every leg, pay out USDC.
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
use pinocchio::program::set_return_data;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, seeds};
use pinocchio_token::instructions::{Burn, Transfer};
use pinocchio_token::state::{Mint, TokenAccount};

use crate::collateral::{release_isolated, top_up_isolated};
use crate::cpi::{Authority, Order, Vaults, ember_withdraw, market_order, phoenix_deposit, phoenix_withdraw};
use crate::error::MacroMemesError;
use crate::instructions::mint::{positions, revalue};
use crate::math::{limit_price_ticks, redeem_close_lots, redeem_payout};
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
    for (i, position) in before.iter().enumerate().take(worldview.legs().len()) {
        let accounts = venue.leg(i);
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
        let order = Order {
            side,
            base_lots: lots,
            limit_ticks: limit_price_ticks(position.mark_ticks, worldview.max_slippage_bps, side)?,
            reduce_only: true,
        };
        market_order(
            &venue.phoenix,
            &authority,
            venue.traders.for_leg(i),
            accounts.orderbook,
            accounts.spline,
            &order,
        )?;
    }

    // Price the payout with the old positions revalued at the new marks.
    let margins_after = venue.traders.margins(&venue.hawkeye)?;
    let equity_after = margins_after.equity;
    let after = positions(&venue, &worldview)?;
    let equity_before_post = revalue(&venue, equity_before, &before, &after)?;
    let payout = redeem_payout(params.shares, supply, equity_before_post, equity_after)?;
    if payout == 0 {
        return Err(MacroMemesError::InvalidAmount.into());
    }
    // Below the minimum mint, a redeem must take the holder's whole balance. Dust holders can
    // always exit in full, and wearing the basket's leverage down with micro-redeems costs more.
    // (Spreading shares over many token accounts gets around it, at the same cost to the griefer.)
    if payout < worldview.min_mint && params.shares < TokenAccount::from_account_info(user_shares)?.amount() {
        return Err(MacroMemesError::RedeemTooSmall.into());
    }

    // The payout comes out of the cross account. Before withdrawing, return each isolated
    // account's collateral above its share of the remaining equity, so after the payout every
    // account still holds its share (none is left near liquidation), and draw any further
    // shortfall the cross account needs to pay. Phoenix counts no unrealized profit as movable,
    // so each move is capped at what it allows.
    let remaining = (i128::from(equity_after) - i128::from(payout)).max(0) as u64;
    release_isolated(
        &venue,
        &authority,
        worldview.legs(),
        &margins_after,
        remaining,
        payout,
        0,
    )?;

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
    let margins_final = venue.traders.margins(&venue.hawkeye)?;
    let excess =
        (i128::from(equity_after) - i128::from(margins_final.equity) - i128::from(payout)).max(0) as u64;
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
    // An isolated leg that lost now holds less than its share: top it up from the cross account.
    // (Redepositing `excess` only adds to the cross account, so the snapshot stays conservative.)
    top_up_isolated(&venue, &authority, worldview.legs(), &margins_final, remaining, 0)?;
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
    .invoke()?;
    // The USDC paid out, so a client's simulation reads the exact amount to floor against.
    set_return_data(&to_user.to_le_bytes());
    Ok(())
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
