mod common;

use borsh::BorshDeserialize;
use common::*;
use macromemes::error::MacroMemesError;
use macromemes::instructions::update_config::UpdateConfigParams;
use macromemes::state::{CROSS_SUBACCOUNT, Worldview};

const SYMBOL: &str = "HAWK";
const MARKETS: [&str; 2] = ["BTC", "ETH"];
const USDC: u64 = 1_000_000;

fn setup_hawk() -> phoenix_rise_litesvm_test::SdkLocalnetContext {
    let mut context = setup();
    let legs = [
        leg(&context, "BTC", BTC, -8_000, CROSS_SUBACCOUNT),
        leg(&context, "ETH", ETH, -2_000, CROSS_SUBACCOUNT),
    ];
    create_worldview(&mut context, SYMBOL, legs);
    prime_markets(&mut context);
    context
}

fn stored(context: &phoenix_rise_litesvm_test::SdkLocalnetContext) -> Worldview {
    Worldview::deserialize(&mut &context.svm.get_account(&worldview_key(SYMBOL)).unwrap().data[..]).unwrap()
}

#[test]
fn admin_updates_config() {
    let mut context = setup_hawk();
    let admin = context.signer_pubkey("payer");
    let keeper = context.add_signer("new-keeper", 1_000_000);
    let params = UpdateConfigParams {
        keeper: Some(keeper.to_bytes()),
        deposit_cap: Some(42),
        min_mint: Some(7),
        max_slippage_bps: Some(50),
        paused: None,
    };
    context.send_instructions(
        vec![update_config_ix(SYMBOL, admin, params)],
        "payer",
        "update-config",
    );
    let worldview = stored(&context);
    assert_eq!(worldview.keeper, keeper.to_bytes());
    assert_eq!(
        (
            worldview.deposit_cap,
            worldview.min_mint,
            worldview.max_slippage_bps
        ),
        (42, 7, 50)
    );
    assert!(!worldview.paused);
}

#[test]
fn only_the_admin_can_update() {
    let mut context = setup_hawk();
    let stranger = context.add_signer("stranger", 1_000_000_000);
    let ix = update_config_ix(
        SYMBOL,
        stranger,
        UpdateConfigParams {
            paused: Some(true),
            ..Default::default()
        },
    );
    assert_eq!(
        expect_custom_error(&mut context, vec![ix], "stranger"),
        MacroMemesError::Unauthorized as u32
    );
}

#[test]
fn rejects_invalid_slippage() {
    let mut context = setup_hawk();
    let admin = context.signer_pubkey("payer");
    for bad in [0, 501] {
        let ix = update_config_ix(
            SYMBOL,
            admin,
            UpdateConfigParams {
                max_slippage_bps: Some(bad),
                ..Default::default()
            },
        );
        assert_eq!(
            expect_custom_error(&mut context, vec![ix], "payer"),
            MacroMemesError::InvalidSlippage as u32
        );
    }
}

#[test]
fn pause_stops_mint_and_redeem_until_unpaused() {
    let mut context = setup_hawk();
    let admin = context.signer_pubkey("payer");
    let user = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let ix = mint_ix(&context, SYMBOL, MARKETS, false, &user, 100 * USDC, 1);
    context.send_instructions(with_compute_budget(ix), &user.name, "mint");
    let shares = token_balance(&context, &ata(&user.pubkey, &mint_key(SYMBOL)));

    let pause = |paused| {
        update_config_ix(
            SYMBOL,
            admin,
            UpdateConfigParams {
                paused: Some(paused),
                ..Default::default()
            },
        )
    };
    context.send_instructions(vec![pause(true)], "payer", "pause");
    pass_deposit_cooldown(&mut context);
    let ix = mint_ix(&context, SYMBOL, MARKETS, false, &user, 100 * USDC, 1);
    assert_eq!(
        expect_custom_error(&mut context, with_compute_budget(ix), &user.name),
        MacroMemesError::Paused as u32
    );
    let ix = redeem_ix(&context, SYMBOL, MARKETS, false, &user, shares, 1);
    assert_eq!(
        expect_custom_error(&mut context, with_compute_budget(ix), &user.name),
        MacroMemesError::Paused as u32
    );

    context.send_instructions(vec![pause(false)], "payer", "unpause");
    let ix = redeem_ix(&context, SYMBOL, MARKETS, false, &user, shares, 1);
    context.send_instructions(with_compute_budget(ix), &user.name, "redeem");
}
