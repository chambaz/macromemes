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
/// `equity`, as far as the cross account can move.
pub fn top_up_isolated(
    venue: &Venue,
    authority: &Authority,
    legs: &[Leg],
    margins: &Margins,
    equity: u64,
) -> ProgramResult {
    let mut movable = margins.cross.withdrawable;
    for (i, account) in venue.traders.isolated() {
        let target = isolated_target(equity, legs[i].weight_bps);
        let current = margins.isolated(i).equity.max(0) as u64;
        let amount = target.saturating_sub(current).min(movable);
        if amount > 0 {
            transfer_collateral(&venue.phoenix, authority, venue.traders.cross, account, amount)?;
            movable -= amount;
        }
    }
    Ok(())
}

/// Returns each isolated account's collateral above its share of `equity` to the cross account.
/// Then, if the cross account can still withdraw less than `cross_needs`, draws the shortfall from
/// the isolated accounts, as far as they can move.
pub fn release_isolated(
    venue: &Venue,
    authority: &Authority,
    legs: &[Leg],
    margins: &Margins,
    equity: u64,
    cross_needs: u64,
) -> ProgramResult {
    // What each isolated account can still move after returning its excess.
    let mut spare = [0u64; MAX_LEGS];
    for (i, account) in venue.traders.isolated() {
        let margin = margins.isolated(i);
        let excess =
            (margin.equity.max(0) as u64).saturating_sub(isolated_target(equity, legs[i].weight_bps));
        let amount = excess.min(margin.withdrawable);
        if amount > 0 {
            transfer_collateral(&venue.phoenix, authority, account, venue.traders.cross, amount)?;
        }
        spare[i] = margin.withdrawable - amount;
    }
    if cross_needs == 0 {
        return Ok(());
    }
    // The cross account changed with the moves above, so read it again.
    let mut shortfall = cross_needs.saturating_sub(venue.hawkeye.margin(venue.traders.cross)?.withdrawable);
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
