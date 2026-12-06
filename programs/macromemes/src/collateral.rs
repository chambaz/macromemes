//! Collateral moves between the cross account and the isolated accounts.
//!
//! Each isolated account should hold its leg's share of the worldview's equity, `|weight| × equity`,
//! so it runs at the worldview's leverage. Phoenix lets an account move only its withdrawable
//! collateral, which counts little or no unrealized profit, so every move is capped at that. The
//! functions take a margin snapshot read just before (nothing has changed since), and track what
//! they move from it.

use pinocchio::ProgramResult;

use crate::cpi::{Authority, transfer_collateral};
use crate::math::isolated_target;
use crate::phoenix::Margins;
use crate::state::{BPS, Leg, MAX_LEGS};
use crate::venue::Venue;

/// After a deposit into the cross account, gives each isolated account its leg's share of it.
pub fn fund_isolated(venue: &Venue, authority: &Authority, legs: &[Leg], deposit: u64) -> ProgramResult {
    for (i, account) in venue.traders.isolated() {
        let amount = u128::from(deposit) * u128::from(legs[i].weight_bps.unsigned_abs()) / BPS as u128;
        transfer_collateral(
            &venue.phoenix,
            authority,
            venue.traders.cross,
            account,
            amount as u64,
        )?;
    }
    Ok(())
}

/// Moves collateral from the cross account so each isolated account holds at least its share of
/// `equity`, as far as the cross account can move. A shortfall within `band_bps` of the target is
/// left alone (rebalance passes its band, so small drifts cost no transaction; redeem passes 0).
pub fn top_up_isolated(
    venue: &Venue,
    authority: &Authority,
    legs: &[Leg],
    margins: &Margins,
    equity: u64,
    band_bps: u64,
) -> ProgramResult {
    let mut movable = margins.cross.withdrawable;
    for (i, account) in venue.traders.isolated() {
        let target = isolated_target(equity, legs[i].weight_bps);
        let current = margins.isolated(i).equity.max(0) as u64;
        let shortfall = target.saturating_sub(current);
        if shortfall <= within_band(target, band_bps) {
            continue;
        }
        let amount = shortfall.min(movable);
        if amount > 0 {
            transfer_collateral(&venue.phoenix, authority, venue.traders.cross, account, amount)?;
            movable -= amount;
        }
    }
    Ok(())
}

/// Returns each isolated account's collateral above its share of `equity` to the cross account;
/// an excess within `band_bps` of the target is left alone. Then, if the cross account can still
/// withdraw less than `cross_needs`, draws the shortfall from the isolated accounts, as far as they
/// can move.
pub fn release_isolated(
    venue: &Venue,
    authority: &Authority,
    legs: &[Leg],
    margins: &Margins,
    equity: u64,
    cross_needs: u64,
    band_bps: u64,
) -> ProgramResult {
    // What each isolated account can still move after returning its excess.
    let mut spare = [0u64; MAX_LEGS];
    let mut moved = false;
    for (i, account) in venue.traders.isolated() {
        let margin = margins.isolated(i);
        let target = isolated_target(equity, legs[i].weight_bps);
        let mut excess = (margin.equity.max(0) as u64).saturating_sub(target);
        if excess <= within_band(target, band_bps) {
            excess = 0;
        }
        let amount = excess.min(margin.withdrawable);
        if amount > 0 {
            transfer_collateral(&venue.phoenix, authority, account, venue.traders.cross, amount)?;
            moved = true;
        }
        spare[i] = margin.withdrawable - amount;
    }
    if cross_needs == 0 {
        return Ok(());
    }
    // The cross account changed only if a move above reached it; otherwise the snapshot holds (and
    // a basket with no isolated legs saves a Hawkeye read on every redeem).
    let cross_withdrawable = if moved {
        venue.hawkeye.margin(venue.traders.cross)?.withdrawable
    } else {
        margins.cross.withdrawable
    };
    let mut shortfall = cross_needs.saturating_sub(cross_withdrawable);
    for (i, account) in venue.traders.isolated() {
        if shortfall == 0 {
            break;
        }
        let amount = shortfall.min(spare[i]);
        if amount > 0 {
            transfer_collateral(&venue.phoenix, authority, account, venue.traders.cross, amount)?;
            shortfall -= amount;
        }
    }
    Ok(())
}

/// The part of `target` that counts as close enough: `band_bps` of it.
fn within_band(target: u64, band_bps: u64) -> u64 {
    (u128::from(target) * u128::from(band_bps) / BPS as u128) as u64
}
