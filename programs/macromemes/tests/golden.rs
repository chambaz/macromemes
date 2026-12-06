//! Golden byte vectors for the instruction parameters. The web client's codecs
//! (`web/src/lib/program/codecs.test.ts`) must produce the same bytes.
use macromemes::instructions::create_metadata::CreateMetadataParams;
use macromemes::instructions::initialize::InitializeParams;
use macromemes::instructions::mint::MintParams;
use macromemes::instructions::redeem::RedeemParams;
use macromemes::instructions::update_config::UpdateConfigParams;
use macromemes::state::Leg;

fn hex(bytes: Vec<u8>) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub const INITIALIZE: &str = "040000004841574b0303030303030303030303030303030303030303030303030303030303030303204e640000f2052a01000000809698000000000002000000140001000101010101010101010101010101010101010101010101010101010101010101020202020202020202020202020202020202020202020202020202020202020290e801690001000101010101010101010101010101010101010101010101010101010101010101020202020202020202020202020202020202020202020202020202020202020236050001";
pub const MINT: &str = "80f0fa020000000040aeeb02000000000101";
pub const REDEEM: &str = "070000000000000008000000000000000102";
pub const UPDATE_CONFIG: &str = "010100000109000000000000000000";
pub const CREATE_METADATA: &str =
    "040000004841574b040000004841574b1600000068747470733a2f2f782e696f2f4841574b2e6a736f6e";

#[test]
fn golden_vectors() {
    let leg = |asset_id, weight_bps, subaccount| Leg {
        asset_id,
        orderbook: [1; 32],
        spline: [2; 32],
        weight_bps,
        subaccount,
    };
    let initialize = InitializeParams {
        symbol: b"HAWK".to_vec(),
        keeper: [3; 32],
        leverage_bps: 20_000,
        max_slippage_bps: 100,
        deposit_cap: 5_000_000_000,
        min_mint: 10_000_000,
        legs: vec![leg(65_556, -6_000, 1), leg(65_641, 1_334, 0)],
        global_trader_index_count: 1,
    };
    let mint = MintParams {
        usdc_in: 50_000_000,
        min_shares_out: 49_000_000,
        global_trader_index_count: 1,
        active_trader_buffer_count: 1,
    };
    let redeem = RedeemParams {
        shares: 7,
        min_usdc_out: 8,
        global_trader_index_count: 1,
        active_trader_buffer_count: 2,
    };
    let update = UpdateConfigParams {
        paused: Some(true),
        deposit_cap: Some(9),
        ..Default::default()
    };
    assert_eq!(hex(borsh::to_vec(&initialize).unwrap()), INITIALIZE);
    assert_eq!(hex(borsh::to_vec(&mint).unwrap()), MINT);
    assert_eq!(hex(borsh::to_vec(&redeem).unwrap()), REDEEM);
    assert_eq!(hex(borsh::to_vec(&update).unwrap()), UPDATE_CONFIG);
    let metadata = CreateMetadataParams {
        name: "HAWK".into(),
        symbol: "HAWK".into(),
        uri: "https://x.io/HAWK.json".into(),
    };
    assert_eq!(hex(borsh::to_vec(&metadata).unwrap()), CREATE_METADATA);
}
