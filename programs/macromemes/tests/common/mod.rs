//! Shared LiteSVM setup: the real mainnet Phoenix, Ember and Hawkeye binaries plus our program.

#![allow(dead_code)]

use std::path::PathBuf;

use borsh::BorshSerialize;
use macromemes::instructions::initialize::InitializeParams;
use macromemes::instructions::view_nav::{NavView, ViewNavParams};
use macromemes::state::{
    CROSS_SUBACCOUNT, ISOLATED_SUBACCOUNT, Leg, mint_address, phoenix_trader_address, worldview_address,
};
use phoenix_rise::ix::HAWKEYE_PROGRAM_ID;
use phoenix_rise::ix::constants::{
    ASSOCIATED_TOKEN_PROGRAM_ID, PHOENIX_GLOBAL_CONFIGURATION, PHOENIX_LOG_AUTHORITY, PHOENIX_PROGRAM_ID,
    SPL_TOKEN_PROGRAM_ID, SYSTEM_PROGRAM_ID,
};
use phoenix_rise::ix::register_trader::{RegisterTraderParams, create_register_trader_ix};
use phoenix_rise_litesvm_test::{
    SdkLocalnetContext, SdkLocalnetProgram, default_sdk_localnet_fixture, find_sdk_localnet_program_paths,
    parse_pubkey, parse_pubkeys,
};
use solana_instruction::error::InstructionError;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;
use solana_transaction_error::TransactionError;

/// Fixture market asset ids, in fixture order.
pub const BTC: u32 = 0;
pub const ETH: u32 = 1;
pub const SOL: u32 = 2;

pub fn program_id() -> Pubkey {
    Pubkey::new_from_array(macromemes::ID)
}

/// Fails, never skips, when a binary is missing.
pub fn setup() -> SdkLocalnetContext {
    let phoenix = find_sdk_localnet_program_paths()
        .expect("Phoenix binaries missing: run tests from the repo so .cargo/config.toml applies");
    let ours = program_so();
    assert!(
        ours.exists(),
        "missing {}: run `cargo build-sbf` first",
        ours.display()
    );

    let mut context = SdkLocalnetContext::new_with_programs(
        default_sdk_localnet_fixture().expect("fixture"),
        phoenix,
        [SdkLocalnetProgram::new(program_id(), ours)],
    );
    context.execute_setup();
    context.svm.warp_to_slot(200);
    context
}

fn program_so() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/deploy/macromemes.so")
}

pub fn key(bytes: [u8; 32]) -> Pubkey {
    Pubkey::new_from_array(bytes)
}

pub fn worldview_key(symbol: &str) -> Pubkey {
    key(worldview_address(symbol.as_bytes()).0)
}

pub fn mint_key(symbol: &str) -> Pubkey {
    key(mint_address(&worldview_address(symbol.as_bytes()).0).0)
}

pub fn ata(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    key(macromemes::state::associated_token_address(
        &owner.to_bytes(),
        &mint.to_bytes(),
    ))
}

pub fn vault_usdc_key(context: &SdkLocalnetContext, symbol: &str) -> Pubkey {
    ata(&worldview_key(symbol), &context.fake_usdc_mint())
}

pub fn vault_collateral_key(context: &SdkLocalnetContext, symbol: &str) -> Pubkey {
    ata(&worldview_key(symbol), &context.phoenix_collateral_mint())
}

pub fn trader_key(symbol: &str, subaccount: u8) -> Pubkey {
    key(phoenix_trader_address(
        &worldview_address(symbol.as_bytes()).0,
        subaccount,
    ))
}

