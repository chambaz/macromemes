//! Worldview account: config for one worldview token, stored at the worldview PDA.
//!
//! The same PDA is the Phoenix trader authority for the worldview's trader accounts,
//! so its seeds must not change: the mainnet HAWK PDA was onboarded with ["worldview", "HAWK"].

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::error::MacroMemesError;

pub const WORLDVIEW_SEED: &[u8] = b"worldview";
pub const MINT_SEED: &[u8] = b"mint";
pub const MAX_SYMBOL_LEN: usize = 16;
/// Most legs a worldview can hold.
pub const MAX_LEGS: usize = 6;
pub const BPS: i64 = 10_000;
/// Hard ceiling on leverage. The product uses 2x; 3x brings liquidation within a ~30% move.
pub const MAX_LEVERAGE_BPS: u16 = 30_000;
pub const MAX_SLIPPAGE_BPS: u16 = 500;
/// Floor on the slippage limit, so the admin cannot set a limit that makes fill-or-kill closes
/// fail in normal markets. (A thin book with a wider spread can still make them fail.)
pub const MIN_SLIPPAGE_BPS: u16 = 25;
/// Ceiling on the minimum mint, in USDC atoms ($1,000). Partial redeems below the minimum mint
/// are refused, so this bounds how much the admin can restrict them.
pub const MAX_MIN_MINT: u64 = 1_000_000_000;
/// Shares the first mint locks in the worldview's own share account, where nothing can move them
/// ($1 at launch). Supply never returns to zero, so nobody can make one share atom worth a fortune
/// and round later minters down, and value left after the last holder exits stays with shares.
pub const DEAD_SHARES: u64 = 1_000_000;
/// Phoenix subaccount index of the cross-margin account.
pub const CROSS_SUBACCOUNT: u8 = 0;
/// Highest Phoenix subaccount index an isolated leg may use. Each isolated leg has its own
/// subaccount (1..=4), because a Phoenix isolated account holds exactly one position. Four keeps a
/// redeem's collateral moves well inside the 1.4M compute limit.
pub const MAX_ISOLATED_SUBACCOUNT: u8 = 4;
pub const SHARE_DECIMALS: u8 = 6;

const DISCRIMINATOR: [u8; 8] = *b"WRLDVIEW";
const VERSION: u8 = 3;
/// Spare bytes at the end of the account, so a later field needs no realloc.
const RESERVED_LEN: usize = 64;

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Leg {
    /// Phoenix asset id, used for Hawkeye reads.
    pub asset_id: u32,
    pub orderbook: Pubkey,
    pub spline: Pubkey,
    /// Signed share of gross exposure. The legs' absolute weights sum to 10,000.
    pub weight_bps: i16,
    /// `CROSS_SUBACCOUNT`, or this leg's own isolated subaccount (1..=MAX_ISOLATED_SUBACCOUNT).
    pub subaccount: u8,
}

impl Leg {
    /// An unused slot in the fixed-size leg array.
    pub const EMPTY: Self = Self {
        asset_id: 0,
        orderbook: [0; 32],
        spline: [0; 32],
        weight_bps: 0,
        subaccount: CROSS_SUBACCOUNT,
    };

    pub fn is_isolated(&self) -> bool {
        self.subaccount != CROSS_SUBACCOUNT
    }
}

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Worldview {
    discriminator: [u8; 8],
    pub version: u8,
    pub bump: u8,
    pub mint_bump: u8,
    /// Stops new mints. Redeem is never paused.
    pub paused: bool,
    pub symbol_len: u8,
    pub symbol: [u8; MAX_SYMBOL_LEN],
    pub admin: Pubkey,
    pub keeper: Pubkey,
    pub share_mint: Pubkey,
    /// Worldview-owned USDC account (associated token account).
    pub vault_usdc: Pubkey,
    /// Worldview-owned Phoenix collateral token account (associated token account).
    pub vault_collateral: Pubkey,
    pub leverage_bps: u16,
    pub max_slippage_bps: u16,
    /// Maximum worldview equity after a mint, in USDC atoms.
    pub deposit_cap: u64,
    /// Smallest mint, in USDC atoms.
    pub min_mint: u64,
    /// Unix time of the last rebalance, or 0 if never. Apps show it as the keeper's last run.
    pub last_rebalanced_at: i64,
    pub leg_count: u8,
    /// The first `leg_count` slots are the legs; the rest are `Leg::EMPTY`.
    legs: [Leg; MAX_LEGS],
    reserved: [u8; RESERVED_LEN],
}

impl Worldview {
    /// Serialized size; checked against borsh in tests.
    pub const LEN: usize = 8
        + 1
        + 1
        + 1
        + 1
        + 1
        + MAX_SYMBOL_LEN
        + 32 * 5
        + 2
        + 2
        + 8
        + 8
        + 8
        + 1
        + MAX_LEGS * (4 + 32 + 32 + 2 + 1)
        + RESERVED_LEN;

