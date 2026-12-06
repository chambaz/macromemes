//! Phoenix's deposit cooldown. While it runs, any deposit blocks every withdrawal from the shared
//! trader accounts, so one mint could hold up all redeems: mint refuses to run, redeem does not.
mod common;

use common::*;
use macromemes::error::MacroMemesError;
use macromemes::state::CROSS_SUBACCOUNT;

const SYMBOL: &str = "HAWK";
const USDC: u64 = 1_000_000;

#[test]
fn mint_is_refused_while_a_deposit_cooldown_runs_and_redeem_still_works() {
    let mut context = setup();
    let legs = [
        leg(&context, "BTC", BTC, -8_000, CROSS_SUBACCOUNT),
        leg(&context, "ETH", ETH, -2_000, CROSS_SUBACCOUNT),
    ];
    create_worldview(&mut context, SYMBOL, legs);
    prime_markets(&mut context);
    let alice = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let bob = minter(&mut context, "taker1", SYMBOL, 1_000 * USDC);
    let ix = mint_ix(&context, SYMBOL, &alice, 100 * USDC, 1);
    context.send_instructions(with_compute_budget(ix), &alice.name, "mint");

    set_deposit_cooldown(&mut context, 150);
    context.svm.expire_blockhash();
    let ix = mint_ix(&context, SYMBOL, &bob, 100 * USDC, 1);
    assert_eq!(
        expect_custom_error(&mut context, with_compute_budget(ix), &bob.name),
        MacroMemesError::DepositCooldownActive as u32
    );

    // Once Alice's deposit is older than the cooldown, she can redeem everything.
    pass_deposit_cooldown(&mut context);
    let shares = token_balance(&context, &ata(&alice.pubkey, &mint_key(SYMBOL)));
    let ix = redeem_ix(&context, SYMBOL, &alice, shares, 1);
    context.send_instructions(with_compute_budget(ix), &alice.name, "redeem");
    assert_eq!(token_balance(&context, &ata(&alice.pubkey, &mint_key(SYMBOL))), 0);
}
