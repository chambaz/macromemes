import { describe, expect, it } from "vitest"
import { dayMove, fundingPerYear, LAUNCH, quoteMint, quoteRedeem } from "@/lib/basket"
import type { MarketStatsMap } from "@/lib/phoenix"
import { findWorldview } from "@/lib/worldviews"

const stats: MarketStatsMap = {
  GOLD: { symbol: "GOLD", markPrice: 4_000, prevDayMarkPrice: 3_960, fundingPerYear: 0.1, takerFee: 0.0005, active: true },
  EURUSD: { symbol: "EURUSD", markPrice: 1.1, prevDayMarkPrice: 1.1, fundingPerYear: -0.02, takerFee: 0.0005, active: true },
}
const brrr = findWorldview("BRRR")!.legs
const hawk = findWorldview("hawk")!.legs

describe("dayMove", () => {
  it("is the weighted leg move at 2x", () => {
    // Gold +1.0101% at 80%, EUR/USD flat, times 2.
    expect(dayMove(brrr, stats)).toBeCloseTo(2 * 0.8 * (4_000 / 3_960 - 1))
  })

  it("is exactly opposite for the rival", () => {
    expect(dayMove(hawk, stats)).toBeCloseTo(-dayMove(brrr, stats)!)
  })

  it("is unknown while a leg has no data", () => {
    expect(dayMove(brrr, { GOLD: stats.GOLD })).toBeUndefined()
    expect(dayMove(brrr, undefined)).toBeUndefined()
  })
})

describe("fundingPerYear", () => {
  it("charges longs and pays shorts, at 2x", () => {
    // BRRR is long gold (pays 10%) and long EUR/USD (earns 2%).
    expect(fundingPerYear(brrr, stats)).toBeCloseTo(-2 * (0.8 * 0.1 + 0.2 * -0.02))
    expect(fundingPerYear(hawk, stats)).toBeCloseTo(2 * (0.8 * 0.1 + 0.2 * -0.02))
  })
})

describe("quoteMint", () => {
  it("opens each leg at 2x its weight and charges taker fees", () => {
    const quote = quoteMint(100, brrr, stats)!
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
    const quote = quoteMint(100, hawk, stats, 2)!
    expect(quote.orders.every((order) => order.side === "sell")).toBe(true)
    expect(quote.shares).toBeCloseTo((100 - 0.1) / 2)
  })

  it("has no quote for nothing", () => {
    expect(quoteMint(0, brrr, stats)).toBeUndefined()
  })
})

describe("quoteRedeem", () => {
  it("closes the same notional the other way and pays the value minus fees", () => {
    const quote = quoteRedeem(50, brrr, stats, 2)!
    expect(quote.orders.map((order) => [order.side, order.notional])).toEqual([
      ["sell", 160],
      ["sell", 40],
    ])
    expect(quote.usdc).toBeCloseTo(100 - 0.1)
    expect(quote.minUsdc).toBeCloseTo(100 - 0.1 - 200 * LAUNCH.maxSlippage)
  })
})
