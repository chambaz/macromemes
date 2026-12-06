mod common;

use borsh::BorshDeserialize;
use common::*;
use macromemes::error::MacroMemesError;
use macromemes::state::{CROSS_SUBACCOUNT, Worldview};
use phoenix_rise::ix::constants::PHOENIX_PROGRAM_ID;

const SYMBOL: &str = "HAWK";

#[test]
fn initializes_cross_only_worldview() {
    let mut context = setup();
    let admin = context.signer_pubkey("payer");
    let keeper = context.add_signer("keeper", 1_000_000_000);
    let legs = [
        leg(&context, "BTC", BTC, -8_000, CROSS_SUBACCOUNT),
        leg(&context, "ETH", ETH, -2_000, CROSS_SUBACCOUNT),
    ];
    let ix = initialize_ix(&context, admin, params(SYMBOL, keeper, legs));
    context.send_instructions(vec![ix], "payer", "initialize");

    let account = context
        .svm
        .get_account(&worldview_key(SYMBOL))
        .expect("worldview account");
    assert_eq!(account.owner, program_id());
    let worldview = Worldview::deserialize(&mut &account.data[..]).unwrap();
    assert_eq!(worldview.symbol(), SYMBOL.as_bytes());
    assert_eq!(worldview.admin, admin.to_bytes());
    assert_eq!(worldview.keeper, keeper.to_bytes());
    assert_eq!(worldview.share_mint, mint_key(SYMBOL).to_bytes());
    assert_eq!(worldview.vault_usdc, vault_usdc_key(&context, SYMBOL).to_bytes());
    assert_eq!(
        worldview.vault_collateral,
        vault_collateral_key(&context, SYMBOL).to_bytes()
    );
    for vault in [
        vault_usdc_key(&context, SYMBOL),
        vault_collateral_key(&context, SYMBOL),
    ] {
        let account = context.svm.get_account(&vault).expect("vault token account");
        // SPL token account layout: mint at 0..32, owner at 32..64.
        assert_eq!(
            &account.data[32..64],
            worldview_key(SYMBOL).as_ref(),
            "vault owned by the worldview PDA"
        );
    }
    assert_eq!(worldview.legs(), &legs[..]);
    assert_eq!(worldview.leverage_bps, 20_000);
    assert!(!worldview.paused);

    let mint = context.svm.get_account(&mint_key(SYMBOL)).expect("mint account");
    // SPL mint layout: COption<authority> at 0..36, supply at 36..44, decimals at 44.
    assert_eq!(
        &mint.data[4..36],
        worldview_key(SYMBOL).as_ref(),
        "mint authority is the worldview PDA"
    );
    assert_eq!(u64::from_le_bytes(mint.data[36..44].try_into().unwrap()), 0);
    assert_eq!(mint.data[44], 6);
    assert!(
        context
            .svm
            .get_account(&trader_key(SYMBOL, ISOLATED_SUBACCOUNT))
            .is_none()
    );
}

#[test]
fn registers_isolated_subaccount_for_commodity_leg() {
    let mut context = setup();
    let admin = context.signer_pubkey("payer");
    register_cross_trader(&mut context, SYMBOL);
    let legs = [
        leg(&context, "BTC", BTC, -8_000, ISOLATED_SUBACCOUNT),
        leg(&context, "ETH", ETH, -2_000, CROSS_SUBACCOUNT),
    ];
    let ix = initialize_ix(&context, admin, params(SYMBOL, admin, legs));
    context.send_instructions(vec![ix], "payer", "initialize-isolated");

    let isolated = context
        .svm
        .get_account(&trader_key(SYMBOL, ISOLATED_SUBACCOUNT))
        .expect("isolated trader account");
    assert_eq!(isolated.owner, *PHOENIX_PROGRAM_ID);
}

#[test]
fn isolated_leg_requires_existing_cross_trader() {
    let mut context = setup();
    let admin = context.signer_pubkey("payer");
    let legs = [
        leg(&context, "BTC", BTC, 8_000, ISOLATED_SUBACCOUNT),
        leg(&context, "ETH", ETH, 2_000, CROSS_SUBACCOUNT),
    ];
    let ix = initialize_ix(&context, admin, params(SYMBOL, admin, legs));
    assert_eq!(
        expect_custom_error(&mut context, vec![ix], "payer"),
        MacroMemesError::MissingTraderAccount as u32
    );
}

