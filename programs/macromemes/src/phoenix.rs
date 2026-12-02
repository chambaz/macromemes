//! Reads from Phoenix: market headers (order book accounts) and Hawkeye margin views.
//!
//! All amounts are Phoenix quote lots unless named otherwise.

use bytemuck::Pod;
use phoenix_rise::accounts::orderbook::Orderbook;
use phoenix_rise::ix::constants::{PROD_PHOENIX_GLOBAL_CONFIGURATION, PROD_PHOENIX_PROGRAM_ID};
use phoenix_rise::ix::discriminants::HawkeyeInstruction;
use phoenix_rise::ix::hawkeye::{ViewAssetReturn, ViewBboReturn, ViewMarginReturn, decode_hawkeye_return};
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::{get_return_data, slice_invoke};
use pinocchio::instruction::{AccountMeta, Instruction};
use pinocchio::program_error::ProgramError;
use pinocchio::pubkey::Pubkey;

use crate::error::MacroMemesError;
use crate::state::{CROSS_SUBACCOUNT, Leg, MAX_LEGS, phoenix_trader_address};

pub const PHOENIX_PROGRAM_ID: Pubkey = PROD_PHOENIX_PROGRAM_ID.to_bytes();
pub const GLOBAL_CONFIG: Pubkey = PROD_PHOENIX_GLOBAL_CONFIGURATION.to_bytes();
pub const HAWKEYE_PROGRAM_ID: Pubkey = phoenix_rise::ix::HAWKEYE_PROGRAM_ID.to_bytes();

/// Phoenix `MarketStatus::Active`.
pub const MARKET_ACTIVE: u8 = 1;
/// Most accounts one Hawkeye call takes: base (4) + index/buffer accounts + 2 extra.
const MAX_HAWKEYE_ACCOUNTS: usize = 16;

/// Static facts about a market, read from its order book account.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Market {
    pub asset_id: u32,
    pub status: u8,
    /// Quote lots per base lot for one tick of price.
    pub tick_size: u64,
}

/// Reads a Phoenix order book header and checks it belongs to `leg`.
pub fn read_market(orderbook: &AccountInfo, leg: &Leg) -> Result<Market, ProgramError> {
    if orderbook.key() != &leg.orderbook || !orderbook.is_owned_by(&PHOENIX_PROGRAM_ID) {
        return Err(MacroMemesError::InvalidAccount.into());
    }
    let data = orderbook.try_borrow_data()?;
    let book = Orderbook::try_from_account_bytes(&data)
        .map_err(|_| ProgramError::from(MacroMemesError::InvalidAccount))?;
    let header = book.header();
    let market = Market {
        asset_id: header.asset_id(),
        status: header.market_status(),
        tick_size: header.tick_size_in_quote_lots_per_base_lot().as_inner(),
    };
    if market.asset_id != leg.asset_id {
        return Err(MacroMemesError::InvalidLegs.into());
    }
    Ok(market)
}

/// Accounts every Hawkeye view needs.
pub struct Hawkeye<'a> {
    pub program: &'a AccountInfo,
    pub phoenix_program: &'a AccountInfo,
    pub global_config: &'a AccountInfo,
    pub perp_asset_map: &'a AccountInfo,
    pub global_trader_index: &'a [AccountInfo],
    pub active_trader_buffer: &'a [AccountInfo],
}

/// A trader account's margin state.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Margin {
    pub equity: i64,
    /// Collateral Phoenix lets the account withdraw or transfer now. Phoenix counts little or no
    /// unrealized profit here (0% on GOLD, WTIOIL and EURUSD; 1% on TLT).
    pub withdrawable: u64,
}

/// One leg's position, as Hawkeye reports it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Position {
    pub base_lots: i64,
    pub mark_ticks: u64,
    /// Signed position value at the mark.
    pub value: i64,
}

/// Best bid/offer, mark and index for one market.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Prices {
    pub best_bid_ticks: Option<u64>,
    pub best_ask_ticks: Option<u64>,
    pub mark_ticks: u64,
    pub index_ticks: u64,
}