/// Registers the worldview PDA's cross-margin Phoenix account. On mainnet Phoenix's onboarding
/// API does this; the local fixture exchange is not gated, so a plain RegisterTrader is enough.
pub fn register_cross_trader(context: &mut SdkLocalnetContext, symbol: &str) {
    let ix: Instruction = create_register_trader_ix(
        RegisterTraderParams::builder()
            .payer(context.signer_pubkey("payer"))
            .trader(worldview_key(symbol))
            .trader_account(trader_key(symbol, CROSS_SUBACCOUNT))
            .max_positions(32)
            .trader_pda_index(0)
            .subaccount_index(CROSS_SUBACCOUNT)
            .build()
            .unwrap(),
    )
    .unwrap()
    .into();
    context.send_instructions(vec![ix], "payer", "register-cross-trader");
}

pub fn leg(
    context: &SdkLocalnetContext,
    market: &str,
    asset_id: u32,
    weight_bps: i16,
    subaccount: u8,
) -> Leg {
    let market = context.market(market);
    Leg {
        asset_id,
        orderbook: parse_pubkey(&market.orderbook).unwrap().to_bytes(),
        spline: parse_pubkey(&market.spline).unwrap().to_bytes(),
        weight_bps,
        subaccount,
    }
}

pub fn params(symbol: &str, keeper: Pubkey, legs: [Leg; 2]) -> InitializeParams {
    InitializeParams {
        symbol: symbol.as_bytes().to_vec(),
        keeper: keeper.to_bytes(),
        leverage_bps: 20_000,
        max_slippage_bps: 100,
        deposit_cap: 5_000_000_000,
        min_mint: 10_000_000,
        legs,
        global_trader_index_count: 0,
    }
}

pub fn initialize_ix(
    context: &SdkLocalnetContext,
    admin: Pubkey,
    mut params: InitializeParams,
) -> Instruction {
    let symbol = String::from_utf8(params.symbol.clone()).unwrap();
    let mut accounts = vec![
        AccountMeta::new(admin, true),
        AccountMeta::new(worldview_key(&symbol), false),
        AccountMeta::new(mint_key(&symbol), false),
        AccountMeta::new_readonly(context.fake_usdc_mint(), false),
        AccountMeta::new_readonly(context.phoenix_collateral_mint(), false),
        AccountMeta::new(vault_usdc_key(context, &symbol), false),
        AccountMeta::new(vault_collateral_key(context, &symbol), false),
        AccountMeta::new_readonly(SYSTEM_PROGRAM_ID, false),
        AccountMeta::new_readonly(SPL_TOKEN_PROGRAM_ID, false),
        AccountMeta::new_readonly(ASSOCIATED_TOKEN_PROGRAM_ID, false),
    ];
    if params
        .legs
        .iter()
        .any(|leg| leg.subaccount == ISOLATED_SUBACCOUNT)
    {
        let gti = parse_pubkeys(&context.fixture.addresses.global_trader_index);
        params.global_trader_index_count = gti.len() as u8;
        accounts.extend([
            AccountMeta::new_readonly(*PHOENIX_PROGRAM_ID, false),
            AccountMeta::new_readonly(*PHOENIX_LOG_AUTHORITY, false),
            AccountMeta::new(*PHOENIX_GLOBAL_CONFIGURATION, false),
            AccountMeta::new(trader_key(&symbol, CROSS_SUBACCOUNT), false),
            AccountMeta::new(trader_key(&symbol, ISOLATED_SUBACCOUNT), false),
        ]);
        accounts.extend(gti.into_iter().map(|k| AccountMeta::new(k, false)));
    }
    program_ix(macromemes::tag::INITIALIZE_WORLDVIEW, &params, accounts)
}

pub fn program_ix<P: BorshSerialize>(tag: u8, params: &P, accounts: Vec<AccountMeta>) -> Instruction {
    let mut data = vec![tag];
    params.serialize(&mut data).unwrap();
    Instruction {
        program_id: program_id(),
        accounts,
        data,
    }
}

