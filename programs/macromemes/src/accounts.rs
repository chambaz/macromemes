//! Account creation helpers.

use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::slice_invoke;
use pinocchio::instruction::{AccountMeta, Instruction, Signer};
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

/// Creates `owner`'s associated token account for `mint` (idempotent).
pub fn create_associated_token_account(
    payer: &AccountInfo,
    account: &AccountInfo,
    owner: &AccountInfo,
    mint: &AccountInfo,
    system_program: &AccountInfo,
    token_program: &AccountInfo,
    associated_token_program: &AccountInfo,
) -> ProgramResult {
    const CREATE_IDEMPOTENT: u8 = 1;
    slice_invoke(
        &Instruction {
            program_id: associated_token_program.key(),
            accounts: &[
                AccountMeta::writable_signer(payer.key()),
                AccountMeta::writable(account.key()),
                AccountMeta::readonly(owner.key()),
                AccountMeta::readonly(mint.key()),
                AccountMeta::readonly(system_program.key()),
                AccountMeta::readonly(token_program.key()),
            ],
            data: &[CREATE_IDEMPOTENT],
        },
        &[payer, account, owner, mint, system_program, token_program],
    )
}
