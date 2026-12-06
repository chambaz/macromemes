//! Shared LiteSVM setup: the real mainnet Phoenix, Ember and Hawkeye binaries plus our program.

#![allow(dead_code)]

use std::path::PathBuf;

use borsh::BorshSerialize;
use macromemes::instructions::initialize::InitializeParams;
use macromemes::instructions::view_nav::{NavView, ViewNavParams};
use macromemes::state::{
    CROSS_SUBACCOUNT, Leg, Worldview, mint_address, phoenix_trader_address, worldview_address,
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

/// The first isolated subaccount: tests with one isolated leg use it.
pub const ISOLATED_SUBACCOUNT: u8 = 1;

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
    // Mainnet's GOLD, WTIOIL and EURUSD count 0% of unrealized profit toward withdrawals
    // (TLT 1%); the fixture counts 30%. Use the mainnet rule so tests see real exit limits.
    for market in ["BTC", "ETH", "SOL"] {
        set_upnl_for_withdrawals(&mut context, market, 0);
    }
    install_upgrade_authority(&mut context);
    // The fixture runs a 150-slot deposit cooldown; mainnet has none, and mint refuses to run
    // under one (see `set_deposit_cooldown`).
    set_deposit_cooldown(&mut context, 0);
    context
}

/// Sets Phoenix's `deposit_cooldown_period_in_slots` in the global config.
pub fn set_deposit_cooldown(context: &mut SdkLocalnetContext, slots: u64) {
    use phoenix_rise::accounts::global_config::GlobalConfig;
    let key = *PHOENIX_GLOBAL_CONFIGURATION;
    let mut account = context.svm.get_account(&key).unwrap();
    // GlobalConfigPrefixRaw: the cooldown is the u64 at byte 512, after quote_decimals at 505.
    assert_eq!(account.data[505], 6, "global config layout changed");
    account.data[512..520].copy_from_slice(&slots.to_le_bytes());
    let config = GlobalConfig::try_from_account_bytes(&account.data).unwrap();
    assert_eq!(config.deposit_cooldown_period_in_slots(), slots);
    context.svm.set_account(key, account).unwrap();
}

/// BPF upgradeable loader, which owns a deployed program's ProgramData account.
pub const UPGRADEABLE_LOADER: Pubkey = solana_pubkey::pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");

pub fn program_data_key() -> Pubkey {
    Pubkey::find_program_address(&[program_id().as_ref()], &UPGRADEABLE_LOADER).0
}

/// LiteSVM loads our program as non-upgradeable, so write the ProgramData account that a real
/// deploy creates, with the fixture "payer" as upgrade authority (it initializes worldviews).
fn install_upgrade_authority(context: &mut SdkLocalnetContext) {
    let authority = context.signer_pubkey("payer");
    let mut data = Vec::with_capacity(45);
    data.extend_from_slice(&3u32.to_le_bytes()); // UpgradeableLoaderState::ProgramData
    data.extend_from_slice(&0u64.to_le_bytes()); // deployment slot
    data.push(1); // Some(upgrade_authority)
    data.extend_from_slice(authority.as_ref());
    let account = solana_account::Account {
        lamports: 1_000_000_000,
        data,
        owner: UPGRADEABLE_LOADER,
        executable: false,
        rent_epoch: 0,
    };
    context.svm.set_account(program_data_key(), account).unwrap();
}

/// Sets a market's "unrealized profit counted for withdrawals" risk factor.
pub fn set_upnl_for_withdrawals(context: &mut SdkLocalnetContext, symbol: &str, value: u8) {
    use phoenix_rise::accounts::perp_asset_map::{PerpAssetMap, RiskParams};
    let key = parse_pubkey(&context.fixture.addresses.perp_asset_map).unwrap();
    let mut account = context.svm.get_account(&key).unwrap();
    let risk: RiskParams = {
        let map = PerpAssetMap::try_from_account_bytes(&account.data).unwrap();
        *map.find_by_symbol(symbol)
            .unwrap()
            .unwrap()
            .metadata
            .risk_params()
    };
    let needle = bytemuck::bytes_of(&risk).to_vec();
    let at = account
        .data
        .windows(needle.len())
        .position(|w| w == &needle[..])
        .unwrap();
    let field = core::mem::offset_of!(RiskParams, upnl_risk_factor_for_withdrawals);
    let size = core::mem::size_of_val(&risk.upnl_risk_factor_for_withdrawals);
    account.data[at + field..at + field + size].fill(0);
    account.data[at + field] = value;
    context.svm.set_account(key, account).unwrap();
}

/// Sets Phoenix's withdrawal fee (mainnet: 500_000 = 0.50 USDC; the fixture: 0).
pub fn set_withdrawal_fee(context: &mut SdkLocalnetContext, fee: u64) {
    use phoenix_rise::accounts::withdraw_queue::WithdrawQueueHeader;
    let queue = parse_pubkey(&context.fixture.addresses.withdraw_queue).unwrap();
    let mut account = context.svm.get_account(&queue).unwrap();
    // Header layout ends with: withdrawal_fee, enqueueing_fee, reserved[5].
    let offset = core::mem::size_of::<WithdrawQueueHeader>() - 8 * 7;
    account.data[offset..offset + 8].copy_from_slice(&fee.to_le_bytes());
    context.svm.set_account(queue, account).unwrap();
}

