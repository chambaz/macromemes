//! Pure pricing math for mint, redeem and order sizing.
//!
//! Units: one Phoenix quote lot = one USDC atom ($0.000001). Shares have 6 decimals, and the
//! first mint prices one share at one quote lot, so a new worldview starts at $1 per share.

use phoenix_rise::ix::types::Side;

use crate::error::MacroMemesError;
use crate::state::{BPS, DEAD_SHARES};

type Result<T> = core::result::Result<T, MacroMemesError>;

/// Base lots for a leg's share of a deposit: `deposit × leverage × |weight| / (mark × tick_size)`.
pub fn order_base_lots(
    deposit: u64,
    leverage_bps: u16,
    weight_bps: i16,
    mark_ticks: u64,
    tick_size: u64,
) -> Result<u64> {
    let notional = u128::from(deposit) * u128::from(leverage_bps) * u128::from(weight_bps.unsigned_abs())
        / (BPS as u128 * BPS as u128);
    let lot_value = u128::from(mark_ticks) * u128::from(tick_size);
    if lot_value == 0 {
        return Err(MacroMemesError::PriceUnavailable);
    }
    u64::try_from(notional / lot_value).map_err(|_| MacroMemesError::MathOverflow)
}

/// Signed target position for a leg: `order_base_lots` on the full equity, with the weight's sign.
pub fn target_base_lots(
    equity: u64,
    leverage_bps: u16,
    weight_bps: i16,
    mark_ticks: u64,
    tick_size: u64,
) -> Result<i64> {
    let lots = order_base_lots(equity, leverage_bps, weight_bps, mark_ticks, tick_size)?;
    let lots = i64::try_from(lots).map_err(|_| MacroMemesError::MathOverflow)?;
    Ok(if weight_bps < 0 { -lots } else { lots })
}

/// Equity an isolated account should hold: its leg's share, so it runs at the worldview's leverage.
pub fn isolated_target(equity: u64, weight_bps: i16) -> u64 {
    (u128::from(equity) * u128::from(weight_bps.unsigned_abs()) / BPS as u128) as u64
}

/// Lots a redeemer closes on a leg: their share of the position, rounded **up** so every holder
/// can exit (a holder worth less than one lot closes one), and never more than the position.
pub fn redeem_close_lots(base_lots: u64, shares: u64, supply: u64) -> u64 {
    let lots = (u128::from(base_lots) * u128::from(shares)).div_ceil(u128::from(supply.max(1)));
    (lots as u64).min(base_lots)
}

/// Side that opens (or adds to) a leg with this signed weight.
pub fn open_side(weight_bps: i16) -> Side {
    if weight_bps > 0 { Side::Bid } else { Side::Ask }
}

/// Worst acceptable price for a market order, `slippage_bps` away from the reference (mark) price.
/// Rounds against the trader so the limit is never looser than asked.
pub fn limit_price_ticks(reference_ticks: u64, slippage_bps: u16, side: Side) -> Result<u64> {
    if reference_ticks == 0 {
        return Err(MacroMemesError::PriceUnavailable);
    }
    let reference = u128::from(reference_ticks);
    let bps = BPS as u128;
    let price = match side {
        Side::Bid => reference * (bps + u128::from(slippage_bps)) / bps,
        Side::Ask => (reference * (bps - u128::from(slippage_bps))).div_ceil(bps),
    };
    u64::try_from(price).map_err(|_| MacroMemesError::MathOverflow)
}

/// PnL on an unchanged position when the mark moves: `base_lots × Δticks × tick_size`.
pub fn mark_move_pnl(base_lots: i64, mark_before: u64, mark_after: u64, tick_size: u64) -> Result<i64> {
    let delta = i128::from(mark_after) - i128::from(mark_before);
    let pnl = i128::from(base_lots) * delta * i128::from(tick_size);
    i64::try_from(pnl).map_err(|_| MacroMemesError::MathOverflow)
}

