import { describe, expect, it } from "vitest"
import { createRateLimit } from "@/lib/rate-limit"

describe("createRateLimit", () => {
  it("allows the limit per window, per client, then frees up as hits age out", () => {
    const allow = createRateLimit(3, 1_000)
    expect([0, 1, 2, 3].map((t) => allow("a", t))).toEqual([true, true, true, false])
    expect(allow("b", 3)).toBe(true)
    expect(allow("a", 999)).toBe(false)
    expect(allow("a", 1_000)).toBe(true)
  })
})
