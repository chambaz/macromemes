mod common;

use common::*;
use macromemes::error::MacroMemesError;
use macromemes::state::{CROSS_SUBACCOUNT, DEAD_SHARES};
use phoenix_rise_litesvm_test::parse_pubkey;

const SYMBOL: &str = "HAWK";
const USDC: u64 = 1_000_000;

/// HAWK-shaped worldview on fixture markets: short BTC 80%, short ETH 20%, 2x.
fn hawk(context: &mut phoenix_rise_litesvm_test::SdkLocalnetContext, isolated: bool) {
    let btc_subaccount = if isolated {
        ISOLATED_SUBACCOUNT
    } else {
        CROSS_SUBACCOUNT
    };
    let legs = [
        leg(context, "BTC", BTC, -8_000, btc_subaccount),
        leg(context, "ETH", ETH, -2_000, CROSS_SUBACCOUNT),
    ];
    create_worldview(context, SYMBOL, legs);
    prime_markets(context);
}

fn mint(context: &mut phoenix_rise_litesvm_test::SdkLocalnetContext, user: &Minter, usdc_in: u64) -> u64 {
    let shares_account = ata(&user.pubkey, &mint_key(SYMBOL));
    let before = token_balance(context, &shares_account);
    let ix = mint_ix(context, SYMBOL, user, usdc_in, 1);
    let meta = context.send_instructions_with_metadata(with_compute_budget(ix), &user.name, "mint");
    eprintln!("mint compute units: {}", meta.compute_units_consumed);
    let minted = token_balance(context, &shares_account) - before;
    // Mint returns the shares it minted, so a client can floor against its simulation exactly.
    assert_eq!(meta.return_data.data, minted.to_le_bytes(), "return data");
    minted
}

#[test]
fn first_mint_opens_both_legs_and_prices_shares_at_one_dollar() {
    let mut context = setup();
    hawk(&mut context, false);
    let user = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let usdc_before = token_balance(&context, &user.usdc);

    let shares = mint(&mut context, &user, 100 * USDC);

    assert_eq!(usdc_before - token_balance(&context, &user.usdc), 100 * USDC);
    // The minter pays their own fills: the fixture's best bids sit 0.5% (BTC) and 0.43% (ETH)
    // below the mark, plus a 0.035% taker fee, on 2x notional.
    // The first mint also locks DEAD_SHARES in the worldview's own account.
    let cost = 2.0 * (0.8 * 0.005 + 0.2 * (15.0 / 3_500.0) + 0.000_35);
    let expected = 100.0 * USDC as f64 * (1.0 - cost) - DEAD_SHARES as f64;
    assert!(
        (shares as f64 - expected).abs() / expected < 0.000_5,
        "shares {shares}, expected {expected}"
    );
    assert_eq!(token_balance(&context, &dead_shares_key(SYMBOL)), DEAD_SHARES);
    let nav = view_nav(&mut context, SYMBOL);
    assert_eq!(nav.supply, shares + DEAD_SHARES);
    assert_eq!(
        nav.equity as u64,
        shares + DEAD_SHARES,
        "first mint: one share per quote lot of equity"
    );
    // Both legs short, BTC about 4x ETH in notional, gross about 2x equity.
    let [btc, eth, ..] = nav.legs;
    assert_eq!(nav.leg_count, 2);
    assert!(btc.base_lots < 0 && eth.base_lots < 0);
    let gross = (btc.value.abs() + eth.value.abs()) as f64;
    assert!(
        (gross / nav.equity as f64 - 2.0).abs() < 0.1,
        "gross leverage {}",
        gross / nav.equity as f64
    );
    assert!(
        (btc.value.abs() as f64 / gross - 0.8).abs() < 0.05,
        "BTC weight {}",
        btc.value.abs() as f64 / gross
    );
}

#[test]
fn second_mint_is_pro_rata() {
    let mut context = setup();
    hawk(&mut context, false);
    let first = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let second = minter(&mut context, "taker1", SYMBOL, 1_000 * USDC);

    mint(&mut context, &first, 100 * USDC);
    let nav_1 = view_nav(&mut context, SYMBOL);
    let shares_2 = mint(&mut context, &second, 50 * USDC);
    let nav_2 = view_nav(&mut context, SYMBOL);

    // The second minter's shares match the equity they added, at the same price per share.
    let added = (nav_2.equity - nav_1.equity) as f64;
    let expected = nav_1.supply as f64 * added / nav_1.equity as f64;
    assert!(
        (shares_2 as f64 - expected).abs() / expected < 0.002,
        "shares {shares_2} expected {expected}"
    );
    // NAV per share stays put for the first holder.
    let per_share_1 = nav_1.equity as f64 / nav_1.supply as f64;
    let per_share_2 = nav_2.equity as f64 / nav_2.supply as f64;
    assert!((per_share_2 - per_share_1).abs() / per_share_1 < 0.002);
}

#[test]
fn isolated_leg_holds_its_position_and_collateral() {
    let mut context = setup();
    hawk(&mut context, true);
    let user = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let shares = mint(&mut context, &user, 100 * USDC);

    let nav = view_nav(&mut context, SYMBOL);
    assert_eq!(nav.equity as u64, shares + DEAD_SHARES);
    assert!(nav.legs[0].base_lots < 0 && nav.legs[1].base_lots < 0);
}

#[test]
fn enforces_min_shares_out() {
    let mut context = setup();
    hawk(&mut context, false);
    let user = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let ix = mint_ix(&context, SYMBOL, &user, 100 * USDC, 100 * USDC);
    assert_eq!(
        expect_custom_error(&mut context, with_compute_budget(ix), &user.name),
        MacroMemesError::SlippageExceeded as u32
    );
}

#[test]
fn enforces_min_mint_and_deposit_cap() {
    let mut context = setup();
    hawk(&mut context, false);
    let user = minter(&mut context, "taker0", SYMBOL, 10_000 * USDC);

    let ix = mint_ix(&context, SYMBOL, &user, 5 * USDC, 1);
    assert_eq!(
        expect_custom_error(&mut context, with_compute_budget(ix), &user.name),
        MacroMemesError::InvalidAmount as u32
    );

    let ix = mint_ix(&context, SYMBOL, &user, 5_001 * USDC, 1);
    assert_eq!(
        expect_custom_error(&mut context, with_compute_budget(ix), &user.name),
        MacroMemesError::DepositCapExceeded as u32
    );
}

#[test]
fn rejects_an_orderbook_that_is_not_the_legs() {
    let mut context = setup();
    hawk(&mut context, false);
    let user = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    // Swap in SOL's book for ETH's (the second leg's orderbook comes after the first leg's pair).
    let mut ix = mint_ix(&context, SYMBOL, &user, 100 * USDC, 1);
    let sol = context.market("SOL");
    let eth_book = ix
        .accounts
        .iter()
        .position(|meta| meta.pubkey == key(worldview_legs(&context, SYMBOL)[1].orderbook))
        .unwrap();
    ix.accounts[eth_book].pubkey = parse_pubkey(&sol.orderbook).unwrap();
    ix.accounts[eth_book + 1].pubkey = parse_pubkey(&sol.spline).unwrap();
    assert_eq!(
        expect_custom_error(&mut context, with_compute_budget(ix), &user.name),
        MacroMemesError::InvalidAccount as u32
    );
}