/// The first minter's shares: all the first mint's shares but the `DEAD_SHARES` locked for good.
/// A first mint must leave the minter something.
pub fn first_minter_shares(shares: u64) -> Result<u64> {
    shares
        .checked_sub(DEAD_SHARES)
        .filter(|&rest| rest > 0)
        .ok_or(MacroMemesError::MintTooSmall)
}

/// Shares for a mint. `equity_before_post` is the pre-mint equity revalued at the post-trade
/// marks, so the minter's own trades never revalue other holders.
pub fn shares_to_mint(supply: u64, equity_before_post: i64, equity_after: i64) -> Result<u64> {
    let added = i128::from(equity_after) - i128::from(equity_before_post);
    if added <= 0 {
        return Err(MacroMemesError::MintTooSmall);
    }
    if supply == 0 {
        return u64::try_from(added).map_err(|_| MacroMemesError::MathOverflow);
    }
    if equity_before_post <= 0 {
        // Shares exist but back nothing: minting would hand new money to old holders.
        return Err(MacroMemesError::WorldviewInsolvent);
    }
    let shares = u128::from(supply) * added as u128 / equity_before_post as u128;
    if shares == 0 {
        // Never take a deposit for nothing.
        return Err(MacroMemesError::MintTooSmall);
    }
    u64::try_from(shares).map_err(|_| MacroMemesError::MathOverflow)
}

