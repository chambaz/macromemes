//! Holders can always exit: after price moves both ways, with mainnet's withdrawal rules
//! (0% of unrealized profit counts toward withdrawals), with a withdrawal fee, and while minting
//! is paused. Regression tests for the program review (P1-1, P2-2, P3-1, P3-4).

mod common;

use common::*;
use macromemes::error::MacroMemesError;
use macromemes::instructions::update_config::UpdateConfigParams;
use macromemes::instructions::view_nav::NavView;
use macromemes::state::{CROSS_SUBACCOUNT, ISOLATED_SUBACCOUNT};
use phoenix_rise_litesvm_test::SdkLocalnetContext;

const SYMBOL: &str = "HAWK";
const MARKETS: [&str; 2] = ["BTC", "ETH"];
const USDC: u64 = 1_000_000;

#[derive(Clone, Copy)]
enum Shape {
    /// HAWK: short 80% (isolated), short 20% (cross).
    ShortIsolated,
    /// BRRR: long 80% (isolated), long 20% (cross).
    LongIsolated,
    /// Both legs short on the cross account.
    ShortCross,
}

impl Shape {
    fn isolated(self) -> bool {
        !matches!(self, Shape::ShortCross)
    }
}

struct World {
    context: SdkLocalnetContext,
    alice: Minter,
    bob: Minter,
    alice_shares: u64,
    bob_shares: u64,
    shape: Shape,
}

/// Alice and Bob each mint $100.
fn world(shape: Shape) -> World {
    let mut context = setup();
    let (sign, btc_subaccount) = match shape {
        Shape::ShortIsolated => (-1, ISOLATED_SUBACCOUNT),
        Shape::LongIsolated => (1, ISOLATED_SUBACCOUNT),
        Shape::ShortCross => (-1, CROSS_SUBACCOUNT),
    };
    let legs = [
        leg(&context, "BTC", BTC, sign * 8_000, btc_subaccount),
        leg(&context, "ETH", ETH, sign * 2_000, CROSS_SUBACCOUNT),
    ];
    create_worldview(&mut context, SYMBOL, legs);
    prime_markets(&mut context);
    let alice = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let bob = minter(&mut context, "taker1", SYMBOL, 1_000 * USDC);
    let mut world = World {
        context,
        alice,
        bob,
        alice_shares: 0,
        bob_shares: 0,
        shape,
    };
    world.alice_shares = world.mint(true, 100 * USDC);
    world.bob_shares = world.mint(false, 100 * USDC);
    pass_deposit_cooldown(&mut world.context);
    world
}

impl World {
    fn user(&self, alice: bool) -> &Minter {
        if alice { &self.alice } else { &self.bob }
    }

    fn mint(&mut self, alice: bool, usdc: u64) -> u64 {
        let user = self.user(alice);
        let shares = ata(&user.pubkey, &mint_key(SYMBOL));
        let before = token_balance(&self.context, &shares);
        let ix = mint_ix(
            &self.context,
            SYMBOL,
            MARKETS,
            self.shape.isolated(),
            user,
            usdc,
            1,
        );
        let name = user.name.clone();
        self.context
            .send_instructions(with_compute_budget(ix), &name, "mint");
        token_balance(&self.context, &shares) - before
    }

    /// Redeems and returns the USDC received, or the failure with Phoenix's last log lines.
    fn redeem(&mut self, alice: bool, shares: u64) -> Result<u64, String> {
        self.context.svm.expire_blockhash();
        let user = self.user(alice);
        let before = token_balance(&self.context, &user.usdc);
        let ix = redeem_ix(
            &self.context,
            SYMBOL,
            MARKETS,
            self.shape.isolated(),
            user,
            shares,
            1,
        );
        let (name, usdc) = (user.name.clone(), user.usdc);
        match self
            .context
            .try_send_instructions_with_metadata(with_compute_budget(ix), &name)
        {
            Ok(_) => Ok(token_balance(&self.context, &usdc) - before),
            Err(failure) => {
                let logs = failure
                    .meta
                    .logs
                    .iter()
                    .rev()
                    .take(6)
                    .rev()
                    .cloned()
                    .collect::<Vec<_>>();
                Err(format!("{:?}\n{}", failure.err, logs.join("\n")))
            }
        }
    }

    fn nav(&mut self) -> NavView {
        view_nav(&mut self.context, SYMBOL, self.shape.isolated())
    }

    fn rebalance(&mut self) {
        let keeper = self.context.signer_pubkey("payer");
        self.context.svm.expire_blockhash();
        let ix = rebalance_ix(&self.context, SYMBOL, MARKETS, self.shape.isolated(), keeper);
        self.context
            .send_instructions(with_compute_budget(ix), "payer", "rebalance");
    }
}

fn per_share(nav: &NavView) -> f64 {
    nav.equity as f64 / nav.supply as f64
}

/// Half the supply redeems, then the rest; both succeed and the stayer's NAV per share holds.
fn everyone_exits(world: &mut World) {
    let before = world.nav();
    let half = world.alice_shares;
    let received = world.redeem(true, half).expect("half the supply redeems");
    assert!(received > 0);
    let after = world.nav();
    assert!(
        (per_share(&after) - per_share(&before)).abs() / per_share(&before) < 0.000_1,
        "stayer NAV per share {} -> {}",
        per_share(&before),
        per_share(&after)
    );
    let rest = world.bob_shares;
    world.redeem(false, rest).expect("the last holder redeems");
    let end = world.nav();
    assert_eq!(end.supply, 0);
    assert!(end.equity.abs() < 10_000, "left behind: {}", end.equity);
}