/// Moves a market and has the fixture maker quote around the new price, as real books do.
pub fn move_price(context: &mut SdkLocalnetContext, market: &str, price_usd: f64) {
    use phoenix_rise::ix::types::Side;
    context.move_market_price_usd(market, price_usd);
    let mid = context.market(market).price_usd_to_ticks(price_usd, 6);
    post_limit_orders(
        context,
        market,
        &[(Side::Bid, mid - mid / 500), (Side::Ask, mid + mid / 500)],
    );
}

/// The fixture's market maker rests 5,000 lots at each (side, price in ticks).
pub fn post_limit_orders(
    context: &mut SdkLocalnetContext,
    market: &str,
    orders: &[(phoenix_rise::ix::types::Side, u64)],
) {
    use phoenix_rise::ix::limit_order::{LimitOrderParams, create_place_limit_order_ix};
    use phoenix_rise::ix::types::SelfTradeBehavior;
    let m = context.market(market);
    let maker = context.actor("orderbookTrader");
    let mut ixs = vec![];
    for &(side, price) in orders {
        let params = LimitOrderParams::builder()
            .trader(parse_pubkey(&maker.pubkey).unwrap())
            .trader_account(parse_pubkey(&maker.trader_account).unwrap())
            .perp_asset_map(parse_pubkey(&context.fixture.addresses.perp_asset_map).unwrap())
            .orderbook(parse_pubkey(&m.orderbook).unwrap())
            .spline_collection(parse_pubkey(&m.spline).unwrap())
            .global_trader_index(parse_pubkeys(&context.fixture.addresses.global_trader_index))
            .active_trader_buffer(parse_pubkeys(&context.fixture.addresses.active_trader_buffer))
            .side(side)
            .price_in_ticks(price)
            .num_base_lots(5_000)
            .self_trade_behavior(SelfTradeBehavior::CancelProvide)
            .symbol(market)
            .build()
            .unwrap();
        ixs.push(create_place_limit_order_ix(params).unwrap().into());
    }
    context.svm.expire_blockhash();
    context.send_instructions(ixs, &maker.seed, "post-liquidity");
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

/// After every holder has redeemed: only the dead shares are left, and they hold at least their
/// pro-rata value from before (redeemers pay their own closing costs).
pub fn assert_only_dead_shares_left(
    end: &macromemes::instructions::view_nav::NavView,
    per_share_before: f64,
) {
    use macromemes::state::DEAD_SHARES;
    assert_eq!(end.supply, DEAD_SHARES, "only the dead shares are left");
    let fair = DEAD_SHARES as f64 * per_share_before;
    assert!(
        end.equity as f64 >= fair * 0.999,
        "dead shares hold {} of a fair {fair}",
        end.equity
    );
}

/// The worldview's own share account, where the first mint locks `DEAD_SHARES`.
pub fn dead_shares_key(symbol: &str) -> Pubkey {
    ata(&worldview_key(symbol), &mint_key(symbol))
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

pub fn params(symbol: &str, keeper: Pubkey, legs: impl Into<Vec<Leg>>) -> InitializeParams {
    InitializeParams {
        symbol: symbol.as_bytes().to_vec(),
        keeper: keeper.to_bytes(),
        leverage_bps: 20_000,
        max_slippage_bps: 100,
        deposit_cap: 5_000_000_000,
        min_mint: 10_000_000,
        legs: legs.into(),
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
        AccountMeta::new(dead_shares_key(&symbol), false),
        AccountMeta::new_readonly(SYSTEM_PROGRAM_ID, false),
        AccountMeta::new_readonly(SPL_TOKEN_PROGRAM_ID, false),
        AccountMeta::new_readonly(ASSOCIATED_TOKEN_PROGRAM_ID, false),
        AccountMeta::new_readonly(program_data_key(), false),
    ];
    if params.legs.iter().any(Leg::is_isolated) {
        let gti = parse_pubkeys(&context.fixture.addresses.global_trader_index);
        params.global_trader_index_count = gti.len() as u8;
        accounts.extend([
            AccountMeta::new_readonly(*PHOENIX_PROGRAM_ID, false),
            AccountMeta::new_readonly(*PHOENIX_LOG_AUTHORITY, false),
            AccountMeta::new(*PHOENIX_GLOBAL_CONFIGURATION, false),
            AccountMeta::new(trader_key(&symbol, CROSS_SUBACCOUNT), false),
        ]);
        accounts.extend(isolated_trader_metas(&symbol, &params.legs, true));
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

/// The worldview's legs, read from its account, as a client would.
pub fn worldview_legs(context: &SdkLocalnetContext, symbol: &str) -> Vec<Leg> {
    let data = context.account_data(&worldview_key(symbol));
    let worldview =
        <Worldview as borsh::BorshDeserialize>::deserialize(&mut &data[..]).expect("worldview account");
    worldview.legs().to_vec()
}

/// One trader account per isolated leg, in leg order.
pub fn isolated_trader_metas(symbol: &str, legs: &[Leg], writable: bool) -> Vec<AccountMeta> {
    legs.iter()
        .filter(|leg| leg.is_isolated())
        .map(|leg| {
            let key = trader_key(symbol, leg.subaccount);
            if writable {
                AccountMeta::new(key, false)
            } else {
                AccountMeta::new_readonly(key, false)
            }
        })
        .collect()
}

pub fn view_nav_ix(context: &SdkLocalnetContext, symbol: &str) -> Instruction {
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
    accounts.extend(isolated_trader_metas(
        symbol,
        &worldview_legs(context, symbol),
        false,
    ));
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

pub fn view_nav(context: &mut SdkLocalnetContext, symbol: &str) -> NavView {
    let ix = view_nav_ix(context, symbol);
    let meta = context.send_instructions_with_metadata(vec![ix], "payer", "view-nav");
    borsh::BorshDeserialize::deserialize(&mut &meta.return_data.data[..]).expect("NavView return data")
}

/// Registers the cross trader and initializes a worldview with the given legs.
pub fn create_worldview(context: &mut SdkLocalnetContext, symbol: &str, legs: impl Into<Vec<Leg>>) {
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

/// Venue accounts in the order `venue.rs` expects, from the worldview's legs.
pub fn venue_metas(context: &SdkLocalnetContext, symbol: &str) -> Vec<AccountMeta> {
    let legs = worldview_legs(context, symbol);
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
    accounts.extend(isolated_trader_metas(symbol, &legs, true));
    for leg in &legs {
        accounts.push(AccountMeta::new(key(leg.orderbook), false));
        accounts.push(AccountMeta::new(key(leg.spline), false));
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
        AccountMeta::new(dead_shares_key(symbol), false),
    ];
    accounts.extend(venue_metas(context, symbol));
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
    accounts.extend(venue_metas(context, symbol));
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

pub fn rebalance_ix(context: &SdkLocalnetContext, symbol: &str, keeper: Pubkey) -> Instruction {
    let (gti, atb) = index_counts(context);
    let mut accounts = vec![
        AccountMeta::new_readonly(keeper, true),
        AccountMeta::new(worldview_key(symbol), false),
    ];
    accounts.extend(venue_metas(context, symbol));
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

/// One trader account's Hawkeye margin view, read from the test side.
pub fn account_margin(
    context: &mut SdkLocalnetContext,
    trader: Pubkey,
) -> phoenix_rise::ix::hawkeye::ViewMarginReturn {
    use phoenix_rise::ix::hawkeye::{
        HawkeyeTraderViewAccounts, create_hawkeye_view_margin_ix, decode_hawkeye_return,
    };
    let accounts = HawkeyeTraderViewAccounts {
        phoenix_program_id: *PHOENIX_PROGRAM_ID,
        global_config: *PHOENIX_GLOBAL_CONFIGURATION,
        global_trader_index: parse_pubkeys(&context.fixture.addresses.global_trader_index),
        active_trader_buffer: parse_pubkeys(&context.fixture.addresses.active_trader_buffer),
        perp_asset_map: parse_pubkey(&context.fixture.addresses.perp_asset_map).unwrap(),
        trader,
    };
    context.svm.expire_blockhash();
    let meta = context.send_instructions_with_metadata(
        vec![create_hawkeye_view_margin_ix(accounts).into()],
        "payer",
        "view-margin",
    );
    decode_hawkeye_return(&meta.return_data.data, "view_margin").unwrap()
}

/// Moves `amount` share tokens from one holder to another.
pub fn transfer_shares(
    context: &mut SdkLocalnetContext,
    symbol: &str,
    from: &Minter,
    to: &Minter,
    amount: u64,
) {
    let mut data = vec![3u8]; // SPL Token Transfer
    data.extend_from_slice(&amount.to_le_bytes());
    let ix = Instruction {
        program_id: SPL_TOKEN_PROGRAM_ID,
        accounts: vec![
            AccountMeta::new(ata(&from.pubkey, &mint_key(symbol)), false),
            AccountMeta::new(ata(&to.pubkey, &mint_key(symbol)), false),
            AccountMeta::new_readonly(from.pubkey, true),
        ],
        data,
    };
    context.svm.expire_blockhash();
    context.send_instructions(vec![ix], &from.name, "transfer-shares");
}

/// The worldview account, decoded.
pub fn worldview_state(context: &SdkLocalnetContext, symbol: &str) -> Worldview {
    let data = context.account_data(&worldview_key(symbol));
    <Worldview as borsh::BorshDeserialize>::deserialize(&mut &data[..]).expect("worldview account")
}