/// Sends instructions and returns the program error code of the failing instruction.
pub fn expect_custom_error(context: &mut SdkLocalnetContext, ixs: Vec<Instruction>, payer: &str) -> u32 {
    match context.try_send_instructions_with_metadata(ixs, payer) {
        Ok(_) => panic!("transaction should fail"),
        Err(failure) => match failure.err {
            TransactionError::InstructionError(_, InstructionError::Custom(code)) => code,
            other => panic!("unexpected error {other:?}\n{}", failure.meta.logs.join("\n")),
        },
    }
}

/// Hawkeye/Phoenix accounts in the order the program expects: hawkeye, phoenix, global config,
/// perp asset map. Index and buffer accounts go at the end of the instruction.
pub fn hawkeye_metas(context: &SdkLocalnetContext) -> Vec<AccountMeta> {
    vec![
        AccountMeta::new_readonly(HAWKEYE_PROGRAM_ID, false),
        AccountMeta::new_readonly(*PHOENIX_PROGRAM_ID, false),
        AccountMeta::new_readonly(*PHOENIX_GLOBAL_CONFIGURATION, false),
        AccountMeta::new_readonly(
            parse_pubkey(&context.fixture.addresses.perp_asset_map).unwrap(),
            false,
        ),
    ]
}

pub fn index_and_buffer_metas(context: &SdkLocalnetContext) -> Vec<AccountMeta> {
    parse_pubkeys(&context.fixture.addresses.global_trader_index)
        .into_iter()
        .chain(parse_pubkeys(&context.fixture.addresses.active_trader_buffer))
        .map(|k| AccountMeta::new(k, false))
        .collect()
}

pub fn index_counts(context: &SdkLocalnetContext) -> (u8, u8) {
    (
        context.fixture.addresses.global_trader_index.len() as u8,
        context.fixture.addresses.active_trader_buffer.len() as u8,
    )
}

pub fn view_nav_ix(context: &SdkLocalnetContext, symbol: &str, isolated: bool) -> Instruction {
    let (gti, atb) = index_counts(context);
    let mut accounts = vec![
        AccountMeta::new_readonly(worldview_key(symbol), false),
        AccountMeta::new_readonly(mint_key(symbol), false),
    ];
    accounts.extend(hawkeye_metas(context));
    accounts.push(AccountMeta::new_readonly(
        trader_key(symbol, CROSS_SUBACCOUNT),
        false,
    ));
    if isolated {
        accounts.push(AccountMeta::new_readonly(
            trader_key(symbol, ISOLATED_SUBACCOUNT),
            false,
        ));
    }
    accounts.extend(index_and_buffer_metas(context));
    program_ix(
        macromemes::tag::VIEW_NAV,
        &ViewNavParams {
            global_trader_index_count: gti,
            active_trader_buffer_count: atb,
        },
        accounts,
    )
}

pub fn view_nav(context: &mut SdkLocalnetContext, symbol: &str, isolated: bool) -> NavView {
    let ix = view_nav_ix(context, symbol, isolated);
    let meta = context.send_instructions_with_metadata(vec![ix], "payer", "view-nav");
    borsh::BorshDeserialize::deserialize(&mut &meta.return_data.data[..]).expect("NavView return data")
}

/// Registers the cross trader and initializes a worldview with the given legs.
pub fn create_worldview(context: &mut SdkLocalnetContext, symbol: &str, legs: [Leg; 2]) {
    register_cross_trader(context, symbol);
    let admin = context.signer_pubkey("payer");
    let ix = initialize_ix(context, admin, params(symbol, admin, legs));
    context.send_instructions(vec![ix], "payer", "initialize");
}

/// Fills the fixture order books and sets oracle prices, so markets can trade.
pub fn prime_markets(context: &mut SdkLocalnetContext) {
    context.send_fixture_transaction("oracleSetPrices");
    context.send_fixture_transaction("splineUpdatePrices");
    context.send_fixture_transaction("orderbookPlaceLevels");
}

