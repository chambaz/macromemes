//! Baskets with more than two legs and more than one isolated leg (program v2).
//!
//! The fixture has three markets, so the basket here is: long BTC 40% (isolated, subaccount 1),
//! long SOL 25% (isolated, subaccount 2), short ETH 35% (cross), at 2x. Every test uses
//! mainnet's withdrawal rule: no unrealized profit can be moved or withdrawn.
mod common;

use common::*;
use macromemes::error::MacroMemesError;
use macromemes::instructions::view_nav::NavView;
use macromemes::state::CROSS_SUBACCOUNT;
use phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID;
use phoenix_rise_litesvm_test::SdkLocalnetContext;

const SYMBOL: &str = "STICKY";
const USDC: u64 = 1_000_000;
/// (market, asset id, weight, subaccount)
const BASKET: [(&str, u32, i16, u8); 3] = [
    ("BTC", BTC, 4_000, 1),
    ("SOL", SOL, 2_500, 2),
    ("ETH", ETH, -3_500, CROSS_SUBACCOUNT),
];

struct World {
    context: SdkLocalnetContext,
    alice: Minter,
    bob: Minter,
}

/// Alice and Bob each mint $100 of the three-leg basket.
fn world() -> World {
    let mut context = setup();
    for market in ["BTC", "ETH", "SOL"] {
        set_upnl_for_withdrawals(&mut context, market, 0);
    }
    let legs: Vec<_> = BASKET
        .iter()
        .map(|&(market, asset, weight, subaccount)| leg(&context, market, asset, weight, subaccount))
        .collect();
    create_worldview(&mut context, SYMBOL, legs);
    prime_markets(&mut context);
    let alice = minter(&mut context, "taker0", SYMBOL, 1_000 * USDC);
    let bob = minter(&mut context, "taker1", SYMBOL, 1_000 * USDC);
    let mut world = World { context, alice, bob };
    world.mint(true, 100 * USDC);
    world.mint(false, 100 * USDC);
    pass_deposit_cooldown(&mut world.context);
    world
}

impl World {
    fn user(&self, alice: bool) -> &Minter {
        if alice { &self.alice } else { &self.bob }
    }

    fn shares(&self, alice: bool) -> u64 {
        token_balance(&self.context, &ata(&self.user(alice).pubkey, &mint_key(SYMBOL)))
    }

    fn mint(&mut self, alice: bool, usdc: u64) {
        self.context.svm.expire_blockhash();
        let user = self.user(alice);
        let ix = mint_ix(&self.context, SYMBOL, user, usdc, 1);
        let name = user.name.clone();
        let meta = self
            .context
            .send_instructions_with_metadata(with_compute_budget(ix), &name, "mint");
        eprintln!("3-leg mint compute units: {}", meta.compute_units_consumed);
    }

