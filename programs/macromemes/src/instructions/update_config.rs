//! `update_config`: the admin pauses or unpauses minting, or changes the admin, keeper, caps or
//! slippage. The basket (legs, leverage) cannot change: holders bought into it. Redeem cannot be
//! paused.
//!
//! Accounts:
//! 0. admin      signer
//! 1. worldview  writable

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::error::MacroMemesError;
use crate::state::{MAX_MIN_MINT, MAX_SLIPPAGE_BPS, MIN_SLIPPAGE_BPS, Worldview};

/// Each field set to `Some` is updated.
#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct UpdateConfigParams {
    /// Stops new mints. Redeem stays open.
    pub paused: Option<bool>,
    pub admin: Option<Pubkey>,
    pub keeper: Option<Pubkey>,
    pub deposit_cap: Option<u64>,
    pub min_mint: Option<u64>,
    pub max_slippage_bps: Option<u16>,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let params = UpdateConfigParams::try_from_slice(data)
        .map_err(|_| ProgramError::from(MacroMemesError::InvalidInstructionData))?;
    let [admin, worldview_account] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let mut worldview = Worldview::load(worldview_account)?;
    if !admin.is_signer() || admin.key() != &worldview.admin {
        return Err(MacroMemesError::Unauthorized.into());
    }
    if let Some(slippage) = params.max_slippage_bps {
        if !(MIN_SLIPPAGE_BPS..=MAX_SLIPPAGE_BPS).contains(&slippage) {
            return Err(MacroMemesError::InvalidSlippage.into());
        }
        worldview.max_slippage_bps = slippage;
    }
    if let Some(paused) = params.paused {
        worldview.paused = paused;
    }
    if let Some(admin) = params.admin {
        worldview.admin = admin;
    }
    if let Some(keeper) = params.keeper {
        worldview.keeper = keeper;
    }
    if let Some(cap) = params.deposit_cap {
        worldview.deposit_cap = cap;
    }
    if let Some(min_mint) = params.min_mint {
        if min_mint > MAX_MIN_MINT {
            return Err(MacroMemesError::InvalidAmount.into());
        }
        worldview.min_mint = min_mint;
    }
    worldview.store(worldview_account)
}