/// Venue accounts in the order `venue.rs` expects. `markets` are the two legs' fixture symbols.
pub fn venue_metas(
    context: &SdkLocalnetContext,
    symbol: &str,
    markets: [&str; 2],
    isolated: bool,
) -> Vec<AccountMeta> {
    let addresses = &context.fixture.addresses;
    let mut accounts = vec![
        AccountMeta::new_readonly(SPL_TOKEN_PROGRAM_ID, false),
        AccountMeta::new_readonly(phoenix_rise::ix::constants::EMBER_PROGRAM_ID, false),
        AccountMeta::new_readonly(parse_pubkey(&addresses.ember_state).unwrap(), false),
        AccountMeta::new(parse_pubkey(&addresses.ember_vault).unwrap(), false),
        AccountMeta::new_readonly(context.fake_usdc_mint(), false),
        AccountMeta::new(context.phoenix_collateral_mint(), false),
        AccountMeta::new_readonly(*PHOENIX_PROGRAM_ID, false),
        AccountMeta::new_readonly(*PHOENIX_LOG_AUTHORITY, false),
        AccountMeta::new(*PHOENIX_GLOBAL_CONFIGURATION, false),
        AccountMeta::new(parse_pubkey(&addresses.perp_asset_map).unwrap(), false),
        AccountMeta::new(parse_pubkey(&addresses.global_vault).unwrap(), false),
        AccountMeta::new_readonly(HAWKEYE_PROGRAM_ID, false),
        AccountMeta::new(trader_key(symbol, CROSS_SUBACCOUNT), false),
    ];
    if isolated {
        accounts.push(AccountMeta::new(trader_key(symbol, ISOLATED_SUBACCOUNT), false));
    }
    for market in markets {
        let market = context.market(market);
        accounts.push(AccountMeta::new(parse_pubkey(&market.orderbook).unwrap(), false));
        accounts.push(AccountMeta::new(parse_pubkey(&market.spline).unwrap(), false));
    }
    accounts.extend(index_and_buffer_metas(context));
    accounts
}

/// Creates (idempotently) `owner`'s associated token account for `mint`.
pub fn create_ata_ix(payer: Pubkey, owner: Pubkey, mint: Pubkey) -> Instruction {
    Instruction {
        program_id: ASSOCIATED_TOKEN_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(payer, true),
            AccountMeta::new(ata(&owner, &mint), false),
            AccountMeta::new_readonly(owner, false),
            AccountMeta::new_readonly(mint, false),
            AccountMeta::new_readonly(SYSTEM_PROGRAM_ID, false),
            AccountMeta::new_readonly(SPL_TOKEN_PROGRAM_ID, false),
        ],
        data: vec![1],
    }
}

pub struct Minter {
    /// Signer seed: the fee payer key for this actor's transactions.
    pub name: String,
    pub pubkey: Pubkey,
    pub usdc: Pubkey,
}

/// A fixture actor with fresh fake USDC and a share token account for `symbol`.
pub fn minter(context: &mut SdkLocalnetContext, name: &'static str, symbol: &str, usdc: u64) -> Minter {
    let actor = context.actor(name);
    let pubkey = parse_pubkey(&actor.pubkey).unwrap();
    context.airdrop_usdc_to_actor(name, usdc);
    let ix = create_ata_ix(pubkey, pubkey, mint_key(symbol));
    context.send_instructions(vec![ix], &actor.seed, "create-share-ata");
    Minter {
        name: actor.seed.clone(),
        pubkey,
        usdc: parse_pubkey(&actor.fake_usdc_token_account).unwrap(),
    }
}

