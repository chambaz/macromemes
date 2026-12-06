import { describe, expect, it } from "vitest"
import { PAIRS, WORLDVIEWS } from "@/lib/worldviews"

describe("worldviews", () => {
  it("fit Metaplex's limits: tickers up to 10 characters, names up to 32 bytes", () => {
    for (const worldview of WORLDVIEWS) {
      expect(worldview.ticker.length, worldview.symbol).toBeLessThanOrEqual(10)
      expect(new TextEncoder().encode(worldview.name).length, worldview.symbol).toBeLessThanOrEqual(32)
    }
  })

  it("give rivals the same minimum mint", () => {
    for (const { tokens } of PAIRS) expect(tokens[0].minMint).toBe(tokens[1].minMint)
  })
})