/// USDC owed to a redeemer: their pro-rata share of the equity (revalued at post-trade marks),
/// minus what their closing trades cost. Closing a position moves no equity out of the Phoenix
/// account, so `equity_before_post − equity_after` is exactly those costs (fees and slippage).
/// After paying this out, the remaining holders keep exactly their pro-rata share.
pub fn redeem_payout(shares: u64, supply: u64, equity_before_post: i64, equity_after: i64) -> Result<u64> {
    if shares == 0 || shares > supply {
        return Err(MacroMemesError::InvalidAmount);
    }
    if equity_before_post <= 0 {
        return Ok(0);
    }
    let pro_rata = i128::from(shares) * i128::from(equity_before_post) / i128::from(supply);
    let costs = (i128::from(equity_before_post) - i128::from(equity_after)).max(0);
    u64::try_from((pro_rata - costs).max(0)).map_err(|_| MacroMemesError::MathOverflow)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_first_mint_must_cover_the_dead_shares() {
        assert_eq!(first_minter_shares(DEAD_SHARES + 7), Ok(7));
        assert_eq!(
            first_minter_shares(DEAD_SHARES),
            Err(MacroMemesError::MintTooSmall)
        );
        assert_eq!(
            first_minter_shares(DEAD_SHARES - 1),
            Err(MacroMemesError::MintTooSmall)
        );
    }

    #[test]
    fn sizes_orders_from_deposit_leverage_and_weight() {
        // $100 at 2x, 80% weight = $160 notional; one lot worth $16 (16_000_000 quote lots).
        assert_eq!(
            order_base_lots(100_000_000, 20_000, -8_000, 16_000, 1_000).unwrap(),
            10
        );
        // Rounds down.
        assert_eq!(
            order_base_lots(100_000_000, 20_000, 8_000, 17_000, 1_000).unwrap(),
            9
        );
        assert_eq!(order_base_lots(1, 20_000, 8_000, 16_000, 1_000).unwrap(), 0);
        assert_eq!(
            order_base_lots(1, 20_000, 8_000, 0, 1_000),
            Err(MacroMemesError::PriceUnavailable)
        );
    }

    #[test]
    fn target_has_the_weight_sign() {
        assert_eq!(
            target_base_lots(100_000_000, 20_000, -8_000, 16_000, 1_000).unwrap(),
            -10
        );
        assert_eq!(
            target_base_lots(100_000_000, 20_000, 8_000, 16_000, 1_000).unwrap(),
            10
        );
    }

    #[test]
    fn redeem_closes_at_least_one_lot_and_never_more_than_the_position() {
        assert_eq!(redeem_close_lots(100, 25, 100), 25);
        assert_eq!(redeem_close_lots(100, 1, 1_000), 1);
        assert_eq!(redeem_close_lots(3, 1, 1_000_000), 1);
        assert_eq!(redeem_close_lots(100, 100, 100), 100);
        assert_eq!(redeem_close_lots(0, 1, 100), 0);
    }

    #[test]
    fn limit_price_is_never_looser_than_slippage() {
        assert_eq!(limit_price_ticks(10_000, 100, Side::Bid).unwrap(), 10_100);
        assert_eq!(limit_price_ticks(10_000, 100, Side::Ask).unwrap(), 9_900);
        // Rounds toward the reference: down for bids, up for asks.
        assert_eq!(limit_price_ticks(10_001, 100, Side::Bid).unwrap(), 10_101);
        assert_eq!(limit_price_ticks(10_001, 100, Side::Ask).unwrap(), 9_901);
        assert_eq!(
            limit_price_ticks(0, 100, Side::Bid),
            Err(MacroMemesError::PriceUnavailable)
        );
    }

    #[test]
    fn mark_move_pnl_has_the_position_sign() {
        assert_eq!(mark_move_pnl(10, 100, 101, 1_000).unwrap(), 10_000);
        assert_eq!(mark_move_pnl(-10, 100, 101, 1_000).unwrap(), -10_000);
        assert_eq!(mark_move_pnl(-10, 101, 100, 1_000).unwrap(), 10_000);
    }

    #[test]
    fn first_mint_is_one_share_per_quote_lot() {
        assert_eq!(shares_to_mint(0, 0, 99_000_000).unwrap(), 99_000_000);
    }

    #[test]
    fn later_mints_are_pro_rata_to_revalued_equity() {
        // 100 shares backed by 200 lots; adding 50 lots of equity mints 25 shares.
        assert_eq!(shares_to_mint(100, 200, 250).unwrap(), 25);
        // Rounds down in favour of existing holders, and never mints zero for a deposit.
        assert_eq!(shares_to_mint(100, 300, 304).unwrap(), 1);
        assert_eq!(shares_to_mint(100, 300, 301), Err(MacroMemesError::MintTooSmall));
        assert_eq!(shares_to_mint(100, 200, 200), Err(MacroMemesError::MintTooSmall));
        assert_eq!(
            shares_to_mint(100, 0, 50),
            Err(MacroMemesError::WorldviewInsolvent)
        );
    }

    #[test]
    fn redeem_pays_pro_rata_minus_own_closing_costs() {
        // 25 of 100 shares, equity 200: pro-rata 50. Closing cost 2 (equity 200 -> 198).
        assert_eq!(redeem_payout(25, 100, 200, 198).unwrap(), 48);
        // Remaining holders keep exactly their share: 198 - 48 = 150 = 75% of 200.
        assert_eq!(198 - 48, 150);
        // Equity that rose during the redeem (a favourable fill) pays no more than pro-rata.
        assert_eq!(redeem_payout(25, 100, 200, 205).unwrap(), 50);
        // The last holder gets everything left after their costs.
        assert_eq!(redeem_payout(100, 100, 200, 197).unwrap(), 197);
        // Costs larger than the share pay nothing, never a negative amount.
        assert_eq!(redeem_payout(1, 100, 200, 150).unwrap(), 0);
        assert_eq!(
            redeem_payout(0, 100, 200, 150),
            Err(MacroMemesError::InvalidAmount)
        );
        assert_eq!(
            redeem_payout(101, 100, 200, 150),
            Err(MacroMemesError::InvalidAmount)
        );
        assert_eq!(redeem_payout(100, 100, -5, -5).unwrap(), 0);
    }
}
