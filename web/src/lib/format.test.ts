import { describe, expect, it } from "vitest"
import { formatChange, formatPercent } from "@/lib/format"

describe("formatChange", () => {
  it("signs changes and never shows -0", () => {
    expect(formatChange(0.0124)).toBe("+1.24%")
    expect(formatChange(-0.0124)).toBe("-1.24%")
    expect(formatChange(-0.000001)).toBe("0.00%")
    expect(formatChange(0.000001)).toBe("0.00%")
  })
})

describe("formatPercent", () => {
  it("formats without a sign", () => {
    expect(formatPercent(0.0026)).toBe("0.26%")
  })
})
