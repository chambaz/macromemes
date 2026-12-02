//! Account creation helpers.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::pubkey::Pubkey;
use pinocchio::sysvars::Sysvar;
use pinocchio::sysvars::rent::Rent;
use pinocchio_system::instructions::{Allocate, Assign, CreateAccount, Transfer};

/// Creates a rent-exempt PDA account owned by `owner`.
///
/// Works even if someone already sent lamports to the address: `CreateAccount` fails on a
/// funded account, so a public PDA could otherwise be blocked by a 1-lamport transfer.
pub fn create_pda_account(
    payer: &AccountInfo,
    account: &AccountInfo,
    space: usize,
    owner: &Pubkey,
    signer: &[Signer],
) -> ProgramResult {
    let rent_exempt = Rent::get()?.minimum_balance(space);
    let current = account.lamports();
    if current == 0 {
        return CreateAccount {
            from: payer,
            to: account,
            lamports: rent_exempt,
            space: space as u64,
            owner,
        }
        .invoke_signed(signer);
    }
    if current < rent_exempt {
        Transfer {
            from: payer,
            to: account,
            lamports: rent_exempt - current,
        }
        .invoke()?;
    }
    Allocate {
        account,
        space: space as u64,
    }
    .invoke_signed(signer)?;
    Assign { account, owner }.invoke_signed(signer)
}
