//! `create_metadata`, against Metaplex Token Metadata's mainnet binary
//! (`tests/fixtures/mpl_token_metadata.so`, see its README).
mod common;

use common::*;
use macromemes::error::MacroMemesError;
use macromemes::instructions::create_metadata::{CreateMetadataParams, TOKEN_METADATA_PROGRAM_ID};
use macromemes::state::CROSS_SUBACCOUNT;
use phoenix_rise::ix::constants::SYSTEM_PROGRAM_ID;
use phoenix_rise_litesvm_test::SdkLocalnetContext;
use solana_instruction::AccountMeta;
use solana_pubkey::Pubkey;

const SYMBOL: &str = "HAWK";

fn metaplex() -> Pubkey {
    key(TOKEN_METADATA_PROGRAM_ID)
}

fn setup_hawk() -> SdkLocalnetContext {
    let mut context = setup();
    let path =
        std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/mpl_token_metadata.so");
    context
        .svm
        .add_program_from_file(metaplex(), path)
        .expect("Metaplex binary");
    let legs = [
        leg(&context, "BTC", BTC, -8_000, CROSS_SUBACCOUNT),
        leg(&context, "ETH", ETH, -2_000, CROSS_SUBACCOUNT),
    ];
    create_worldview(&mut context, SYMBOL, legs);
    context
}

fn metadata_key() -> Pubkey {
    Pubkey::find_program_address(
        &[b"metadata", metaplex().as_ref(), mint_key(SYMBOL).as_ref()],
        &metaplex(),
    )
    .0
}

fn create_metadata_ix(admin: Pubkey) -> solana_instruction::Instruction {
    program_ix(
        macromemes::tag::CREATE_METADATA,
        &CreateMetadataParams {
            name: "HAWK".into(),
            symbol: "HAWK".into(),
            uri: "https://macromemes.example/tokens/HAWK.json".into(),
        },
        vec![
            AccountMeta::new(admin, true),
            AccountMeta::new_readonly(worldview_key(SYMBOL), false),
            AccountMeta::new_readonly(mint_key(SYMBOL), false),
            AccountMeta::new(metadata_key(), false),
            AccountMeta::new_readonly(metaplex(), false),
            AccountMeta::new_readonly(SYSTEM_PROGRAM_ID, false),
        ],
    )
}

/// A borsh string in Metaplex's account, which pads names with NUL bytes.
fn read_string(data: &[u8], offset: &mut usize) -> String {
    let len = u32::from_le_bytes(data[*offset..*offset + 4].try_into().unwrap()) as usize;
    let text = String::from_utf8_lossy(&data[*offset + 4..*offset + 4 + len]);
    *offset += 4 + len;
    text.trim_end_matches('\0').to_string()
}

#[test]
fn admin_creates_the_share_mints_metadata() {
    let mut context = setup_hawk();
    let admin = context.signer_pubkey("payer");
    context.send_instructions(vec![create_metadata_ix(admin)], "payer", "create-metadata");

    // Metadata layout: key (1), update authority (32), mint (32), name, symbol, uri.
    let account = context
        .svm
        .get_account(&metadata_key())
        .expect("metadata account");
    assert_eq!(account.owner, metaplex());
    let data = &account.data;
    assert_eq!(&data[1..33], admin.as_ref(), "the admin is the update authority");
    assert_eq!(&data[33..65], mint_key(SYMBOL).as_ref());
    let mut offset = 65;
    assert_eq!(read_string(data, &mut offset), "HAWK");
    assert_eq!(read_string(data, &mut offset), "HAWK");
    assert_eq!(
        read_string(data, &mut offset),
        "https://macromemes.example/tokens/HAWK.json"
    );
}

#[test]
fn only_the_admin_can_create_metadata() {
    let mut context = setup_hawk();
    let stranger = context.add_signer("stranger", 1_000_000_000);
    assert_eq!(
        expect_custom_error(&mut context, vec![create_metadata_ix(stranger)], "stranger"),
        MacroMemesError::Unauthorized as u32
    );
}
