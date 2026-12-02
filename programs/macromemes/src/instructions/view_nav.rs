//! `view_nav`: read-only. Returns the worldview's equity, share supply and leg positions as
//! return data. Clients simulate it to show live NAV; it changes no state.
//!
//! Accounts:
//! 0. worldview
//! 1. share_mint
//! 2. hawkeye_program
//! 3. phoenix_program
//! 4. phoenix_global_config
//! 5. perp_asset_map
//! 6. cross_trader
//! 7. isolated_trader   only if a leg uses the isolated subaccount
//!
//! Then the global_trader_index and active_trader_buffer accounts (counts in data).

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::program::set_return_data;
use pinocchio::program_error::ProgramError;
use pinocchio_token::state::Mint;

use crate::error::MacroMemesError;
use crate::phoenix::{Hawkeye, Traders};
use crate::state::{ISOLATED_SUBACCOUNT, LEG_COUNT, Worldview};

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct ViewNavParams {
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LegView {
    pub base_lots: i64,
    pub mark_ticks: u64,
    pub value: i64,
}

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct NavView {
    /// Phoenix quote lots.
    pub equity: i64,
    pub supply: u64,
    pub legs: [LegView; LEG_COUNT],
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let params = ViewNavParams::try_from_slice(data)
        .map_err(|_| ProgramError::from(MacroMemesError::InvalidInstructionData))?;
    let [
        worldview_account,
        share_mint,
        hawkeye,
        phoenix,
        global_config,
        perp_asset_map,
        cross,
        rest @ ..,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    let worldview = Worldview::load(worldview_account)?;
    if share_mint.key() != &worldview.share_mint {
        return Err(MacroMemesError::InvalidAccount.into());
    }
    let has_isolated = worldview
        .legs
        .iter()
        .any(|leg| leg.subaccount == ISOLATED_SUBACCOUNT);
    let (isolated, rest) = match (has_isolated, rest) {
        (true, [isolated, rest @ ..]) => (Some(isolated), rest),
        (false, rest) => (None, rest),
        _ => return Err(ProgramError::NotEnoughAccountKeys),
    };
    let gti = params.global_trader_index_count as usize;
    if rest.len() != gti + params.active_trader_buffer_count as usize {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let hawkeye = Hawkeye {
        program: hawkeye,
        phoenix_program: phoenix,
        global_config,
        perp_asset_map,
        global_trader_index: &rest[..gti],
        active_trader_buffer: &rest[gti..],
    };
    hawkeye.validate()?;
    let traders = Traders { cross, isolated };
    traders.validate(worldview_account.key(), &worldview.legs)?;

    let mut view = NavView {
        equity: traders.equity(&hawkeye)?,
        supply: Mint::from_account_info(share_mint)?.supply(),
        legs: [LegView::default(); LEG_COUNT],
    };
    for (leg, out) in worldview.legs.iter().zip(view.legs.iter_mut()) {
        let position = hawkeye.position(traders.for_leg(leg), leg.asset_id)?;
        *out = LegView {
            base_lots: position.base_lots,
            mark_ticks: position.mark_ticks,
            value: position.value,
        };
    }
    let bytes = borsh::to_vec(&view).map_err(|_| ProgramError::from(MacroMemesError::MathOverflow))?;
    set_return_data(&bytes);
    Ok(())
}
