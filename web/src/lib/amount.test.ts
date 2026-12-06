import { describe, expect, it } from "vitest"
import { atomsToText, parseAmount } from "@/lib/amount"

describe("atomsToText", () => {
  it("writes atoms as text parseAmount reads back exactly", () => {
    for (const atoms of [1n, 1_500_000n, 20_000_000n, 1_234_567_891n]) expect(parseAmount(atomsToText(atoms))).toEqual({ atoms })
    expect(atomsToText(1_500_000n)).toBe("1.5")
  })
})

describe("parseAmount", () => {
  it("reads whole and decimal amounts exactly", () => {
    expect(parseAmount("20")).toEqual({ atoms: 20_000_000n })
    expect(parseAmount("20.5")).toEqual({ atoms: 20_500_000n })
    expect(parseAmount(" .5 ")).toEqual({ atoms: 500_000n })
    expect(parseAmount("0.000001")).toEqual({ atoms: 1n })
    expect(parseAmount("4999.999999")).toEqual({ atoms: 4_999_999_999n })
  })

  it("refuses a decimal comma instead of reading 20,50 as 2,050", () => {
    expect(parseAmount("20,50")).toEqual({ error: "Use a dot for decimals, for example 20.50." })
    expect(parseAmount("2,050")).toHaveProperty("error")
  })

  it("refuses more than 6 decimals, rather than rounding them away", () => {
    expect(parseAmount("1.0000001")).toEqual({ error: "Use at most 6 decimal places." })
  })

  it("refuses empty, zero and malformed input", () => {
    for (const text of ["", "0", "0.000", ".", "1.2.3", "-5", "1e3", "abc"]) expect(parseAmount(text), text).toHaveProperty("error")
  })
})
