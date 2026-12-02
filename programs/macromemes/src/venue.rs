//! Accounts that mint, redeem and rebalance share, in one fixed order, with their checks.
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
//!
//! Then one trader account (writable) per isolated leg, in leg order; then each leg's orderbook
//! and spline (writable), in leg order; then the global_trader_index and active_trader_buffer
//! accounts.

use pinocchio::account_info::AccountInfo;
use pinocchio::program_error::ProgramError;

use crate::cpi::{Ember, Phoenix};
use crate::error::MacroMemesError;
use crate::phoenix::{Hawkeye, Market, Traders, read_market};
use crate::state::{MAX_LEGS, Worldview};

pub const EMBER_PROGRAM_ID: pinocchio::pubkey::Pubkey =
    phoenix_rise::ix::constants::EMBER_PROGRAM_ID.to_bytes();

/// One leg's market accounts.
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
    /// Each leg's orderbook and spline, in leg order.
    leg_accounts: &'a [AccountInfo],
    markets: [Market; MAX_LEGS],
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
        let legs = worldview.legs();
        let (traders, rest) = Traders::parse(worldview_key, legs, cross, rest)?;
        let index_accounts = global_trader_index_count as usize + active_trader_buffer_count as usize;
        if rest.len() != 2 * legs.len() + index_accounts {
            return Err(ProgramError::NotEnoughAccountKeys);
        }
        let (leg_accounts, rest) = rest.split_at(2 * legs.len());
        let (global_trader_index, active_trader_buffer) = rest.split_at(global_trader_index_count as usize);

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

        let mut markets = [Market::default(); MAX_LEGS];
        for (i, leg) in legs.iter().enumerate() {
            let (orderbook, spline) = (&leg_accounts[2 * i], &leg_accounts[2 * i + 1]);
            markets[i] = read_market(orderbook, leg)?;
            if spline.key() != &leg.spline {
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
            leg_accounts,
            markets,
        })
    }

    /// Leg `i`'s market accounts.
    pub fn leg(&self, i: usize) -> LegAccounts<'a> {
        LegAccounts {
            orderbook: &self.leg_accounts[2 * i],
            spline: &self.leg_accounts[2 * i + 1],
            market: self.markets[i],
        }
    }

    pub fn leg_count(&self) -> usize {
        self.leg_accounts.len() / 2
    }

    /// True if every leg's market is open for trading.
    pub fn all_markets_active(&self) -> bool {
        self.markets[..self.leg_count()]
            .iter()
            .all(|market| market.status == crate::phoenix::MARKET_ACTIVE)
    }
}
