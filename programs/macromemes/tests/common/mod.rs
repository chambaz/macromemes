//! Shared LiteSVM setup: the real mainnet Phoenix, Ember and Hawkeye binaries plus our program.

#![allow(dead_code)]

use std::path::PathBuf;

use phoenix_rise_litesvm_test::{
    SdkLocalnetContext, SdkLocalnetProgram, default_sdk_localnet_fixture,
    find_sdk_localnet_program_paths,
};
use solana_pubkey::Pubkey;

pub fn program_id() -> Pubkey {
    Pubkey::new_from_array(macromemes::ID)
}

/// Fails, never skips, when a binary is missing.
pub fn setup() -> SdkLocalnetContext {
    let phoenix = find_sdk_localnet_program_paths()
        .expect("Phoenix binaries missing: run tests from the repo so .cargo/config.toml applies");
    let ours = program_so();
    assert!(ours.exists(), "missing {}: run `cargo build-sbf` first", ours.display());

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
