import { describe, expect, it } from "vitest"
import { basketSummary, formatWeight, fundingOdds, legPosition } from "@/lib/labels"
import { findWorldview } from "@/lib/worldviews"

describe("labels", () => {
  it("formats weights", () => {
    expect(formatWeight(0.6)).toBe("60%")
    expect(formatWeight(-0.1333)).toBe("13.3%")
    expect(formatWeight(0.4)).toBe("40%")
  })

  it("describes dollar pairs in dollar terms", () => {
    expect(legPosition({ market: "EURUSD", weight: 0.1 })).toBe("Short USD vs EUR")
    expect(legPosition({ market: "USDJPY", weight: -0.1 })).toBe("Short USD vs JPY")
    expect(legPosition({ market: "USDJPY", weight: 0.1 })).toBe("Long USD vs JPY")
  })

  it("groups the dollar legs of a basket", () => {
    expect(basketSummary(findWorldview("BRRR")!.legs)).toEqual(["Long Gold 60%", "Short USD 40% (vs EUR, GBP, JPY)"])
    expect(basketSummary(findWorldview("HAWK")!.legs)).toEqual(["Short Gold 60%", "Long USD 40% (vs EUR, GBP, JPY)"])
  })

  it("lists other legs one by one", () => {
    expect(basketSummary(findWorldview("POP")!.legs)).toEqual([
      "Short NVIDIA 30%",
      "Short TSMC 15%",
      "Short Micron 15%",
      "Short Anthropic 15%",
      "Long S&P 500 (SPY) 25%",
    ])
  })

  it("reads funding as odds", () => {
    expect(fundingOdds(-0.0026)).toEqual({ role: "Favorite", funding: "pays 0.26% a week", tone: "down" })
    expect(fundingOdds(0.0026)).toEqual({ role: "Underdog", funding: "earns 0.26% a week", tone: "up" })
    expect(fundingOdds(0.00001).role).toBe("Even")
    expect(fundingOdds(-0.00001).role).toBe("Even")
  })
})
