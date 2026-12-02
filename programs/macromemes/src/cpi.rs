//! Phoenix and Ember CPIs signed by the worldview PDA.
//!
//! Each call is its own function so its scratch buffers get their own stack frame.

use phoenix_rise::ix;
use phoenix_rise::ix::discriminants::PhoenixInstruction;
use phoenix_rise::ix::types::{OrderFlags, SelfTradeBehavior, Side};
use pinocchio::ProgramResult;
use pinocchio::account_info::AccountInfo;
use pinocchio::cpi::slice_invoke_signed;
use pinocchio::instruction::{AccountMeta, Instruction, Signer};

use crate::MAX_CPI_ACCOUNTS;

/// Phoenix accounts shared by deposits, transfers and orders.
pub struct Phoenix<'a> {
    pub program: &'a AccountInfo,
    pub log_authority: &'a AccountInfo,
    pub global_config: &'a AccountInfo,
    pub perp_asset_map: &'a AccountInfo,
    pub global_vault: &'a AccountInfo,
    pub global_trader_index: &'a [AccountInfo],
    pub active_trader_buffer: &'a [AccountInfo],
}

/// Ember accounts for wrapping USDC into Phoenix collateral and back.
pub struct Ember<'a> {
    pub program: &'a AccountInfo,
    pub state: &'a AccountInfo,
    pub vault: &'a AccountInfo,
    pub usdc_mint: &'a AccountInfo,
    pub collateral_mint: &'a AccountInfo,
    pub token_program: &'a AccountInfo,
}

/// The worldview PDA, which signs every Phoenix and Ember call.
pub struct Authority<'a, 'b> {
    pub worldview: &'a AccountInfo,
    pub signer: &'b [Signer<'b, 'b>],
}

/// The worldview's token accounts.
pub struct Vaults<'a> {
    pub usdc: &'a AccountInfo,
    pub collateral: &'a AccountInfo,
}

#[inline(never)]
pub fn ember_deposit(ember: &Ember, authority: &Authority, vaults: &Vaults, amount: u64) -> ProgramResult {
    let mut scratch = ix::cpi::CpiScratch::<
        { ix::cpi::ember::EmberDeposit::ACCOUNT_COUNT },
        { ix::cpi::ember::EmberDeposit::DATA_LEN },
    >::new(ember.program);
    ix::cpi::ember::EmberDeposit {
        ember_program: ember.program,
        trader: authority.worldview,
        ember_state: ember.state,
        usdc_mint: ember.usdc_mint,
        canonical_mint: ember.collateral_mint,
        trader_usdc_account: vaults.usdc,
        trader_phoenix_account: vaults.collateral,
        ember_vault: ember.vault,
        token_program: ember.token_program,
    }
    .invoke_signed(
        ix::cpi::ember::EmberDepositArgs { amount },
        authority.signer,
        &mut scratch,
    )
}

#[inline(never)]
pub fn ember_withdraw(ember: &Ember, authority: &Authority, vaults: &Vaults, amount: u64) -> ProgramResult {
    let mut scratch = ix::cpi::CpiScratch::<
        { ix::cpi::ember::EmberWithdraw::ACCOUNT_COUNT },
        { ix::cpi::ember::EmberWithdraw::MAX_DATA_LEN },
    >::new(ember.program);
    ix::cpi::ember::EmberWithdraw {
        ember_program: ember.program,
        trader: authority.worldview,
        ember_state: ember.state,
        usdc_mint: ember.usdc_mint,
        canonical_mint: ember.collateral_mint,
        trader_usdc_account: vaults.usdc,
        trader_phoenix_account: vaults.collateral,
        ember_vault: ember.vault,
        token_program: ember.token_program,
    }
    .invoke_signed(
        ix::cpi::ember::EmberWithdrawArgs { amount: Some(amount) },
        authority.signer,
        &mut scratch,
    )
}

#[inline(never)]
pub fn phoenix_deposit(
    phoenix: &Phoenix,
    authority: &Authority,
    vaults: &Vaults,
    token_program: &AccountInfo,
    trader: &AccountInfo,
    amount: u64,
) -> ProgramResult {
    let mut scratch = ix::cpi::CpiScratch::<
        { MAX_CPI_ACCOUNTS },
        { ix::cpi::phoenix::PhoenixDeposit::DATA_LEN },
    >::new(phoenix.program);
    ix::cpi::phoenix::PhoenixDeposit {
        phoenix_program: phoenix.program,
        log_authority: phoenix.log_authority,
        global_config: phoenix.global_config,
        trader: authority.worldview,
        trader_token_account: vaults.collateral,
        trader_account: trader,
        global_vault: phoenix.global_vault,
        token_program,
        global_trader_index: phoenix.global_trader_index,
        active_trader_buffer: phoenix.active_trader_buffer,
        permission_account: None,
    }
    .invoke_signed(
        ix::cpi::phoenix::PhoenixDepositArgs { amount },
        authority.signer,
        &mut scratch,
    )
}

#[inline(never)]
pub fn phoenix_withdraw(
    phoenix: &Phoenix,
    authority: &Authority,
    vaults: &Vaults,
    token_program: &AccountInfo,
    trader: &AccountInfo,
    withdraw_queue: &AccountInfo,
    amount: u64,
) -> ProgramResult {
    let mut scratch = ix::cpi::CpiScratch::<
        { MAX_CPI_ACCOUNTS },
        { ix::cpi::phoenix::PhoenixWithdraw::DATA_LEN },
    >::new(phoenix.program);
    ix::cpi::phoenix::PhoenixWithdraw {
        phoenix_program: phoenix.program,
        log_authority: phoenix.log_authority,
        global_config: phoenix.global_config,
        trader: authority.worldview,
        trader_account: trader,
        perp_asset_map: phoenix.perp_asset_map,
        global_vault: phoenix.global_vault,
        trader_token_account: vaults.collateral,
        token_program,
        global_trader_index: phoenix.global_trader_index,
        active_trader_buffer: phoenix.active_trader_buffer,
        withdraw_queue,
    }
    .invoke_signed(
        ix::cpi::phoenix::PhoenixWithdrawArgs { amount },
        authority.signer,
        &mut scratch,
    )
}

