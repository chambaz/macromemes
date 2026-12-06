//! `mint`: deposit USDC, open the depositor's share of every leg on Phoenix, mint shares.
//!
//! Pricing: shares = supply × (equity_after − equity_before_post) / equity_before_post, where
//! equity_before_post is the pre-mint equity revalued at the post-trade marks. The minter pays
//! their own slippage and fees, and their trades never revalue other holders. The first mint
//! prices a share at one USDC atom and locks `DEAD_SHARES` of it in the worldview's own account.
//!
//! Returns the shares minted (u64, little-endian) as return data.
//!
//! Orders are fill-or-kill and fail rather than fill more than `max_slippage_bps` from Phoenix's
//! mark price, which is oracle-weighted and clamped against the book.
//!
//! Accounts:
//! 0. user             signer, writable
//! 1. worldview
//! 2. share_mint       writable
//! 3. user_usdc        writable
//! 4. user_shares      writable: the user's token account for the share mint
//! 5. vault_usdc       writable
//! 6. vault_collateral writable
//! 7. dead_shares      writable: the worldview's share account; used by the first mint only
//!
//! Then the shared venue accounts (see `venue.rs`).

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::account_info::AccountInfo;
use pinocchio::instruction::Signer;
use pinocchio::program::set_return_data;
use pinocchio::program_error::ProgramError;
use pinocchio::{ProgramResult, seeds};
use pinocchio_token::instructions::{MintTo, Transfer};
use pinocchio_token::state::Mint;

use crate::collateral::fund_isolated;
use crate::cpi::{Authority, Order, Vaults, ember_deposit, market_order, phoenix_deposit};
use crate::error::MacroMemesError;
use crate::math::{
    first_minter_shares, limit_price_ticks, mark_move_pnl, open_side, order_base_lots, shares_to_mint,
};
use crate::phoenix::{Position, deposit_cooldown_slots};
use crate::state::{DEAD_SHARES, MAX_LEGS, WORLDVIEW_SEED, Worldview, associated_token_address};
use crate::venue::Venue;

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct MintParams {
    /// USDC atoms to deposit.
    pub usdc_in: u64,
    /// Fails if fewer shares would be minted.
    pub min_shares_out: u64,
    pub global_trader_index_count: u8,
    pub active_trader_buffer_count: u8,
}