impl<'a> Hawkeye<'a> {
    pub fn validate(&self) -> Result<(), ProgramError> {
        if self.program.key() != &HAWKEYE_PROGRAM_ID || self.phoenix_program.key() != &PHOENIX_PROGRAM_ID {
            return Err(MacroMemesError::InvalidProgram.into());
        }
        if self.global_config.key() != &GLOBAL_CONFIG {
            return Err(MacroMemesError::InvalidAccount.into());
        }
        Ok(())
    }

    /// One trader account's equity and what Phoenix would let it withdraw or transfer now.
    pub fn margin(&self, trader: &AccountInfo) -> Result<Margin, ProgramError> {
        let view: ViewMarginReturn =
            self.call(HawkeyeInstruction::ViewMargin, &[], &[trader], "view_margin")?;
        // Equity = collateral + unrealized PnL + unsettled funding. Never the "effective" or
        // "discounted" fields, which apply risk haircuts.
        let equity = view
            .collateral_quote_lots
            .checked_add(view.unrealized_pnl_quote_lots)
            .and_then(|v| v.checked_add(view.unsettled_funding_quote_lots))
            .ok_or(MacroMemesError::MathOverflow)?;
        Ok(Margin {
            equity,
            withdrawable: view.withdrawable_collateral_quote_lots,
        })
    }

    pub fn equity(&self, trader: &AccountInfo) -> Result<i64, ProgramError> {
        Ok(self.margin(trader)?.equity)
    }

    pub fn position(&self, trader: &AccountInfo, asset_id: u32) -> Result<Position, ProgramError> {
        let mut params = [0u8; 8];
        params[..4].copy_from_slice(&asset_id.to_le_bytes());
        let view: ViewAssetReturn = self.call(
            HawkeyeInstruction::ViewMarginForAsset,
            &params,
            &[trader],
            "view_margin_for_asset",
        )?;
        Ok(Position {
            base_lots: view.base_lots,
            mark_ticks: view.mark_price_ticks,
            value: view.position_value_quote_lots,
        })
    }

    pub fn prices(&self, orderbook: &AccountInfo, spline: &AccountInfo) -> Result<Prices, ProgramError> {
        let view: ViewBboReturn =
            self.call(HawkeyeInstruction::ViewBbo, &[], &[orderbook, spline], "view_bbo")?;
        Ok(Prices {
            best_bid_ticks: view.best_bid_ticks(),
            best_ask_ticks: view.best_ask_ticks(),
            mark_ticks: view.mark_price_ticks,
            index_ticks: view.index_price_ticks,
        })
    }

    fn call<T: Pod + Copy>(
        &self,
        instruction: HawkeyeInstruction,
        params: &[u8],
        extra: &[&'a AccountInfo],
        kind: &'static str,
    ) -> Result<T, ProgramError> {
        let mut infos: [&AccountInfo; MAX_HAWKEYE_ACCOUNTS] = [self.program; MAX_HAWKEYE_ACCOUNTS];
        let mut count = 0;
        let mut push = |account: &'a AccountInfo| -> Result<(), ProgramError> {
            *infos.get_mut(count).ok_or(ProgramError::NotEnoughAccountKeys)? = account;
            count += 1;
            Ok(())
        };
        push(self.phoenix_program)?;
        push(self.global_config)?;
        for account in self.global_trader_index.iter().chain(self.active_trader_buffer) {
            push(account)?;
        }
        push(self.perp_asset_map)?;
        for account in extra {
            push(account)?;
        }
        let infos = &infos[..count];
        let metas: [AccountMeta; MAX_HAWKEYE_ACCOUNTS] =
            core::array::from_fn(|i| AccountMeta::readonly(infos.get(i).unwrap_or(&self.program).key()));

        let mut data = [0u8; 16];
        let discriminant = instruction.discriminant();
        data[..8].copy_from_slice(&discriminant);
        data[8..8 + params.len()].copy_from_slice(params);
        slice_invoke(
            &Instruction {
                program_id: self.program.key(),
                accounts: &metas[..count],
                data: &data[..8 + params.len()],
            },
            infos,
        )?;

        let return_data = get_return_data().ok_or(MacroMemesError::InvalidHawkeyeReturn)?;
        if return_data.program_id() != &HAWKEYE_PROGRAM_ID {
            return Err(MacroMemesError::InvalidHawkeyeReturn.into());
        }
        decode_hawkeye_return::<T>(return_data.as_slice(), kind)
            .map_err(|_| MacroMemesError::InvalidHawkeyeReturn.into())
    }
}

