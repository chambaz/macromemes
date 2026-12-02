mod common;

use common::*;
use macromemes::error::MacroMemesError;
use macromemes::state::{CROSS_SUBACCOUNT, ISOLATED_SUBACCOUNT};

#[test]
fn empty_worldview_has_zero_equity_and_positions() {
    let mut context = setup();
    let legs = [
        leg(&context, "BTC", BTC, -8_000, CROSS_SUBACCOUNT),
        leg(&context, "ETH", ETH, -2_000, CROSS_SUBACCOUNT),
    ];
    create_worldview(&mut context, "HAWK", legs);

    let nav = view_nav(&mut context, "HAWK", false);
    assert_eq!(nav.equity, 0);
    assert_eq!(nav.supply, 0);
    assert!(nav.legs.iter().all(|leg| leg.base_lots == 0 && leg.value == 0));
}

#[test]
fn reads_both_subaccounts_for_isolated_leg() {
    let mut context = setup();
    let legs = [
        leg(&context, "BTC", BTC, 8_000, ISOLATED_SUBACCOUNT),
        leg(&context, "ETH", ETH, 2_000, CROSS_SUBACCOUNT),
    ];
    create_worldview(&mut context, "BRRR", legs);

    let nav = view_nav(&mut context, "BRRR", true);
    assert_eq!(nav.equity, 0);

    // Leaving out the isolated trader account is rejected.
    let ix = view_nav_ix(&context, "BRRR", false);
    assert!(
        context
            .try_send_instructions_with_metadata(vec![ix], "payer")
            .is_err()
    );
}

#[test]
fn rejects_a_trader_account_that_is_not_the_worldviews() {
    let mut context = setup();
    let legs = [
        leg(&context, "BTC", BTC, -8_000, CROSS_SUBACCOUNT),
        leg(&context, "ETH", ETH, -2_000, CROSS_SUBACCOUNT),
    ];
    create_worldview(&mut context, "HAWK", legs);

    // A funded fixture trader in place of the worldview's own account would inflate NAV.
    let mut ix = view_nav_ix(&context, "HAWK", false);
    ix.accounts[6].pubkey = context.actor_trader("taker0");
    assert_eq!(
        expect_custom_error(&mut context, vec![ix], "payer"),
        MacroMemesError::InvalidAccount as u32
    );
}

#[test]
fn rejects_a_fake_hawkeye_program() {
    let mut context = setup();
    let legs = [
        leg(&context, "BTC", BTC, -8_000, CROSS_SUBACCOUNT),
        leg(&context, "ETH", ETH, -2_000, CROSS_SUBACCOUNT),
    ];
    create_worldview(&mut context, "HAWK", legs);

    let mut ix = view_nav_ix(&context, "HAWK", false);
    ix.accounts[2].pubkey = program_id();
    assert_eq!(
        expect_custom_error(&mut context, vec![ix], "payer"),
        MacroMemesError::InvalidProgram as u32
    );
}
