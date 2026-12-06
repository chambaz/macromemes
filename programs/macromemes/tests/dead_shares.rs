//! Dead shares: the first mint locks `DEAD_SHARES` in the worldview's own share account, so the
//! supply never returns to zero.
mod common;

use common::*;
use macromemes::error::MacroMemesError;
use macromemes::instructions::view_nav::NavView;
use macromemes::state::{CROSS_SUBACCOUNT, DEAD_SHARES};
use phoenix_rise::ix::types::Side;
use phoenix_rise_litesvm_test::SdkLocalnetContext;

const SYMBOL: &str = "HAWK";
const USDC: u64 = 1_000_000;

/// HAWK-shaped: short BTC 80%, short ETH 20%, 2x, both cross.
fn hawk(context: &mut SdkLocalnetContext) {
    let legs = [
        leg(context, "BTC", BTC, -8_000, CROSS_SUBACCOUNT),
        leg(context, "ETH", ETH, -2_000, CROSS_SUBACCOUNT),
    ];
    create_worldview(context, SYMBOL, legs);
    prime_markets(context);
}

fn mint(context: &mut SdkLocalnetContext, user: &Minter, usdc_in: u64) -> u64 {
    let shares = ata(&user.pubkey, &mint_key(SYMBOL));
    let before = token_balance(context, &shares);
    context.svm.expire_blockhash();
    let ix = mint_ix(context, SYMBOL, user, usdc_in, 1);
    context.send_instructions(with_compute_budget(ix), &user.name, "mint");
    token_balance(context, &shares) - before
}

fn redeem(context: &mut SdkLocalnetContext, user: &Minter, shares: u64) {
    pass_deposit_cooldown(context);
    let ix = redeem_ix(context, SYMBOL, user, shares, 1);
    context.send_instructions(with_compute_budget(ix), &user.name, "redeem");
}

/// What `shares` are worth at the worldview's NAV.
fn worth(nav: &NavView, shares: u64) -> f64 {
    nav.equity as f64 * shares as f64 / nav.supply as f64
}

/// A $10 mint at the fixture's prices costs about 1% (spread and taker fee on 2x notional).
const MINT_COST: f64 = 0.015;

#[test]
fn a_sole_holder_cannot_inflate_the_share_price() {
    // Review attack: the sole holder redeems all but one share atom while resting asks below the
    // mark give the vault's closing buys a better-than-mark fill. The gain stays in the vault. With
    // no dead shares, one atom then backed dollars, and a $10 mint rounded down by about 14%.
    let mut context = setup();
    hawk(&mut context);
    let attacker = minter(&mut context, "taker0", SYMBOL, 2_000 * USDC);
    let victim = minter(&mut context, "taker1", SYMBOL, 100 * USDC);
    let shares = mint(&mut context, &attacker, 1_000 * USDC);

    for (market, price) in [("BTC", 100_000.0), ("ETH", 3_500.0)] {
        let ticks = context.market(market).price_usd_to_ticks(price * 0.996, 6);
        post_limit_orders(&mut context, market, &[(Side::Ask, ticks)]);
    }
    redeem(&mut context, &attacker, shares - 1);
    assert_eq!(view_nav(&mut context, SYMBOL).supply, DEAD_SHARES + 1);

    let victim_shares = mint(&mut context, &victim, 10 * USDC);
    let value = worth(&view_nav(&mut context, SYMBOL), victim_shares);
    assert!(
        value > 10.0 * USDC as f64 * (1.0 - MINT_COST),
        "the victim's $10 is worth {value}"
    );
}

#[test]
fn after_every_holder_exits_the_next_mint_is_priced_fairly() {
    // The supply stays at DEAD_SHARES, so the next minter buys in at the NAV per share instead of
    // at one share per USDC atom with whatever the last holder left behind.
    let mut context = setup();
    hawk(&mut context);
    let alice = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let bob = minter(&mut context, "taker1", SYMBOL, 1_000 * USDC);
    let shares = mint(&mut context, &alice, 100 * USDC);
    redeem(&mut context, &alice, shares);
    assert_eq!(view_nav(&mut context, SYMBOL).supply, DEAD_SHARES);

    let bob_shares = mint(&mut context, &bob, 50 * USDC);
    let value = worth(&view_nav(&mut context, SYMBOL), bob_shares);
    assert!(
        value > 50.0 * USDC as f64 * (1.0 - MINT_COST),
        "Bob's $50 is worth {value}"
    );
    assert_eq!(token_balance(&context, &dead_shares_key(SYMBOL)), DEAD_SHARES);
}

#[test]
fn the_first_mint_must_lock_the_dead_shares_in_the_worldviews_own_account() {
    // The check keeps the dead shares dead: pointing account 7 at the minter's own share account
    // would hand them to the minter.
    let mut context = setup();
    hawk(&mut context);
    let user = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let mut ix = mint_ix(&context, SYMBOL, &user, 100 * USDC, 1);
    ix.accounts[7].pubkey = ata(&user.pubkey, &mint_key(SYMBOL));
    assert_eq!(
        expect_custom_error(&mut context, with_compute_budget(ix), &user.name),
        MacroMemesError::InvalidAccount as u32
    );
}
