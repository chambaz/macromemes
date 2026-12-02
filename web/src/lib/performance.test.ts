import { describe, expect, it } from "vitest"
import { change, lastDays, tokenHistory } from "@/lib/performance"
import type { Leg } from "@/lib/worldviews"

describe("tokenHistory", () => {
  it("holds the basket at 2x and rebalances daily", () => {
    const legs: Leg[] = [
      { market: "GOLD", weight: 0.5 },
      { market: "QQQ", weight: -0.5 },
    ]
    const history = tokenHistory(legs, {
      GOLD: [["2026-01-01", 100], ["2026-01-02", 110], ["2026-01-03", 110]],
      QQQ: [["2026-01-01", 50], ["2026-01-02", 50], ["2026-01-03", 45]],
    })
    // Day 1: gold +10% at 50% → +5%, at 2x +10%. Day 2: QQQ −10% short at 50% → +5%, at 2x +10%.
    expect(history.points.map(([, value]) => value)).toEqual([1, 1.1, expect.closeTo(1.21)])
    expect(history.lateLegs).toEqual([])
  })

  it("starts once every leg that lists within a week has a price", () => {
    const history = tokenHistory([{ market: "EURUSD", weight: 0.5 }, { market: "GOLD", weight: 0.5 }], {
      EURUSD: [["2026-01-01", 1], ["2026-01-02", 1], ["2026-01-05", 1]],
      GOLD: [["2026-01-02", 100], ["2026-01-05", 100]],
    })
    expect(history.points[0][0]).toBe("2026-01-02")
    expect(history.lateLegs).toEqual([])
  })

  it("skips days a listed leg did not trade", () => {
    const history = tokenHistory([{ market: "GOLD", weight: 0.5 }, { market: "SPY", weight: 0.5 }], {
      GOLD: [["2026-01-01", 100], ["2026-01-02", 101], ["2026-01-05", 102]],
      SPY: [["2026-01-01", 100], ["2026-01-05", 100]],
    })
    expect(history.points.map(([date]) => date)).toEqual(["2026-01-01", "2026-01-05"])
  })

  it("spreads a leg's weight over its side until the leg lists", () => {
    const legs: Leg[] = [
      { market: "NVDA", weight: 0.5 },
      { market: "ANT", weight: 0.25 },
      { market: "SPY", weight: -0.25 },
    ]
    const history = tokenHistory(legs, {
      NVDA: [["2026-01-01", 100], ["2026-01-15", 110], ["2026-01-16", 110]],
      ANT: [["2026-01-15", 50], ["2026-01-16", 60]],
      SPY: [["2026-01-01", 100], ["2026-01-15", 100], ["2026-01-16", 100]],
    })
    // Day 1: NVDA carries the whole long side (75%): +10% × 75% × 2 = +15%.
    // Day 2: ANT +20% at 25% × 2 = +10%.
    expect(history.points.map(([, value]) => value)).toEqual([1, expect.closeTo(1.15), expect.closeTo(1.265)])
    expect(history.lateLegs).toEqual([{ market: "ANT", from: "2026-01-15" }])
  })
})

describe("change", () => {
  const points: [string, number][] = [
    ["2026-01-01", 1],
    ["2026-01-08", 1.1],
    ["2026-01-15", 1.21],
  ]

  it("compares the last value with the one on or before the cutoff", () => {
    expect(change(points, 7)).toBeCloseTo(0.1)
    expect(change(points, 10)).toBeCloseTo(0.21)
  })

  it("is unknown when the history is too short", () => {
    expect(change(points, 30)).toBeUndefined()
    expect(change([], 7)).toBeUndefined()
  })

  it("keeps the last days from the same base point as change", () => {
    expect(lastDays(points, 7)).toEqual(points.slice(1))
    expect(lastDays(points, 10)).toEqual(points)
    const last = lastDays(points, 10)
    expect(last.at(-1)![1] / last[0][1] - 1).toBeCloseTo(change(points, 10)!)
  })
})

describe("hourly points", () => {
  it("measures changes by the hour", () => {
    const points: [string, number][] = [
      ["2026-12-01T00:00Z", 1],
      ["2026-12-01T12:00Z", 1.05],
      ["2026-12-02T00:00Z", 1.1],
      ["2026-12-02T06:00Z", 1.21],
    ]
    expect(change(points, 1)).toBeCloseTo(0.21)
    expect(lastDays(points, 1).map(([time]) => time)).toEqual(["2026-12-01T00:00Z", "2026-12-01T12:00Z", "2026-12-02T00:00Z", "2026-12-02T06:00Z"])
  })
})
