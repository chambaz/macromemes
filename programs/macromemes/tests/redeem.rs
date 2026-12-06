mod common;

use common::*;
use macromemes::error::MacroMemesError;
use macromemes::state::CROSS_SUBACCOUNT;
use phoenix_rise_litesvm_test::SdkLocalnetContext;

const SYMBOL: &str = "HAWK";
const USDC: u64 = 1_000_000;

/// HAWK-shaped (short BTC 80%, short ETH 20%) or BRRR-shaped (long, BTC isolated), 2x.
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
}

fn mint(context: &mut SdkLocalnetContext, user: &Minter, usdc_in: u64) -> u64 {
    let shares = ata(&user.pubkey, &mint_key(SYMBOL));
    let before = token_balance(context, &shares);
    let ix = mint_ix(context, SYMBOL, user, usdc_in, 1);
    context.send_instructions(with_compute_budget(ix), &user.name, "mint");
    token_balance(context, &shares) - before
}

fn per_share(nav: &macromemes::instructions::view_nav::NavView) -> f64 {
    nav.equity as f64 / nav.supply as f64
}

/// Redeems and returns the USDC the user received.
fn redeem(context: &mut SdkLocalnetContext, user: &Minter, shares: u64) -> u64 {
    pass_deposit_cooldown(context);
    let before = token_balance(context, &user.usdc);
    let ix = redeem_ix(context, SYMBOL, user, shares, 1);
    let meta = context.send_instructions_with_metadata(with_compute_budget(ix), &user.name, "redeem");
    eprintln!("redeem compute units: {}", meta.compute_units_consumed);
    let received = token_balance(context, &user.usdc) - before;
    // Redeem returns the USDC it paid, so a client can floor against its simulation exactly.
    assert_eq!(meta.return_data.data, received.to_le_bytes(), "return data");
    received
}

#[test]
fn sole_holder_redeems_everything() {
    let mut context = setup();
    worldview(&mut context, false);
    let user = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let shares = mint(&mut context, &user, 100 * USDC);
    let before = view_nav(&mut context, SYMBOL);

    let received = redeem(&mut context, &user, shares);

    // A round trip costs two crossings of the fixture's ~0.5% spread on 2x notional, plus fees.
    assert!(received > 96 * USDC && received < shares, "received {received}");
    assert_only_dead_shares_left(&view_nav(&mut context, SYMBOL), per_share(&before));
    assert_eq!(token_balance(&context, &ata(&user.pubkey, &mint_key(SYMBOL))), 0);
}

#[test]
fn partial_redeem_leaves_other_holders_whole() {
    let mut context = setup();
    worldview(&mut context, false);
    let alice = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let bob = minter(&mut context, "taker1", SYMBOL, 1_000 * USDC);
    let alice_shares = mint(&mut context, &alice, 100 * USDC);
    mint(&mut context, &bob, 50 * USDC);

    let before = view_nav(&mut context, SYMBOL);
    let received = redeem(&mut context, &alice, alice_shares / 2);
    let after = view_nav(&mut context, SYMBOL);

    // NAV per share is unchanged for those who stay: Alice paid her own closing costs and fees.
    assert!(
        (per_share(&after) - per_share(&before)).abs() / per_share(&before) < 0.000_1,
        "NAV per share {} -> {}",
        per_share(&before),
        per_share(&after)
    );
    // Alice got her pro-rata share minus her closing costs.
    let pro_rata = before.equity as f64 * (alice_shares / 2) as f64 / before.supply as f64;
    assert!(
        received as f64 > pro_rata * 0.985 && (received as f64) < pro_rata,
        "received {received}, pro-rata {pro_rata}"
    );
}

#[test]
fn isolated_leg_redeems_partially_and_fully() {
    let mut context = setup();
    worldview(&mut context, true);
    let user = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let shares = mint(&mut context, &user, 100 * USDC);

    let first = redeem(&mut context, &user, shares / 2);
    assert!(first > 48 * USDC, "half redeem received {first}");
    let before = view_nav(&mut context, SYMBOL);
    let rest = token_balance(&context, &ata(&user.pubkey, &mint_key(SYMBOL)));
    let second = redeem(&mut context, &user, rest);
    assert!(second > 48 * USDC, "final redeem received {second}");
    assert_only_dead_shares_left(&view_nav(&mut context, SYMBOL), per_share(&before));
}

#[test]
fn rejects_bad_amounts_and_enforces_min_usdc_out() {
    let mut context = setup();
    worldview(&mut context, false);
    let user = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let shares = mint(&mut context, &user, 100 * USDC);

    pass_deposit_cooldown(&mut context);
    let supply = shares + macromemes::state::DEAD_SHARES;
    for bad in [0, supply + 1] {
        let ix = redeem_ix(&context, SYMBOL, &user, bad, 1);
        assert_eq!(
            expect_custom_error(&mut context, with_compute_budget(ix), &user.name),
            MacroMemesError::InvalidAmount as u32
        );
    }
    let ix = redeem_ix(&context, SYMBOL, &user, shares, shares);
    assert_eq!(
        expect_custom_error(&mut context, with_compute_budget(ix), &user.name),
        MacroMemesError::SlippageExceeded as u32
    );
}

#[test]
fn cannot_redeem_someone_elses_shares() {
    let mut context = setup();
    worldview(&mut context, false);
    let alice = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let bob = minter(&mut context, "taker1", SYMBOL, 1_000 * USDC);
    let shares = mint(&mut context, &alice, 100 * USDC);

    // Bob signs but points at Alice's share account: the token program refuses the burn.
    let mut ix = redeem_ix(&context, SYMBOL, &bob, shares, 1);
    ix.accounts[3].pubkey = ata(&alice.pubkey, &mint_key(SYMBOL));
    assert!(
        context
            .try_send_instructions_with_metadata(with_compute_budget(ix), &bob.name)
            .is_err()
    );
}