#[test]
fn rejects_invalid_config() {
    let mut context = setup();
    let admin = context.signer_pubkey("payer");
    let good = [
        leg(&context, "BTC", BTC, 8_000, CROSS_SUBACCOUNT),
        leg(&context, "ETH", ETH, 2_000, CROSS_SUBACCOUNT),
    ];
    let mut cases = Vec::new();

    let mut p = params(SYMBOL, admin, good);
    p.legs[1].weight_bps = 1_000; // weights sum to 9,000
    cases.push((p, MacroMemesError::InvalidLegs));

    let mut p = params(SYMBOL, admin, good);
    p.legs[1].asset_id = BTC; // same market twice
    cases.push((p, MacroMemesError::InvalidLegs));

    let mut p = params(SYMBOL, admin, good);
    p.legs[0].subaccount = ISOLATED_SUBACCOUNT;
    p.legs[1].subaccount = ISOLATED_SUBACCOUNT; // one isolated account holds one position
    cases.push((p, MacroMemesError::InvalidLegs));

    let mut p = params(SYMBOL, admin, good);
    p.legs[0].subaccount = 5; // isolated subaccounts are 1..=4
    cases.push((p, MacroMemesError::InvalidLegs));

    let mut p = params(SYMBOL, admin, good);
    p.legs.clear(); // no legs
    cases.push((p, MacroMemesError::InvalidLegs));

    let mut p = params(SYMBOL, admin, good);
    p.legs = (0..7)
        .map(|i| macromemes::state::Leg {
            asset_id: 100 + i,
            weight_bps: if i == 0 { 4_000 } else { 1_000 },
            ..good[0]
        })
        .collect(); // seven legs, more than the six a worldview holds
    cases.push((p, MacroMemesError::InvalidLegs));

    let mut p = params(SYMBOL, admin, good);
    p.legs[1].weight_bps = 0; // a zero-weight leg
    p.legs[0].weight_bps = 10_000;
    cases.push((p, MacroMemesError::InvalidLegs));

    let mut p = params(SYMBOL, admin, good);
    p.leverage_bps = 30_001;
    cases.push((p, MacroMemesError::InvalidLeverage));

    let mut p = params(SYMBOL, admin, good);
    p.leverage_bps = 0;
    cases.push((p, MacroMemesError::InvalidLeverage));

    for slippage in [24, 501] {
        let mut p = params(SYMBOL, admin, good);
        p.max_slippage_bps = slippage; // under the floor, or over the ceiling
        cases.push((p, MacroMemesError::InvalidSlippage));
    }

    let mut p = params(SYMBOL, admin, good);
    p.min_mint = macromemes::state::MAX_MIN_MINT + 1;
    cases.push((p, MacroMemesError::InvalidAmount));

    for symbol in ["hawk", "", "SEVENTEENCHARSXXX", "HA WK"] {
        cases.push((params(symbol, admin, good), MacroMemesError::InvalidSymbol));
    }

    // Valid accounts for SYMBOL; only the parameters under test are wrong.
    for (case, expected) in cases {
        let mut ix = initialize_ix(&context, admin, params(SYMBOL, admin, good));
        ix.data = program_ix(macromemes::tag::INITIALIZE_WORLDVIEW, &case, vec![]).data;
        let label = String::from_utf8_lossy(&case.symbol).into_owned();
        assert_eq!(
            expect_custom_error(&mut context, vec![ix], "payer"),
            expected as u32,
            "case {label}"
        );
    }
}

#[test]
fn rejects_worldview_account_that_does_not_match_symbol() {
    let mut context = setup();
    let admin = context.signer_pubkey("payer");
    let legs = [
        leg(&context, "BTC", BTC, 8_000, CROSS_SUBACCOUNT),
        leg(&context, "ETH", ETH, 2_000, CROSS_SUBACCOUNT),
    ];
    let mut ix = initialize_ix(&context, admin, params(SYMBOL, admin, legs));
    ix.accounts[1].pubkey = worldview_key("BRRR");
    assert_eq!(
        expect_custom_error(&mut context, vec![ix], "payer"),
        MacroMemesError::InvalidAccount as u32
    );
}

#[test]
fn cannot_initialize_twice() {
    let mut context = setup();
    let admin = context.signer_pubkey("payer");
    let legs = [
        leg(&context, "BTC", BTC, 8_000, CROSS_SUBACCOUNT),
        leg(&context, "ETH", ETH, 2_000, CROSS_SUBACCOUNT),
    ];
    context.send_instructions(
        vec![initialize_ix(&context, admin, params(SYMBOL, admin, legs))],
        "payer",
        "first",
    );
    context.svm.expire_blockhash();
    let again = initialize_ix(&context, admin, params(SYMBOL, admin, legs));
    assert!(
        context
            .try_send_instructions_with_metadata(vec![again], "payer")
            .is_err()
    );
}

#[test]
fn initializes_even_if_someone_prefunded_the_addresses() {
    let mut context = setup();
    let admin = context.signer_pubkey("payer");
    for address in [worldview_key(SYMBOL), mint_key(SYMBOL)] {
        // The smallest transfer Solana accepts to a new address is its rent-exempt minimum.
        context.svm.airdrop(&address, 1_000_000).unwrap();
    }
    let legs = [
        leg(&context, "BTC", BTC, 8_000, CROSS_SUBACCOUNT),
        leg(&context, "ETH", ETH, 2_000, CROSS_SUBACCOUNT),
    ];
    context.send_instructions(
        vec![initialize_ix(&context, admin, params(SYMBOL, admin, legs))],
        "payer",
        "prefunded",
    );
    assert_eq!(
        context.svm.get_account(&worldview_key(SYMBOL)).unwrap().owner,
        program_id()
    );
    assert_eq!(context.svm.get_account(&mint_key(SYMBOL)).unwrap().data[44], 6);
}

#[test]
fn only_the_upgrade_authority_can_initialize() {
    let mut context = setup();
    let stranger = context.add_signer("stranger", 10_000_000_000);
    let legs = [
        leg(&context, "BTC", BTC, 8_000, CROSS_SUBACCOUNT),
        leg(&context, "ETH", ETH, 2_000, CROSS_SUBACCOUNT),
    ];
    let ix = initialize_ix(&context, stranger, params(SYMBOL, stranger, legs));
    assert_eq!(
        expect_custom_error(&mut context, vec![ix], "stranger"),
        MacroMemesError::Unauthorized as u32
    );

    // A fake ProgramData account is rejected too.
    let mut ix = initialize_ix(&context, stranger, params(SYMBOL, stranger, legs));
    ix.accounts[11].pubkey = worldview_key("FAKE");
    assert_eq!(
        expect_custom_error(&mut context, vec![ix], "stranger"),
        MacroMemesError::InvalidAccount as u32
    );
}