    #[allow(clippy::too_many_arguments)]
    pub fn new(
        symbol: &[u8],
        bump: u8,
        mint_bump: u8,
        admin: Pubkey,
        keeper: Pubkey,
        share_mint: Pubkey,
        vault_usdc: Pubkey,
        vault_collateral: Pubkey,
        leverage_bps: u16,
        max_slippage_bps: u16,
        deposit_cap: u64,
        min_mint: u64,
        legs: &[Leg],
    ) -> Self {
        let mut padded = [0u8; MAX_SYMBOL_LEN];
        padded[..symbol.len()].copy_from_slice(symbol);
        let mut slots = [Leg::EMPTY; MAX_LEGS];
        slots[..legs.len()].copy_from_slice(legs);
        Self {
            discriminator: DISCRIMINATOR,
            version: VERSION,
            bump,
            mint_bump,
            paused: false,
            symbol_len: symbol.len() as u8,
            symbol: padded,
            admin,
            keeper,
            share_mint,
            vault_usdc,
            vault_collateral,
            leverage_bps,
            max_slippage_bps,
            deposit_cap,
            min_mint,
            last_rebalanced_at: 0,
            leg_count: legs.len() as u8,
            legs: slots,
            reserved: [0; RESERVED_LEN],
        }
    }

    /// The worldview's legs.
    pub fn legs(&self) -> &[Leg] {
        &self.legs[..self.leg_count as usize]
    }

    pub fn symbol(&self) -> &[u8] {
        &self.symbol[..self.symbol_len as usize]
    }

    /// Reads and checks a worldview account owned by this program.
    pub fn load(account: &AccountInfo) -> Result<Self, ProgramError> {
        if !account.is_owned_by(&crate::ID) {
            return Err(MacroMemesError::InvalidWorldview.into());
        }
        let data = account.try_borrow_data()?;
        let worldview = Self::deserialize(&mut &data[..])
            .map_err(|_| ProgramError::from(MacroMemesError::InvalidWorldview))?;
        if worldview.discriminator != DISCRIMINATOR
            || worldview.version != VERSION
            || worldview.leg_count as usize > MAX_LEGS
        {
            return Err(MacroMemesError::InvalidWorldview.into());
        }
        Ok(worldview)
    }

    pub fn store(&self, account: &AccountInfo) -> Result<(), ProgramError> {
        let mut data = account.try_borrow_mut_data()?;
        let mut slice: &mut [u8] = &mut data[..];
        self.serialize(&mut slice)
            .map_err(|_| ProgramError::AccountDataTooSmall)
    }
}

/// `find_program_address` that also works off-chain (tests and clients use these helpers).
pub fn find_program_address(seeds: &[&[u8]], program_id: &Pubkey) -> (Pubkey, u8) {
    #[cfg(target_os = "solana")]
    {
        pinocchio::pubkey::find_program_address(seeds, program_id)
    }
    #[cfg(not(target_os = "solana"))]
    {
        let (key, bump) = solana_pubkey::Pubkey::find_program_address(
            seeds,
            &solana_pubkey::Pubkey::new_from_array(*program_id),
        );
        (key.to_bytes(), bump)
    }
}

/// Worldview PDA for a symbol.
pub fn worldview_address(symbol: &[u8]) -> (Pubkey, u8) {
    find_program_address(&[WORLDVIEW_SEED, symbol], &crate::ID)
}

/// Share mint PDA for a worldview.
pub fn mint_address(worldview: &Pubkey) -> (Pubkey, u8) {
    find_program_address(&[MINT_SEED, worldview], &crate::ID)
}

/// Associated token account address (SPL Token program).
pub fn associated_token_address(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    let token_program = pinocchio_token::ID;
    find_program_address(&[owner, &token_program, mint], &ASSOCIATED_TOKEN_PROGRAM_ID).0
}

pub const ASSOCIATED_TOKEN_PROGRAM_ID: Pubkey =
    phoenix_rise::ix::constants::ASSOCIATED_TOKEN_PROGRAM_ID.to_bytes();

/// Phoenix trader account PDA for an authority and subaccount (PDA index 0).
pub fn phoenix_trader_address(authority: &Pubkey, subaccount: u8) -> Pubkey {
    let phoenix = phoenix_rise::ix::PHOENIX_PROGRAM_ID.to_bytes();
    find_program_address(&[b"trader", authority, &[0, subaccount]], &phoenix).0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn len_matches_serialized_size() {
        let leg = Leg {
            asset_id: 1,
            orderbook: [1; 32],
            spline: [2; 32],
            weight_bps: -8_000,
            subaccount: 1,
        };
        let worldview = Worldview::new(
            b"HAWK", 255, 254, [3; 32], [4; 32], [5; 32], [6; 32], [7; 32], 20_000, 100, 1, 2, &[leg; 2],
        );
        assert_eq!(borsh::to_vec(&worldview).unwrap().len(), Worldview::LEN);
        assert_eq!(worldview.legs(), &[leg; 2]);
    }
}
