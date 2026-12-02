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

use crate::cpi::{Authority, Order, market_order, transfer_to_isolated, withdraw_to_target_leverage};
use crate::error::MacroMemesError;
use crate::instructions::mint::positions;
use crate::math::{limit_price_ticks, target_base_lots};
use crate::phoenix::MARKET_ACTIVE;
use crate::state::{BPS, ISOLATED_SUBACCOUNT, WORLDVIEW_SEED, Worldview};
use crate::venue::Venue;

/// A leg is traded back only when it is more than 10% away from its target size.
pub const REBALANCE_BAND_BPS: u64 = 1_000;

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

    // Top up the isolated account first, so it has margin for any added size.
    if let (Some(isolated), Some(leg)) = (
        venue.traders.isolated,
        worldview
            .legs
            .iter()
            .find(|leg| leg.subaccount == ISOLATED_SUBACCOUNT),
    ) {
        let target = u128::from(equity) * u128::from(leg.weight_bps.unsigned_abs()) / BPS as u128;
        let current = venue.hawkeye.equity(isolated)?.max(0) as u128;
        if target > current {
            transfer_to_isolated(
                &venue.phoenix,
                &authority,
                venue.traders.cross,
                isolated,
                (target - current) as u64,
            )?;
        }
    }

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
        if delta.abs() <= band || delta == 0 {
            continue;
        }
        let side = if delta > 0 { Side::Bid } else { Side::Ask };
        let order = Order {
            side,
            base_lots: delta.unsigned_abs() as u64,
            limit_ticks: limit_price_ticks(prices.index_ticks, worldview.max_slippage_bps, side)?,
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

    // Return any isolated collateral above target leverage to the cross account.
    if let Some(isolated) = venue.traders.isolated {
        withdraw_to_target_leverage(
            &venue.phoenix,
            &authority,
            venue.traders.cross,
            isolated,
            u64::from(worldview.leverage_bps),
        )?;
    }
    Ok(())
}