    fn redeem(&mut self, alice: bool, shares: u64) -> Result<u64, String> {
        self.context.svm.expire_blockhash();
        let user = self.user(alice);
        let before = token_balance(&self.context, &user.usdc);
        let ix = redeem_ix(&self.context, SYMBOL, user, shares, 1);
        let (name, usdc) = (user.name.clone(), user.usdc);
        match self
            .context
            .try_send_instructions_with_metadata(with_compute_budget(ix), &name)
        {
            Ok(meta) => {
                eprintln!("3-leg redeem compute units: {}", meta.compute_units_consumed);
                Ok(token_balance(&self.context, &usdc) - before)
            }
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

    fn rebalance(&mut self) {
        let keeper = self.context.signer_pubkey("payer");
        self.context.svm.expire_blockhash();
        let ix = rebalance_ix(&self.context, SYMBOL, keeper);
        let meta =
            self.context
                .send_instructions_with_metadata(with_compute_budget(ix), "payer", "rebalance");
        eprintln!("3-leg rebalance compute units: {}", meta.compute_units_consumed);
    }

    fn nav(&mut self) -> NavView {
        view_nav(&mut self.context, SYMBOL)
    }

    /// Equity of one of the worldview's trader accounts.
    fn account_equity(&mut self, subaccount: u8) -> i64 {
        let margin = account_margin(&mut self.context, trader_key(SYMBOL, subaccount));
        margin.collateral_quote_lots + margin.unrealized_pnl_quote_lots + margin.unsettled_funding_quote_lots
    }

    /// Each trader account's leverage: |position value| over its equity. The cross account holds ETH.
    fn leverages(&mut self) -> [f64; 3] {
        let nav = self.nav();
        let value = |i: usize| nav.legs[i].value.unsigned_abs() as f64;
        [
            value(0) / self.account_equity(1) as f64,
            value(1) / self.account_equity(2) as f64,
            value(2) / self.account_equity(CROSS_SUBACCOUNT) as f64,
        ]
    }
}

fn per_share(nav: &NavView) -> f64 {
    nav.equity as f64 / nav.supply as f64
}

fn assert_near_2x(leverages: [f64; 3], tolerance: f64) {
    for (account, leverage) in ["BTC (isolated 1)", "SOL (isolated 2)", "ETH (cross)"]
        .iter()
        .zip(leverages)
    {
        assert!(
            (leverage - 2.0).abs() < tolerance,
            "{account}: leverage {leverage:.3}"
        );
    }
}

/// Half the supply redeems, then the rest; both succeed and the stayer's NAV per share holds.
fn everyone_exits(world: &mut World) {
    let before = world.nav();
    let half = world.shares(true);
    world.redeem(true, half).expect("half the supply redeems");
    let after = world.nav();
    assert!(
        (per_share(&after) - per_share(&before)).abs() / per_share(&before) < 0.000_1,
        "stayer NAV per share {} -> {}",
        per_share(&before),
        per_share(&after)
    );
    let rest = world.shares(false);
    world.redeem(false, rest).expect("the last holder redeems");
    let end = world.nav();
    assert_eq!(end.supply, 0);
    assert!(end.equity.abs() < 10_000, "left behind: {}", end.equity);
}

#[test]
fn initializes_one_isolated_subaccount_per_isolated_leg() {
    let world = world();
    for subaccount in [1, 2] {
        let account = world
            .context
            .svm
            .get_account(&trader_key(SYMBOL, subaccount))
            .expect("isolated trader account");
        assert_eq!(account.owner, *PHOENIX_PROGRAM_ID);
    }
    assert_eq!(worldview_legs(&world.context, SYMBOL).len(), 3);
}

#[test]
fn mint_opens_every_leg_and_funds_each_isolated_account() {
    let mut world = world();
    let nav = world.nav();
    assert_eq!(nav.leg_count, 3);
    assert!(nav.legs[0].base_lots > 0 && nav.legs[1].base_lots > 0 && nav.legs[2].base_lots < 0);
    assert!(nav.legs[3..].iter().all(|leg| *leg == Default::default()));
    // Each account holds its leg's share of equity, so each runs at 2x.
    assert_near_2x(world.leverages(), 0.1);
    let gross: f64 = nav.legs[..3]
        .iter()
        .map(|leg| leg.value.unsigned_abs() as f64)
        .sum();
    for (i, weight) in [0.4, 0.25, 0.35].into_iter().enumerate() {
        let share = nav.legs[i].value.unsigned_abs() as f64 / gross;
        assert!(
            (share - weight).abs() < 0.02,
            "leg {i}: {share:.3} of gross, target {weight}"
        );
    }
}

#[test]
fn everyone_exits_when_one_isolated_leg_gains_and_the_other_loses() {
    let mut world = world();
    // BTC +20% (isolated 1 gains, but none of that profit can move), SOL -15% (isolated 2 loses).
    move_price(&mut world.context, "BTC", 120_000.0);
    move_price(&mut world.context, "SOL", 127.5);
    everyone_exits(&mut world);
}

#[test]
fn everyone_exits_when_both_isolated_legs_gain() {
    let mut world = world();
    move_price(&mut world.context, "BTC", 115_000.0);
    move_price(&mut world.context, "SOL", 172.5);
    move_price(&mut world.context, "ETH", 3_850.0);
    everyone_exits(&mut world);
}

#[test]
fn a_half_redeem_leaves_every_account_near_2x() {
    let mut world = world();
    let half = world.shares(true);
    world.redeem(true, half).expect("half the supply redeems");
    assert_near_2x(world.leverages(), 0.25);
}

#[test]
fn rebalance_restores_every_account_then_everyone_exits() {
    let mut world = world();
    move_price(&mut world.context, "BTC", 85_000.0);
    move_price(&mut world.context, "SOL", 165.0);
    world.rebalance();
    // Sized from pre-trade equity at the marks; the 10% band leaves small drift alone.
    assert_near_2x(world.leverages(), 0.3);
    everyone_exits(&mut world);
}

#[test]
fn rejects_a_missing_isolated_trader_account() {
    let mut world = world();
    let user = minter(&mut world.context, "stopLossTaker", SYMBOL, 1_000 * USDC);
    let mut ix = mint_ix(&world.context, SYMBOL, &user, 100 * USDC, 1);
    // Swap the second isolated account (subaccount 2) for the first: the order is checked.
    let second = ix
        .accounts
        .iter()
        .position(|meta| meta.pubkey == trader_key(SYMBOL, 2))
        .unwrap();
    ix.accounts[second].pubkey = trader_key(SYMBOL, 1);
    assert_eq!(
        expect_custom_error(&mut world.context, with_compute_budget(ix), &user.name),
        MacroMemesError::InvalidAccount as u32
    );
}

#[test]
fn a_rebalance_with_nothing_drifted_makes_no_phoenix_call() {
    let mut world = world();
    let keeper = world.context.signer_pubkey("payer");
    world.context.svm.expire_blockhash();
    let ix = rebalance_ix(&world.context, SYMBOL, keeper);
    let meta = world
        .context
        .send_instructions_with_metadata(with_compute_budget(ix), "payer", "rebalance");
    let phoenix = format!("Program {} invoke [2]", *PHOENIX_PROGRAM_ID);
    // Rounding after the mints leaves the isolated accounts a little off target, inside the band:
    // the keeper's check sees no work, so it sends nothing.
    assert!(
        !meta.logs.iter().any(|line| *line == phoenix),
        "{}",
        meta.logs.join("\n")
    );
}
