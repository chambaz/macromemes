import type { FundingMap, MarketStatsMap } from "@/lib/phoenix"
import { LEVERAGE, type Leg, type MarketSymbol } from "@/lib/worldviews"

/** Launch parameters each worldview is initialized with (USDC, and fractions). */
export const LAUNCH = { minMint: 10, depositCap: 5_000, maxSlippage: 0.01 } as const

function statsFor(legs: Leg[], stats: MarketStatsMap | undefined) {
  if (!stats) return undefined
  const found = legs.map((leg) => stats[leg.market])
  return found.every((stat) => stat !== undefined) ? found : undefined
}

/** The token's move over the last 24 hours at its leverage, from Phoenix mark prices. */
export function dayMove(legs: Leg[], stats: MarketStatsMap | undefined): number | undefined {
  const legStats = statsFor(legs, stats)
  if (!legStats) return undefined
  return LEVERAGE * legs.reduce((sum, leg, i) => sum + leg.weight * (legStats[i].markPrice / legStats[i].prevDayMarkPrice - 1), 0)
}

/** Open interest and 24h volume summed over the Phoenix markets the basket trades, in USD. */
export function marketActivity(legs: Leg[], stats: MarketStatsMap | undefined) {
  const legStats = statsFor(legs, stats)
  if (!legStats) return undefined
  return {
    openInterest: legStats.reduce((sum, stat) => sum + stat.openInterestUsd, 0),
    dayVolume: legStats.reduce((sum, stat) => sum + stat.dayVolumeUsd, 0),
  }
}

/** Funding the token earns a week at the markets' 7-day average, as a fraction of its value. Negative means it pays. */
export function fundingPerWeek(legs: Leg[], funding: FundingMap | undefined): number | undefined {
  let total = 0
  for (const leg of legs) {
    const rate = funding?.[leg.market]
    if (rate === undefined) return undefined
    total += leg.weight * rate
  }
  return -LEVERAGE * total
}

export type Order = {
  market: MarketSymbol
  side: "buy" | "sell"
  /** Size in the market's base unit (ounces of gold, euros, ...). */
  size: number
  notional: number
  fee: number
}

export type MintQuote = {
  orders: Order[]
  fees: number
  /** Shares at the mark price, with no price impact. A share is worth $1 at launch. */
  shares: number
  /** Fewest shares the mint accepts: the transaction fails rather than fill worse than this. */
  minShares: number
}

/** The orders a mint places, and the shares it gives at a net asset value of `navPerShare`. */
export function quoteMint(
  usdc: number,
  legs: Leg[],
  stats: MarketStatsMap | undefined,
  navPerShare = 1,
): MintQuote | undefined {
  const legStats = statsFor(legs, stats)
  if (!legStats || usdc <= 0) return undefined
  const orders = legs.map((leg, i): Order => {
    const notional = usdc * LEVERAGE * Math.abs(leg.weight)
    return {
      market: leg.market,
      side: leg.weight > 0 ? "buy" : "sell",
      size: notional / legStats[i].markPrice,
      notional,
      fee: notional * legStats[i].takerFee,
    }
  })
  const fees = orders.reduce((sum, order) => sum + order.fee, 0)
  const worstImpact = orders.reduce((sum, order) => sum + order.notional, 0) * LAUNCH.maxSlippage
  return {
    orders,
    fees,
    shares: (usdc - fees) / navPerShare,
    minShares: Math.max(0, usdc - fees - worstImpact) / navPerShare,
  }
}

export type RedeemQuote = {
  orders: Order[]
  fees: number
  /** USDC at the mark price, with no price impact. */
  usdc: number
  /** Least USDC the redeem accepts. */
  minUsdc: number
}

/** The closing orders a redeem places, and the USDC it pays out. */
export function quoteRedeem(
  shares: number,
  legs: Leg[],
  stats: MarketStatsMap | undefined,
  navPerShare = 1,
): RedeemQuote | undefined {
  const value = shares * navPerShare
  const mint = quoteMint(value, legs, stats, navPerShare)
  if (!mint) return undefined
  // Closing trades the other way round, for the same notional and fee.
  const orders = mint.orders.map((order): Order => ({ ...order, side: order.side === "buy" ? "sell" : "buy" }))
  return { orders, fees: mint.fees, usdc: value - mint.fees, minUsdc: mint.minShares * navPerShare }
}
