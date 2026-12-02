//! `rebalance` (keeper only): bring each leg back to `leverage × weight × equity` when it has
//! drifted more than `REBALANCE_BAND_BPS`, and keep the isolated account at the same leverage.
//!
//! Keeper-only for now: a permissionless rebalance could be sandwiched on thin books. Orders are
//! limited to max slippage from the index price, never the book.
//!
//! Accounts:
//! 0. keeper     signer
//! 1. worldview
//!
//! Then the shared venue accounts (see `venue.rs`).

use borsh::{BorshDeserialize, BorshSerialize};
use phoenix_rise::ix::types::Side;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, seeds};

use crate::cpi::{Authority, Order, market_order, transfer_collateral};
use crate::error::MacroMemesError;
use crate::instructions::mint::positions;
use crate::math::{limit_price_ticks, target_base_lots};
use crate::phoenix::MARKET_ACTIVE;
use crate::state::{BPS, ISOLATED_SUBACCOUNT, WORLDVIEW_SEED, Worldview};
use crate::venue::Venue;

/// A leg is traded back only when it is more than 10% away from its target size.
pub const REBALANCE_BAND_BPS: u64 = 1_000;
/// Rebalance trades accept at most this slippage from the index, whatever users are allowed:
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
    let worldview = Worldview::load(worldview_account)?;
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
    if venue.legs.iter().any(|leg| leg.market.status != MARKET_ACTIVE) {
        return Err(MacroMemesError::MarketNotActive.into());
    }
    let bump = [worldview.bump];
    let seeds = seeds!(WORLDVIEW_SEED, worldview.symbol(), &bump);
    let signer = [Signer::from(&seeds)];
    let authority = Authority {
        worldview: worldview_account,
        signer: &signer,
    };

    let equity = venue.traders.equity(&venue.hawkeye)?;
    if equity <= 0 {
        return Err(MacroMemesError::WorldviewInsolvent.into());
    }
    let equity = equity as u64;
    let isolated_leg = worldview
        .legs
        .iter()
        .find(|leg| leg.subaccount == ISOLATED_SUBACCOUNT);

    // Top up the isolated account first, so it has margin for any added size.
    if let (Some(isolated), Some(leg)) = (venue.traders.isolated, isolated_leg) {
        let target = isolated_target(equity, leg.weight_bps);
        let current = venue.hawkeye.equity(isolated)?.max(0) as u64;
        if target > current {
            let movable = venue.hawkeye.margin(venue.traders.cross)?.withdrawable;
            let amount = (target - current).min(movable);
            if amount > 0 {
                transfer_collateral(&venue.phoenix, &authority, venue.traders.cross, isolated, amount)?;
            }
        }
    }

    let slippage_bps = worldview.max_slippage_bps.min(REBALANCE_MAX_SLIPPAGE_BPS);
    let current = positions(&venue, &worldview)?;
    for ((leg, position), accounts) in worldview.legs.iter().zip(&current).zip(&venue.legs) {
        let prices = venue.hawkeye.prices(accounts.orderbook, accounts.spline)?;
        let target = target_base_lots(
            equity,
            worldview.leverage_bps,
            leg.weight_bps,
            prices.mark_ticks,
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
            limit_ticks: limit_price_ticks(prices.index_ticks, slippage_bps, side)?,
            // Shrinking a position toward its target is reduce-only; growing it is not.
            reduce_only: delta.signum() != i128::from(target).signum(),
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

    // Return isolated collateral above its target to the cross account. Phoenix lets only
    // realized collateral move, so this is capped at the isolated account's withdrawable amount.
    if let (Some(isolated), Some(leg)) = (venue.traders.isolated, isolated_leg) {
        let equity = venue.traders.equity(&venue.hawkeye)?.max(0) as u64;
        let target = isolated_target(equity, leg.weight_bps);
        let margin = venue.hawkeye.margin(isolated)?;
        let current = margin.equity.max(0) as u64;
        if current > target {
            let amount = (current - target).min(margin.withdrawable);
            if amount > 0 {
                transfer_collateral(&venue.phoenix, &authority, isolated, venue.traders.cross, amount)?;
            }
        }
    }
    Ok(())
}

/// The isolated account holds its leg's share of equity, so it runs at the worldview's leverage.
fn isolated_target(equity: u64, weight_bps: i16) -> u64 {
    (u128::from(equity) * u128::from(weight_bps.unsigned_abs()) / BPS as u128) as u64
}