#[test]
fn hawk_shape_exits_after_a_move_against_it() {
    let mut world = world(Shape::ShortIsolated);
    move_price(&mut world.context, "BTC", 110_000.0);
    everyone_exits(&mut world);
}

#[test]
fn hawk_shape_exits_after_a_move_in_its_favour() {
    let mut world = world(Shape::ShortIsolated);
    move_price(&mut world.context, "BTC", 75_000.0);
    everyone_exits(&mut world);
}

#[test]
fn brrr_shape_exits_after_its_isolated_leg_gains() {
    let mut world = world(Shape::LongIsolated);
    move_price(&mut world.context, "BTC", 140_000.0);
    everyone_exits(&mut world);
}

#[test]
fn brrr_shape_exits_after_its_isolated_leg_loses() {
    let mut world = world(Shape::LongIsolated);
    move_price(&mut world.context, "BTC", 72_000.0);
    everyone_exits(&mut world);
}

#[test]
fn cross_worldview_exits_after_its_legs_gain() {
    let mut world = world(Shape::ShortCross);
    move_price(&mut world.context, "BTC", 60_000.0);
    everyone_exits(&mut world);
}

#[test]
fn rebalance_works_after_the_cross_leg_gains() {
    let mut world = world(Shape::LongIsolated);
    move_price(&mut world.context, "ETH", 6_300.0);
    world.rebalance();
    everyone_exits(&mut world);
}

#[test]
fn rebalance_then_exit_after_the_isolated_leg_gains() {
    let mut world = world(Shape::LongIsolated);
    move_price(&mut world.context, "BTC", 140_000.0);
    world.rebalance();
    everyone_exits(&mut world);
}

/// With Phoenix's mainnet withdrawal fee set (0.50 USDC), exits still work and the holders who
/// stay are not charged. (The current Phoenix binary does not deduct it.)
#[test]
fn exits_work_with_the_mainnet_withdrawal_fee_set() {
    let mut world = world(Shape::ShortIsolated);
    set_withdrawal_fee(&mut world.context, 500_000);
    everyone_exits(&mut world);
}

#[test]
fn redeem_stays_open_while_minting_is_paused() {
    let mut world = world(Shape::ShortIsolated);
    let admin = world.context.signer_pubkey("payer");
    let pause = update_config_ix(
        SYMBOL,
        admin,
        UpdateConfigParams {
            paused: Some(true),
            ..Default::default()
        },
    );
    world.context.send_instructions(vec![pause], "payer", "pause");

    let ix = mint_ix(&world.context, SYMBOL, MARKETS, true, &world.alice, 100 * USDC, 1);
    let name = world.alice.name.clone();
    assert_eq!(
        expect_custom_error(&mut world.context, with_compute_budget(ix), &name),
        MacroMemesError::Paused as u32
    );
    everyone_exits(&mut world);
}

#[test]
fn a_holder_worth_less_than_one_lot_can_exit() {
    let mut world = world(Shape::ShortIsolated);
    // Carol holds 0.5% of supply: about $1, less than one lot of either leg.
    let carol = minter(&mut world.context, "stopLossTaker", SYMBOL, 1_000 * USDC);
    let dust = world.nav().supply / 200;
    transfer_shares(&mut world.context, SYMBOL, &world.bob, &carol, dust);
    let before = world.nav();

    world.context.svm.expire_blockhash();
    let ix = redeem_ix(&world.context, SYMBOL, MARKETS, true, &carol, dust, 1);
    world
        .context
        .send_instructions(with_compute_budget(ix), &carol.name, "dust redeem");

    // She closes a whole lot and pays for it, so the holders who stay lose nothing.
    let after = world.nav();
    assert!(
        per_share(&after) >= per_share(&before) * 0.999_99,
        "{} -> {}",
        per_share(&before),
        per_share(&after)
    );
}

#[test]
fn a_large_redeem_leaves_both_accounts_at_target_leverage() {
    let mut world = world(Shape::ShortIsolated);
    let half = world.alice_shares;
    world.redeem(true, half).expect("half the supply redeems");

    for subaccount in [CROSS_SUBACCOUNT, ISOLATED_SUBACCOUNT] {
        let trader = trader_key(SYMBOL, subaccount);
        let margin = account_margin(&mut world.context, trader);
        let equity = margin.collateral_quote_lots
            + margin.unrealized_pnl_quote_lots
            + margin.unsettled_funding_quote_lots;
        // Initial margin is notional / max leverage (20x here), so this is the account's leverage.
        let leverage = margin.initial_margin_quote_lots as f64 * 20.0 / equity as f64;
        assert!(
            (leverage - 2.0).abs() < 0.25,
            "subaccount {subaccount}: leverage {leverage}"
        );
    }

    // A 3% move against the cross leg now is routine, not a liquidation.
    move_price(&mut world.context, "ETH", 3_605.0);
    let cross = account_margin(&mut world.context, trader_key(SYMBOL, CROSS_SUBACCOUNT));
    assert_eq!(cross.is_liquidatable, 0);
}

#[test]
fn a_partial_redeem_below_the_minimum_is_rejected() {
    let mut world = world(Shape::ShortIsolated);
    // About $1 of Alice's $100: below the $10 minimum, and not her whole balance.
    let ix = redeem_ix(
        &world.context,
        SYMBOL,
        MARKETS,
        true,
        &world.alice,
        world.alice_shares / 100,
        0,
    );
    let name = world.alice.name.clone();
    assert_eq!(
        expect_custom_error(&mut world.context, with_compute_budget(ix), &name),
        MacroMemesError::RedeemTooSmall as u32
    );
}