pub fn process(accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let params = MintParams::try_from_slice(data)
        .map_err(|_| ProgramError::from(MacroMemesError::InvalidInstructionData))?;
    let [
        user,
        worldview_account,
        share_mint,
        user_usdc,
        user_shares,
        vault_usdc,
        vault_collateral,
        dead_shares,
        rest @ ..,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !user.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    let worldview = Worldview::load(worldview_account)?;
    if worldview.paused {
        return Err(MacroMemesError::Paused.into());
    }
    if share_mint.key() != &worldview.share_mint
        || vault_usdc.key() != &worldview.vault_usdc
        || vault_collateral.key() != &worldview.vault_collateral
    {
        return Err(MacroMemesError::InvalidAccount.into());
    }
    if params.usdc_in < worldview.min_mint {
        return Err(MacroMemesError::InvalidAmount.into());
    }
    let venue = Venue::parse(
        rest,
        worldview_account.key(),
        &worldview,
        params.global_trader_index_count,
        params.active_trader_buffer_count,
    )?;
    if !venue.all_markets_active() {
        return Err(MacroMemesError::MarketNotActive.into());
    }
    // While Phoenix's deposit cooldown runs, any deposit blocks every withdrawal from the shared
    // trader accounts, so one mint could hold up all redeems. Mainnet has none today.
    if deposit_cooldown_slots(venue.hawkeye.global_config)? != 0 {
        return Err(MacroMemesError::DepositCooldownActive.into());
    }

    // Snapshot before any money moves.
    let equity_before = venue.traders.equity(&venue.hawkeye)?;
    let before = positions(&venue, &worldview)?;
    if i128::from(equity_before) + i128::from(params.usdc_in) > i128::from(worldview.deposit_cap) {
        return Err(MacroMemesError::DepositCapExceeded.into());
    }

    // Move the deposit into Phoenix: user → vault USDC → Ember collateral → cross account.
    Transfer {
        from: user_usdc,
        to: vault_usdc,
        authority: user,
        amount: params.usdc_in,
    }
    .invoke()?;
    let bump = [worldview.bump];
    let seeds = seeds!(WORLDVIEW_SEED, worldview.symbol(), &bump);
    let signer = [Signer::from(&seeds)];
    let authority = Authority {
        worldview: worldview_account,
        signer: &signer,
    };
    let vaults = Vaults {
        usdc: vault_usdc,
        collateral: vault_collateral,
    };
    ember_deposit(&venue.ember, &authority, &vaults, params.usdc_in)?;
    phoenix_deposit(
        &venue.phoenix,
        &authority,
        &vaults,
        venue.token_program,
        venue.traders.cross,
        params.usdc_in,
    )?;
    // Each isolated account gets its leg's share of the deposit, so it runs at the same leverage.
    fund_isolated(&venue, &authority, worldview.legs(), params.usdc_in)?;

    // Open the minter's share of each leg: fill-or-kill, limited to max slippage from the mark.
    // The mark comes from the position read above; Hawkeye's best-bid/offer view walks the whole
    // book and costs over 200k compute on mainnet.
    for (i, leg) in worldview.legs().iter().enumerate() {
        let accounts = venue.leg(i);
        let mark_ticks = before[i].mark_ticks;
        let base_lots = order_base_lots(
            params.usdc_in,
            worldview.leverage_bps,
            leg.weight_bps,
            mark_ticks,
            accounts.market.tick_size,
        )?;
        if base_lots == 0 {
            return Err(MacroMemesError::MintTooSmall.into());
        }
        let side = open_side(leg.weight_bps);
        let order = Order {
            side,
            base_lots,
            limit_ticks: limit_price_ticks(mark_ticks, worldview.max_slippage_bps, side)?,
            reduce_only: false,
        };
        market_order(
            &venue.phoenix,
            &authority,
            venue.traders.for_leg(i),
            accounts.orderbook,
            accounts.spline,
            &order,
        )?;
    }

    // Price the shares with old positions revalued at the new marks.
    let equity_after = venue.traders.equity(&venue.hawkeye)?;
    let after = positions(&venue, &worldview)?;
    let equity_before_post = revalue(&venue, equity_before, &before, &after)?;
    let supply = Mint::from_account_info(share_mint)?.supply();
    let mut shares = shares_to_mint(supply, equity_before_post, equity_after)?;
    if supply == 0 {
        if dead_shares.key() != &associated_token_address(worldview_account.key(), share_mint.key()) {
            return Err(MacroMemesError::InvalidAccount.into());
        }
        shares = first_minter_shares(shares)?;
        MintTo {
            mint: share_mint,
            account: dead_shares,
            mint_authority: worldview_account,
            amount: DEAD_SHARES,
        }
        .invoke_signed(&signer)?;
    }
    if shares < params.min_shares_out {
        return Err(MacroMemesError::SlippageExceeded.into());
    }
    MintTo {
        mint: share_mint,
        account: user_shares,
        mint_authority: worldview_account,
        amount: shares,
    }
    .invoke_signed(&signer)?;
    // The shares minted, so a client's simulation reads the exact amount to floor against. Last,
    // because a later CPI could overwrite it.
    set_return_data(&shares.to_le_bytes());
    Ok(())
}

/// Each leg's position on the trader account that holds it. Slots past the last leg are empty.
pub(crate) fn positions(venue: &Venue, worldview: &Worldview) -> Result<[Position; MAX_LEGS], ProgramError> {
    let mut out = [Position::default(); MAX_LEGS];
    for (i, leg) in worldview.legs().iter().enumerate() {
        out[i] = venue.hawkeye.position(venue.traders.for_leg(i), leg.asset_id)?;
    }
    Ok(out)
}

/// `equity` with the `before` positions revalued from their old marks to the `after` marks.
/// Used so a user's own trades never revalue the other holders.
pub(crate) fn revalue(
    venue: &Venue,
    equity: i64,
    before: &[Position; MAX_LEGS],
    after: &[Position; MAX_LEGS],
) -> Result<i64, ProgramError> {
    let mut revalued = equity;
    for (i, (old, new)) in before.iter().zip(after).enumerate().take(venue.leg_count()) {
        let pnl = mark_move_pnl(
            old.base_lots,
            old.mark_ticks,
            new.mark_ticks,
            venue.leg(i).market.tick_size,
        )?;
        revalued = revalued.checked_add(pnl).ok_or(MacroMemesError::MathOverflow)?;
    }
    Ok(revalued)
}
