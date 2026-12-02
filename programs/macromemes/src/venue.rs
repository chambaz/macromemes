//! Accounts that mint and redeem share, in one fixed order, with their checks.
//!
//! Layout (after each instruction's own leading accounts):
//! 0. token_program
//! 1. ember_program
//! 2. ember_state
//! 3. ember_vault          writable
//! 4. usdc_mint
//! 5. collateral_mint      writable
//! 6. phoenix_program
//! 7. phoenix_log_authority
//! 8. phoenix_global_config writable
//! 9. perp_asset_map       writable
//! 10. global_vault        writable
//! 11. hawkeye_program
//! 12. cross_trader        writable
//! 13. isolated_trader     writable, only if a leg uses the isolated subaccount
//!
//! Then each leg's orderbook and spline (writable), then the global_trader_index and
//! active_trader_buffer accounts.

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::cpi::{Ember, Phoenix};
use crate::error::MacroMemesError;
use crate::phoenix::{Hawkeye, Market, Traders, read_market};
use crate::state::{ISOLATED_SUBACCOUNT, LEG_COUNT, Worldview};

pub const EMBER_PROGRAM_ID: pinocchio::pubkey::Pubkey =
    phoenix_rise::ix::constants::EMBER_PROGRAM_ID.to_bytes();

pub struct LegAccounts<'a> {
    pub orderbook: &'a AccountInfo,
    pub spline: &'a AccountInfo,
    pub market: Market,
}

pub struct Venue<'a> {
    pub token_program: &'a AccountInfo,
    pub ember: Ember<'a>,
    pub phoenix: Phoenix<'a>,
    pub hawkeye: Hawkeye<'a>,
    pub traders: Traders<'a>,
    pub legs: [LegAccounts<'a>; LEG_COUNT],
}

impl<'a> Venue<'a> {
    pub fn parse(
        accounts: &'a [AccountInfo],
        worldview_key: &pinocchio::pubkey::Pubkey,
        worldview: &Worldview,
        global_trader_index_count: u8,
        active_trader_buffer_count: u8,
    ) -> Result<Self, ProgramError> {
        let [
            token_program,
            ember_program,
            ember_state,
            ember_vault,
            usdc_mint,
            collateral_mint,
            phoenix_program,
            log_authority,
            global_config,
            perp_asset_map,
            global_vault,
            hawkeye_program,
            cross,
            rest @ ..,
        ] = accounts
        else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };
        let has_isolated = worldview
            .legs
            .iter()
            .any(|leg| leg.subaccount == ISOLATED_SUBACCOUNT);
        let (isolated, rest) = match (has_isolated, rest) {
            (true, [isolated, rest @ ..]) => (Some(isolated), rest),
            (false, rest) => (None, rest),
            _ => return Err(ProgramError::NotEnoughAccountKeys),
        };
        let gti = global_trader_index_count as usize;
        let atb = active_trader_buffer_count as usize;
        let [orderbook_0, spline_0, orderbook_1, spline_1, rest @ ..] = rest else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };
        if rest.len() != gti + atb {
            return Err(ProgramError::NotEnoughAccountKeys);
        }
        let (global_trader_index, active_trader_buffer) = rest.split_at(gti);

        if token_program.key() != &pinocchio_token::ID || ember_program.key() != &EMBER_PROGRAM_ID {
            return Err(MacroMemesError::InvalidProgram.into());
        }
        let hawkeye = Hawkeye {
            program: hawkeye_program,
            phoenix_program,
            global_config,
            perp_asset_map,
            global_trader_index,
            active_trader_buffer,
        };
        // Checks the Phoenix program, Hawkeye program and global config.
        hawkeye.validate()?;
        let traders = Traders { cross, isolated };
        traders.validate(worldview_key, &worldview.legs)?;

        let legs = [
            LegAccounts {
                orderbook: orderbook_0,
                spline: spline_0,
                market: read_market(orderbook_0, &worldview.legs[0])?,
            },
            LegAccounts {
                orderbook: orderbook_1,
                spline: spline_1,
                market: read_market(orderbook_1, &worldview.legs[1])?,
            },
        ];
        for (leg, accounts) in worldview.legs.iter().zip(&legs) {
            if accounts.spline.key() != &leg.spline {
                return Err(MacroMemesError::InvalidAccount.into());
            }
        }

        Ok(Self {
            token_program,
            ember: Ember {
                program: ember_program,
                state: ember_state,
                vault: ember_vault,
                usdc_mint,
                collateral_mint,
                token_program,
            },
            phoenix: Phoenix {
                program: phoenix_program,
                log_authority,
                global_config,
                perp_asset_map,
                global_vault,
                global_trader_index,
                active_trader_buffer,
            },
            hawkeye,
            traders,
            legs,
        })
    }
}