/// The worldview's Phoenix trader accounts: the cross account, and one isolated account per
/// isolated leg. Each is checked against its derived address.
pub struct Traders<'a> {
    pub cross: &'a AccountInfo,
    /// The account holding each leg: `cross` for a cross leg, its own account for an isolated leg.
    by_leg: [&'a AccountInfo; MAX_LEGS],
    /// Which legs are isolated.
    isolated: [bool; MAX_LEGS],
    count: usize,
}

impl<'a> Traders<'a> {
    /// Takes the cross account and, from the front of `accounts`, one account per isolated leg in
    /// leg order. Returns the traders and the accounts after them.
    pub fn parse(
        worldview: &Pubkey,
        legs: &[Leg],
        cross: &'a AccountInfo,
        mut accounts: &'a [AccountInfo],
    ) -> Result<(Self, &'a [AccountInfo]), ProgramError> {
        if cross.key() != &phoenix_trader_address(worldview, CROSS_SUBACCOUNT) {
            return Err(MacroMemesError::InvalidAccount.into());
        }
        let mut traders = Self {
            cross,
            by_leg: [cross; MAX_LEGS],
            isolated: [false; MAX_LEGS],
            count: legs.len(),
        };
        for (i, leg) in legs.iter().enumerate() {
            if !leg.is_isolated() {
                continue;
            }
            let [trader, rest @ ..] = accounts else {
                return Err(ProgramError::NotEnoughAccountKeys);
            };
            if trader.key() != &phoenix_trader_address(worldview, leg.subaccount) {
                return Err(MacroMemesError::InvalidAccount.into());
            }
            traders.by_leg[i] = trader;
            traders.isolated[i] = true;
            accounts = rest;
        }
        Ok((traders, accounts))
    }

    /// The account that holds leg `i`.
    pub fn for_leg(&self, i: usize) -> &'a AccountInfo {
        self.by_leg[i]
    }

    /// The isolated accounts, with the index of the leg each holds.
    pub fn isolated(&self) -> impl Iterator<Item = (usize, &'a AccountInfo)> + '_ {
        (0..self.count)
            .filter(|&i| self.isolated[i])
            .map(|i| (i, self.by_leg[i]))
    }

    /// Every trader account's margin at this moment. Each read is a Hawkeye call, so code that
    /// needs margins again before any state changes reuses this snapshot.
    pub fn margins(&self, hawkeye: &Hawkeye<'a>) -> Result<Margins, ProgramError> {
        let cross = hawkeye.margin(self.cross)?;
        let mut snapshot = Margins {
            cross,
            isolated: [Margin::default(); MAX_LEGS],
            equity: cross.equity,
        };
        for (i, account) in self.isolated() {
            let margin = hawkeye.margin(account)?;
            snapshot.isolated[i] = margin;
            snapshot.equity = snapshot
                .equity
                .checked_add(margin.equity)
                .ok_or(MacroMemesError::MathOverflow)?;
        }
        Ok(snapshot)
    }

    /// Worldview equity across all its trader accounts.
    pub fn equity(&self, hawkeye: &Hawkeye<'a>) -> Result<i64, ProgramError> {
        Ok(self.margins(hawkeye)?.equity)
    }
}

/// A snapshot of every trader account's margin, from `Traders::margins`.
#[derive(Clone, Copy, Debug)]
pub struct Margins {
    pub cross: Margin,
    /// By leg index; only isolated legs' entries are set.
    isolated: [Margin; MAX_LEGS],
    /// Worldview equity: the sum over all its trader accounts.
    pub equity: i64,
}

impl Margins {
    /// The margin of the isolated account that holds leg `i`.
    pub fn isolated(&self, i: usize) -> Margin {
        self.isolated[i]
    }
}
