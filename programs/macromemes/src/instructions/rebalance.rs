//! `rebalance` (keeper only): bring each leg back to `leverage × weight × equity` when it has
//! drifted more than `REBALANCE_BAND_BPS`, and keep each isolated account at the same leverage.
//!
//! Keeper-only for now: a permissionless rebalance could be sandwiched on thin books. Orders are
//! limited to max slippage from Phoenix's mark price, never the book.
//!
//! Accounts:
//! 0. keeper     signer
//! 1. worldview  writable: records the time of the rebalance
//!
//! Then the shared venue accounts (see `venue.rs`).

use borsh::{BorshDeserialize, BorshSerialize};
use phoenix_rise::ix::types::Side;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::clock::Clock;
use pinocchio::{ProgramResult, seeds};

use crate::collateral::{release_isolated, top_up_isolated};
use crate::cpi::{Authority, Order, market_order};
use crate::error::MacroMemesError;
use crate::instructions::mint::positions;
use crate::math::{limit_price_ticks, target_base_lots};
use crate::state::{BPS, WORLDVIEW_SEED, Worldview};
use crate::venue::Venue;

/// A leg is traded back only when it is more than 10% away from its target size.
pub const REBALANCE_BAND_BPS: u64 = 1_000;
/// Rebalance trades accept at most this slippage from the mark, whatever users are allowed:
/// the keeper chooses when to trade, so it gets a tighter limit.
pub const REBALANCE_MAX_SLIPPAGE_BPS: u16 = 50;

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct RebalanceParams {
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let params = RebalanceParams::try_from_slice(data)
        .map_err(|_| ProgramError::from(MacroMemesError::InvalidInstructionData))?;
    let [keeper, worldview_account, rest @ ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut worldview = Worldview::load(worldview_account)?;
    if !keeper.is_signer() || keeper.key() != &worldview.keeper {
        return Err(MacroMemesError::Unauthorized.into());
    }
    let venue = Venue::parse(
        rest,
        worldview_account.key(),
        &worldview,
        params.global_trader_index_count,
        params.active_trader_buffer_count,
    )?;
    if !venue.all_markets_active() {
        return Err(MacroMemesError::MarketNotActive.into());
    }
    let bump = [worldview.bump];
    let seeds = seeds!(WORLDVIEW_SEED, worldview.symbol(), &bump);
    let signer = [Signer::from(&seeds)];
    let authority = Authority {
        worldview: worldview_account,
        signer: &signer,
    };

    let margins = venue.traders.margins(&venue.hawkeye)?;
    let equity = margins.equity;
    if equity <= 0 {
        return Err(MacroMemesError::WorldviewInsolvent.into());
    }
    let equity = equity as u64;

    // Top up the isolated accounts first, so they have margin for any added size.
    top_up_isolated(
        &venue,
        &authority,
        worldview.legs(),
        &margins,
        equity,
        REBALANCE_BAND_BPS,
    )?;

    let slippage_bps = worldview.max_slippage_bps.min(REBALANCE_MAX_SLIPPAGE_BPS);
    let current = positions(&venue, &worldview)?;
    for (i, (leg, position)) in worldview.legs().iter().zip(&current).enumerate() {
        let accounts = venue.leg(i);
        let target = target_base_lots(
            equity,
            worldview.leverage_bps,
            leg.weight_bps,
            position.mark_ticks,
            accounts.market.tick_size,
        )?;
        let delta = i128::from(target) - i128::from(position.base_lots);
        let band = (target.unsigned_abs() as u128 * u128::from(REBALANCE_BAND_BPS) / BPS as u128) as i128;
        if delta == 0 || delta.abs() <= band {
            continue;
        }
        let side = if delta > 0 { Side::Bid } else { Side::Ask };
        let order = Order {
            side,
            base_lots: delta.unsigned_abs() as u64,
            limit_ticks: limit_price_ticks(position.mark_ticks, slippage_bps, side)?,
            // Shrinking a position toward its target is reduce-only; growing it is not.
            reduce_only: delta.signum() != i128::from(target).signum(),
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

    // Return isolated collateral above its target to the cross account.
    let margins = venue.traders.margins(&venue.hawkeye)?;
    release_isolated(
        &venue,
        &authority,
        worldview.legs(),
        &margins,
        margins.equity.max(0) as u64,
        0,
        REBALANCE_BAND_BPS,
    )?;

    worldview.last_rebalanced_at = Clock::get()?.unix_timestamp;
    worldview.store(worldview_account)
}
