import { describe, expect, it } from "vitest"
import { dayMove, fundingPerWeek, LAUNCH, marketActivity, quoteMint, quoteRedeem } from "@/lib/basket"
import type { MarketStatsMap } from "@/lib/phoenix"
import type { Leg } from "@/lib/worldviews"

const stats: MarketStatsMap = {
  GOLD: { markPrice: 4_000, prevDayMarkPrice: 3_960, openInterestUsd: 70_000, dayVolumeUsd: 80_000, takerFee: 0.0005, active: true },
  EURUSD: { markPrice: 1.1, prevDayMarkPrice: 1.1, openInterestUsd: 6_900_000, dayVolumeUsd: 1_250_000, takerFee: 0.0005, active: true },
}
const long: Leg[] = [
  { market: "GOLD", weight: 0.8 },
  { market: "EURUSD", weight: 0.2 },
]
const short = long.map((leg) => ({ ...leg, weight: -leg.weight }))

describe("marketActivity", () => {
  it("sums the legs' markets, the same for both sides", () => {
    expect(marketActivity(long, stats)).toEqual({ openInterest: 6_970_000, dayVolume: 1_330_000 })
    expect(marketActivity(short, stats)).toEqual(marketActivity(long, stats))
  })

  it("is unknown while a leg has no data", () => {
    expect(marketActivity(long, { GOLD: stats.GOLD })).toBeUndefined()
  })
})

describe("dayMove", () => {
  it("is the weighted leg move at 2x", () => {
    expect(dayMove(long, stats)).toBeCloseTo(2 * 0.8 * (4_000 / 3_960 - 1))
  })

  it("is exactly opposite for the rival", () => {
    expect(dayMove(short, stats)).toBeCloseTo(-dayMove(long, stats)!)
  })

  it("is unknown while a leg has no data", () => {
    expect(dayMove(long, { GOLD: stats.GOLD })).toBeUndefined()
    expect(dayMove(long, undefined)).toBeUndefined()
  })
})

describe("fundingPerWeek", () => {
  it("charges longs and pays shorts, at 2x", () => {
    // Longs pay 1% a week on gold and earn 0.2% on EUR/USD.
    const funding = { GOLD: 0.01, EURUSD: -0.002 }
    expect(fundingPerWeek(long, funding)).toBeCloseTo(-2 * (0.8 * 0.01 + 0.2 * -0.002))
    expect(fundingPerWeek(short, funding)).toBeCloseTo(2 * (0.8 * 0.01 + 0.2 * -0.002))
  })

  it("is unknown while a leg has no data", () => {
    expect(fundingPerWeek(long, { GOLD: 0.01 })).toBeUndefined()
  })
})

describe("quoteMint", () => {
  it("opens each leg at 2x its weight and charges taker fees", () => {
    const quote = quoteMint(100, long, stats)!
    expect(quote.orders.map((order) => [order.market, order.side, order.notional])).toEqual([
      ["GOLD", "buy", 160],
      ["EURUSD", "buy", 40],
    ])
    expect(quote.orders[0].size).toBeCloseTo(160 / 4_000)
    expect(quote.fees).toBeCloseTo(200 * 0.0005)
    expect(quote.shares).toBeCloseTo(100 - 0.1)
    expect(quote.minShares).toBeCloseTo(100 - 0.1 - 200 * LAUNCH.maxSlippage)
  })

  it("sells for a short basket and prices shares at the net asset value", () => {
    const quote = quoteMint(100, short, stats, 2)!
    expect(quote.orders.every((order) => order.side === "sell")).toBe(true)
    expect(quote.shares).toBeCloseTo((100 - 0.1) / 2)
  })

  it("has no quote for nothing", () => {
    expect(quoteMint(0, long, stats)).toBeUndefined()
  })
})

describe("quoteRedeem", () => {
  it("closes the same notional the other way and pays the value minus fees", () => {
    const quote = quoteRedeem(50, long, stats, 2)!
    expect(quote.orders.map((order) => [order.side, order.notional])).toEqual([
      ["sell", 160],
      ["sell", 40],
    ])
    expect(quote.usdc).toBeCloseTo(100 - 0.1)
    expect(quote.minUsdc).toBeCloseTo(100 - 0.1 - 200 * LAUNCH.maxSlippage)
  })
})