pub fn mint_ix(
    context: &SdkLocalnetContext,
    symbol: &str,
    markets: [&str; 2],
    isolated: bool,
    user: &Minter,
    usdc_in: u64,
    min_shares_out: u64,
) -> Instruction {
    let (gti, atb) = index_counts(context);
    let mut accounts = vec![
        AccountMeta::new(user.pubkey, true),
        AccountMeta::new_readonly(worldview_key(symbol), false),
        AccountMeta::new(mint_key(symbol), false),
        AccountMeta::new(user.usdc, false),
        AccountMeta::new(ata(&user.pubkey, &mint_key(symbol)), false),
        AccountMeta::new(vault_usdc_key(context, symbol), false),
        AccountMeta::new(vault_collateral_key(context, symbol), false),
    ];
    accounts.extend(venue_metas(context, symbol, markets, isolated));
    program_ix(
        macromemes::tag::MINT,
        &macromemes::instructions::mint::MintParams {
            usdc_in,
            min_shares_out,
            global_trader_index_count: gti,
            active_trader_buffer_count: atb,
        },
        accounts,
    )
}

pub fn with_compute_budget(ix: Instruction) -> Vec<Instruction> {
    vec![
        solana_compute_budget_interface::ComputeBudgetInstruction::set_compute_unit_limit(1_400_000),
        ix,
    ]
}

pub fn token_balance(context: &SdkLocalnetContext, account: &Pubkey) -> u64 {
    context.token_amount(account)
}

pub fn redeem_ix(
    context: &SdkLocalnetContext,
    symbol: &str,
    markets: [&str; 2],
    isolated: bool,
    user: &Minter,
    shares: u64,
    min_usdc_out: u64,
) -> Instruction {
    let (gti, atb) = index_counts(context);
    let mut accounts = vec![
        AccountMeta::new(user.pubkey, true),
        AccountMeta::new_readonly(worldview_key(symbol), false),
        AccountMeta::new(mint_key(symbol), false),
        AccountMeta::new(ata(&user.pubkey, &mint_key(symbol)), false),
        AccountMeta::new(user.usdc, false),
        AccountMeta::new(vault_usdc_key(context, symbol), false),
        AccountMeta::new(vault_collateral_key(context, symbol), false),
        AccountMeta::new(
            parse_pubkey(&context.fixture.addresses.withdraw_queue).unwrap(),
            false,
        ),
    ];
    accounts.extend(venue_metas(context, symbol, markets, isolated));
    program_ix(
        macromemes::tag::REDEEM,
        &macromemes::instructions::redeem::RedeemParams {
            shares,
            min_usdc_out,
            global_trader_index_count: gti,
            active_trader_buffer_count: atb,
        },
        accounts,
    )
}

/// The fixture's USDC deposit cooldown is 150 slots (mainnet: 0). Moves the clock past it and
/// refreshes prices, which go stale when the clock jumps.
pub fn pass_deposit_cooldown(context: &mut SdkLocalnetContext) {
    let slot = context.svm.get_sysvar::<solana_clock::Clock>().slot;
    context.svm.warp_to_slot(slot + 151);
    prime_markets(context);
}

pub fn rebalance_ix(
    context: &SdkLocalnetContext,
    symbol: &str,
    markets: [&str; 2],
    isolated: bool,
    keeper: Pubkey,
) -> Instruction {
    let (gti, atb) = index_counts(context);
    let mut accounts = vec![
        AccountMeta::new_readonly(keeper, true),
        AccountMeta::new_readonly(worldview_key(symbol), false),
    ];
    accounts.extend(venue_metas(context, symbol, markets, isolated));
    program_ix(
        macromemes::tag::REBALANCE,
        &macromemes::instructions::rebalance::RebalanceParams {
            global_trader_index_count: gti,
            active_trader_buffer_count: atb,
        },
        accounts,
    )
}

pub fn update_config_ix(
    symbol: &str,
    admin: Pubkey,
    params: macromemes::instructions::update_config::UpdateConfigParams,
) -> Instruction {
    program_ix(
        macromemes::tag::UPDATE_CONFIG,
        &params,
        vec![
            AccountMeta::new_readonly(admin, true),
            AccountMeta::new(worldview_key(symbol), false),
        ],
    )
}
