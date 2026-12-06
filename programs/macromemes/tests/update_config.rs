mod common;

use borsh::BorshDeserialize;
use common::*;
use macromemes::error::MacroMemesError;
use macromemes::instructions::update_config::UpdateConfigParams;
use macromemes::state::{CROSS_SUBACCOUNT, Worldview};

const SYMBOL: &str = "HAWK";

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
        admin: None,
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
    // Under 25 bps, fill-or-kill closes would fail and block redeems.
    for bad in [0, 24, 501] {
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
fn admin_can_hand_over_to_a_new_admin() {
    let mut context = setup_hawk();
    let admin = context.signer_pubkey("payer");
    let successor = context.add_signer("successor", 1_000_000_000);
    let handover = UpdateConfigParams {
        admin: Some(successor.to_bytes()),
        ..Default::default()
    };
    context.send_instructions(
        vec![update_config_ix(SYMBOL, admin, handover)],
        "payer",
        "handover",
    );
    assert_eq!(stored(&context).admin, successor.to_bytes());

    // The old admin is now locked out; the new one is not.
    let pause = UpdateConfigParams {
        paused: Some(true),
        ..Default::default()
    };
    let ix = update_config_ix(SYMBOL, admin, pause);
    assert_eq!(
        expect_custom_error(&mut context, vec![ix], "payer"),
        MacroMemesError::Unauthorized as u32
    );
    context.send_instructions(
        vec![update_config_ix(SYMBOL, successor, pause)],
        "successor",
        "pause",
    );
    assert!(stored(&context).paused);
}

#[test]
fn rejects_a_minimum_mint_over_the_cap() {
    // Partial redeems below the minimum mint are refused, so its cap bounds how far the admin
    // can restrict them.
    let mut context = setup_hawk();
    let admin = context.signer_pubkey("payer");
    let ix = update_config_ix(
        SYMBOL,
        admin,
        UpdateConfigParams {
            min_mint: Some(macromemes::state::MAX_MIN_MINT + 1),
            ..Default::default()
        },
    );
    assert_eq!(
        expect_custom_error(&mut context, vec![ix], "payer"),
        MacroMemesError::InvalidAmount as u32
    );
}