/// Moves collateral from the cross account to the isolated account.
#[inline(never)]
pub fn transfer_to_isolated(
    phoenix: &Phoenix,
    authority: &Authority,
    cross: &AccountInfo,
    isolated: &AccountInfo,
    amount: u64,
) -> ProgramResult {
    let mut scratch = ix::cpi::CpiScratch::<
        { MAX_CPI_ACCOUNTS },
        { ix::cpi::phoenix::TransferCollateral::DATA_LEN },
    >::new(phoenix.program);
    ix::cpi::phoenix::TransferCollateral {
        phoenix_program: phoenix.program,
        log_authority: phoenix.log_authority,
        global_config: phoenix.global_config,
        trader: authority.worldview,
        src_trader_account: cross,
        dst_trader_account: isolated,
        perp_asset_map: phoenix.perp_asset_map,
        global_trader_index: phoenix.global_trader_index,
        active_trader_buffer: phoenix.active_trader_buffer,
        permission_account: None,
    }
    .invoke_signed(
        ix::cpi::phoenix::TransferCollateralArgs { amount },
        authority.signer,
        &mut scratch,
    )
}

/// Returns the isolated account's collateral above `target_leverage_bps` to the cross account.
/// Phoenix has no typed CPI helper for this; it takes `TransferCollateral`'s accounts.
#[inline(never)]
pub fn withdraw_to_target_leverage(
    phoenix: &Phoenix,
    authority: &Authority,
    cross: &AccountInfo,
    isolated: &AccountInfo,
    target_leverage_bps: u64,
) -> ProgramResult {
    const FIXED: usize = 7;
    let mut infos: [&AccountInfo; MAX_CPI_ACCOUNTS] = [phoenix.program; MAX_CPI_ACCOUNTS];
    let fixed = [
        phoenix.program,
        phoenix.log_authority,
        phoenix.global_config,
        authority.worldview,
        isolated,
        cross,
        phoenix.perp_asset_map,
    ];
    let count = FIXED + phoenix.global_trader_index.len() + phoenix.active_trader_buffer.len();
    if count > MAX_CPI_ACCOUNTS {
        return Err(pinocchio::program_error::ProgramError::NotEnoughAccountKeys);
    }
    for (slot, account) in infos.iter_mut().zip(
        fixed
            .into_iter()
            .chain(phoenix.global_trader_index)
            .chain(phoenix.active_trader_buffer),
    ) {
        *slot = account;
    }
    let metas: [AccountMeta; MAX_CPI_ACCOUNTS] = core::array::from_fn(|i| match i {
        3 => AccountMeta::readonly_signer(infos[i].key()),
        4 | 5 => AccountMeta::writable(infos[i].key()),
        i if i >= FIXED && i < count => AccountMeta::writable(infos[i].key()),
        _ => AccountMeta::readonly(infos[i].key()),
    });
    let mut data = [0u8; 16];
    data[..8].copy_from_slice(&PhoenixInstruction::WithdrawToTargetLeverage.discriminant());
    data[8..].copy_from_slice(&target_leverage_bps.to_le_bytes());
    slice_invoke_signed(
        &Instruction {
            program_id: phoenix.program.key(),
            accounts: &metas[..count],
            data: &data,
        },
        &infos[..count],
        authority.signer,
    )
}

/// A fill-or-kill market order: fills `base_lots` in full at `limit_ticks` or better, or fails.
pub struct Order {
    pub side: Side,
    pub base_lots: u64,
    pub limit_ticks: u64,
    pub reduce_only: bool,
}

#[inline(never)]
pub fn market_order(
    phoenix: &Phoenix,
    authority: &Authority,
    trader: &AccountInfo,
    orderbook: &AccountInfo,
    spline: &AccountInfo,
    order: &Order,
) -> ProgramResult {
    let mut scratch = ix::cpi::CpiScratch::<
        { MAX_CPI_ACCOUNTS },
        { ix::cpi::phoenix::PlaceMarketOrder::MAX_DATA_LEN },
    >::new(phoenix.program);
    ix::cpi::phoenix::PlaceMarketOrder {
        phoenix_program: phoenix.program,
        log_authority: phoenix.log_authority,
        global_config: phoenix.global_config,
        trader: authority.worldview,
        trader_account: trader,
        perp_asset_map: phoenix.perp_asset_map,
        global_trader_index: phoenix.global_trader_index,
        active_trader_buffer: phoenix.active_trader_buffer,
        orderbook,
        spline_collection: spline,
    }
    .invoke_signed(
        ix::cpi::phoenix::PlaceMarketOrderArgs {
            side: order.side,
            price_in_ticks: Some(order.limit_ticks),
            num_base_lots: order.base_lots,
            num_quote_lots: None,
            min_base_lots_to_fill: order.base_lots,
            min_quote_lots_to_fill: 0,
            self_trade_behavior: SelfTradeBehavior::CancelProvide,
            match_limit: None,
            client_order_id: 0,
            last_valid_slot: None,
            order_flags: if order.reduce_only {
                OrderFlags::ReduceOnly
            } else {
                OrderFlags::None
            },
            cancel_existing: false,
        },
        authority.signer,
        &mut scratch,
    )
}
