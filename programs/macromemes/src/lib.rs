//! MacroMemes: worldview tokens backed by Phoenix perp baskets.
//!
//! Each worldview is a program PDA that is also a Phoenix trader authority. It holds a fixed
//! basket of up to six legs at a fixed leverage. Minting opens the minter's share of the basket on
//! Phoenix's order book in the same transaction; redeeming closes it and returns USDC.

pub mod accounts;
pub mod collateral;
pub mod cpi;
pub mod error;
pub mod instructions;
pub mod math;
pub mod phoenix;
pub mod state;
pub mod venue;

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::{ProgramResult, entrypoint};

use crate::error::MacroMemesError;

pinocchio_pubkey::declare_id!("7ti5pmbDufcf9BZh6XNMcEcsBi7asox1GNvX4e5HqaFE");

/// Upper bound on accounts in one Phoenix CPI. Keeps scratch buffers within the BPF stack.
pub const MAX_CPI_ACCOUNTS: usize = 16;

/// Instruction tags: the first byte of instruction data.
pub mod tag {
    pub const INITIALIZE_WORLDVIEW: u8 = 0;
    pub const VIEW_NAV: u8 = 1;
    pub const MINT: u8 = 2;
    pub const REDEEM: u8 = 3;
    pub const REBALANCE: u8 = 4;
    pub const UPDATE_CONFIG: u8 = 5;
    pub const CREATE_METADATA: u8 = 6;
}

entrypoint!(process_instruction);

pub fn process_instruction(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    if program_id != &ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    // The first byte of instruction data selects the instruction.
    let (&tag, data) = data.split_first().ok_or(MacroMemesError::UnknownInstruction)?;
    match tag {
        tag::INITIALIZE_WORLDVIEW => instructions::initialize::process(accounts, data),
        tag::VIEW_NAV => instructions::view_nav::process(accounts, data),
        tag::MINT => instructions::mint::process(accounts, data),
        tag::REDEEM => instructions::redeem::process(accounts, data),
        tag::REBALANCE => instructions::rebalance::process(accounts, data),
        tag::UPDATE_CONFIG => instructions::update_config::process(accounts, data),
        tag::CREATE_METADATA => instructions::create_metadata::process(accounts, data),
        _ => Err(MacroMemesError::UnknownInstruction.into()),
    }
}
