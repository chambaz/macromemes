//! MacroMemes: worldview tokens backed by Phoenix perp baskets.
//!
//! Each worldview is a program PDA that is also a Phoenix trader authority. It holds a fixed
//! two-leg basket at a fixed leverage. Minting opens the minter's share of the basket on
//! Phoenix's order book in the same transaction; redeeming closes it and returns USDC.

pub mod error;

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::{ProgramResult, entrypoint};

use crate::error::MacroMemesError;

pinocchio_pubkey::declare_id!("7ti5pmbDufcf9BZh6XNMcEcsBi7asox1GNvX4e5HqaFE");

entrypoint!(process_instruction);

pub fn process_instruction(
    program_id: &Pubkey,
    _accounts: &[AccountInfo],
    data: &[u8],
) -> ProgramResult {
    if program_id != &ID {
        return Err(ProgramError::IncorrectProgramId);
    }
    // The first byte of instruction data selects the instruction.
    let (&tag, _rest) = data.split_first().ok_or(MacroMemesError::UnknownInstruction)?;
    match tag {
        _ => Err(MacroMemesError::UnknownInstruction.into()),
    }
}
