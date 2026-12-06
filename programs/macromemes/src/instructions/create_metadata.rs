//! `create_metadata`: give the share mint a name, symbol and image in wallets, through Metaplex
//! Token Metadata. Admin only, once per worldview (Metaplex refuses a second create).
//!
//! The worldview PDA signs as the mint authority. The admin becomes the metadata's update
//! authority, so the name and image can change later directly in Metaplex, with no program upgrade.
//!
//! Accounts:
//! 0. admin                   signer, writable: pays rent, becomes the update authority
//! 1. worldview
//! 2. share_mint
//! 3. metadata                writable: Metaplex PDA ["metadata", metadata_program, share_mint]
//! 4. token_metadata_program
//! 5. system_program

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::slice_invoke_signed;
use pinocchio::instruction::{AccountMeta, Instruction, Signer};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;
use pinocchio::{ProgramResult, seeds};

use crate::error::MacroMemesError;
use crate::state::{WORLDVIEW_SEED, Worldview, find_program_address};

pub const TOKEN_METADATA_PROGRAM_ID: Pubkey =
    pinocchio_pubkey::pubkey!("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
/// Metaplex's `CreateMetadataAccountV3` instruction.
const CREATE_METADATA_ACCOUNT_V3: u8 = 33;

#[derive(BorshSerialize, BorshDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct CreateMetadataParams {
    /// Metaplex limits: name 32 bytes, symbol 10, uri 200. Metaplex enforces them.
    pub name: String,
    pub symbol: String,
    /// A JSON document with the token's description and image.
    pub uri: String,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let params = CreateMetadataParams::try_from_slice(data)
        .map_err(|_| ProgramError::from(MacroMemesError::InvalidInstructionData))?;
    let [
        admin,
        worldview_account,
        share_mint,
        metadata,
        metadata_program,
        system_program,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let worldview = Worldview::load(worldview_account)?;
    if !admin.is_signer() || admin.key() != &worldview.admin {
        return Err(MacroMemesError::Unauthorized.into());
    }
    if metadata_program.key() != &TOKEN_METADATA_PROGRAM_ID || system_program.key() != &pinocchio_system::ID {
        return Err(MacroMemesError::InvalidProgram.into());
    }
    let expected_metadata = find_program_address(
        &[b"metadata", &TOKEN_METADATA_PROGRAM_ID, share_mint.key()],
        &TOKEN_METADATA_PROGRAM_ID,
    )
    .0;
    if share_mint.key() != &worldview.share_mint || metadata.key() != &expected_metadata {
        return Err(MacroMemesError::InvalidAccount.into());
    }

    // CreateMetadataAccountV3: DataV2 { name, symbol, uri, seller_fee_basis_points, creators,
    // collection, uses }, then is_mutable and collection_details. Borsh writes None as one 0 byte.
    let data = borsh::to_vec(&(
        CREATE_METADATA_ACCOUNT_V3,
        params.name,
        params.symbol,
        params.uri,
        0u16, // seller_fee_basis_points
        0u8,  // creators: None
        0u8,  // collection: None
        0u8,  // uses: None
        true, // is_mutable: the admin can update it in Metaplex later
        0u8,  // collection_details: None
    ))
    .map_err(|_| ProgramError::from(MacroMemesError::InvalidInstructionData))?;

    let bump = [worldview.bump];
    let seeds = seeds!(WORLDVIEW_SEED, worldview.symbol(), &bump);
    slice_invoke_signed(
        &Instruction {
            program_id: &TOKEN_METADATA_PROGRAM_ID,
            accounts: &[
                AccountMeta::writable(metadata.key()),
                AccountMeta::readonly(share_mint.key()),
                AccountMeta::readonly_signer(worldview_account.key()), // mint authority
                AccountMeta::writable_signer(admin.key()),             // payer
                AccountMeta::readonly_signer(admin.key()),             // update authority
                AccountMeta::readonly(system_program.key()),
            ],
            data: &data,
        },
        &[
            metadata,
            share_mint,
            worldview_account,
            admin,
            admin,
            system_program,
        ],
        &[Signer::from(&seeds)],
    )
}
