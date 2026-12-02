mod common;

use common::*;
use macromemes::error::MacroMemesError;
use macromemes::instructions::view_nav::NavView;
use macromemes::state::CROSS_SUBACCOUNT;
use phoenix_rise_litesvm_test::SdkLocalnetContext;

const SYMBOL: &str = "HAWK";
const USDC: u64 = 1_000_000;

/// Long BTC (isolated) / long ETH, or short BTC / short ETH (both cross); 80/20 at 2x.
fn worldview(context: &mut SdkLocalnetContext, isolated: bool) {
    let legs = if isolated {
        [
            leg(context, "BTC", BTC, 8_000, ISOLATED_SUBACCOUNT),
            leg(context, "ETH", ETH, 2_000, CROSS_SUBACCOUNT),
        ]
    } else {
        [
            leg(context, "BTC", BTC, -8_000, CROSS_SUBACCOUNT),
            leg(context, "ETH", ETH, -2_000, CROSS_SUBACCOUNT),
        ]
    };
    create_worldview(context, SYMBOL, legs);
    prime_markets(context);
    let user = minter(context, "taker0", SYMBOL, 1_000 * USDC);
    let ix = mint_ix(context, SYMBOL, &user, 100 * USDC, 1);
    context.send_instructions(with_compute_budget(ix), &user.name, "mint");
}

/// Target lots per leg at 2x and 80/20, from equity and marks.
fn targets(context: &SdkLocalnetContext, nav: &NavView, sign: i64) -> [i64; 2] {
    let mut out = [0; 2];
    for (i, (market, weight)) in [("BTC", 0.8), ("ETH", 0.2)].into_iter().enumerate() {
        let tick_size = context.market(market).tick_size_in_quote_lots_per_base_lot as f64;
        let lot_value = nav.legs[i].mark_ticks as f64 * tick_size;
        out[i] = sign * (nav.equity as f64 * 2.0 * weight / lot_value).floor() as i64;
    }
    out
}

fn rebalance(context: &mut SdkLocalnetContext) {
    assert_eq!(
        worldview_state(context, SYMBOL).last_rebalanced_at,
        0,
        "never rebalanced before"
    );
    // The fixture clock starts at time 0; set a real time so the recorded value means something.
    let mut clock: solana_clock::Clock = context.svm.get_sysvar();
    clock.unix_timestamp = 1_796_000_000;
    context.svm.set_sysvar(&clock);
    let keeper = context.signer_pubkey("payer");
    context.svm.expire_blockhash();
    let ix = rebalance_ix(context, SYMBOL, keeper);
    let meta = context.send_instructions_with_metadata(with_compute_budget(ix), "payer", "rebalance");
    eprintln!("rebalance compute units: {}", meta.compute_units_consumed);
    assert_eq!(worldview_state(context, SYMBOL).last_rebalanced_at, 1_796_000_000);
}

fn assert_at_targets(after: &NavView, expected: [i64; 2]) {
    for (i, leg) in after.legs.iter().enumerate().take(after.leg_count as usize) {
        // A leg already inside the 10% band is left alone.
        let band = expected[i].abs() / 10 + 1;
        assert!(
            (leg.base_lots - expected[i]).abs() <= band,
            "leg {i}: {} lots vs target {}",
            leg.base_lots,
            expected[i]
        );
    }
    assert_eq!(
        after.legs[0].base_lots, expected[0],
        "the drifted BTC leg trades exactly to target"
    );
}

// Each leg is sized from the pre-trade equity and mark. Equity after can differ from that: the
// fixture's resting orders stay at the old price, so the vault's trades fill at a windfall.

#[test]
fn trades_drifted_legs_back_to_target() {
    let mut context = setup();
    worldview(&mut context, false);

    // BTC +15%: the short BTC leg loses, so its weight and the leverage rise past the band.
    context.move_market_price_usd("BTC", 115_000.0);
    let drifted = view_nav(&mut context, SYMBOL);
    let gross = (drifted.legs[0].value.abs() + drifted.legs[1].value.abs()) as f64;
    assert!(
        gross / drifted.equity as f64 > 2.3,
        "drifted leverage {}",
        gross / drifted.equity as f64
    );

    let expected = targets(&context, &drifted, -1);
    rebalance(&mut context);
    assert_at_targets(&view_nav(&mut context, SYMBOL), expected);
}

#[test]
fn rebalances_the_isolated_leg_and_its_collateral() {
    let mut context = setup();
    worldview(&mut context, true);

    // BTC -15%: the long BTC leg (isolated) loses and its account's leverage rises.
    context.move_market_price_usd("BTC", 85_000.0);
    let drifted = view_nav(&mut context, SYMBOL);
    let expected = targets(&context, &drifted, 1);
    rebalance(&mut context);
    assert_at_targets(&view_nav(&mut context, SYMBOL), expected);
}

#[test]
fn does_nothing_inside_the_band() {
    let mut context = setup();
    worldview(&mut context, false);
    let before = view_nav(&mut context, SYMBOL);
    rebalance(&mut context);
    let after = view_nav(&mut context, SYMBOL);
    assert_eq!(before.legs[0].base_lots, after.legs[0].base_lots);
    assert_eq!(before.legs[1].base_lots, after.legs[1].base_lots);
}

#[test]
fn only_the_keeper_can_rebalance() {
    let mut context = setup();
    worldview(&mut context, false);
    let stranger = context.add_signer("stranger", 1_000_000_000);
    let ix = rebalance_ix(&context, SYMBOL, stranger);
    assert_eq!(
        expect_custom_error(&mut context, with_compute_budget(ix), "stranger"),
        MacroMemesError::Unauthorized as u32
    );
}
