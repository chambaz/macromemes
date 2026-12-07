import { address } from "@solana/kit"
import { describe, expect, it } from "vitest"
import { PROGRAM_ID } from "@/lib/program/constants"
import { isRecentCallOf, type FetchedTransaction } from "@/lib/program/trade-check"

const OTHER = address("11111111111111111111111111111111")
const NOW = 1_800_000_000

const transaction = (overrides: { blockTime?: number | null; err?: unknown; program?: typeof OTHER } = {}): FetchedTransaction => ({
  blockTime: overrides.blockTime === undefined ? NOW - 30 : overrides.blockTime,
  meta: { err: overrides.err ?? null },
  transaction: { message: { accountKeys: [OTHER, overrides.program ?? PROGRAM_ID], instructions: [{ programIdIndex: 0 }, { programIdIndex: 1 }] } },
})

describe("isRecentCallOf", () => {
  it("accepts a recent, successful call of the program", () => {
    expect(isRecentCallOf(transaction(), PROGRAM_ID, NOW, 600)).toBe(true)
  })

  it("refuses a missing, failed, old or undated transaction, or one that never calls the program", () => {
    expect(isRecentCallOf(null, PROGRAM_ID, NOW, 600)).toBe(false)
    expect(isRecentCallOf(transaction({ err: { InstructionError: [1, "Custom"] } }), PROGRAM_ID, NOW, 600)).toBe(false)
    expect(isRecentCallOf(transaction({ blockTime: NOW - 601 }), PROGRAM_ID, NOW, 600)).toBe(false)
    expect(isRecentCallOf(transaction({ blockTime: null }), PROGRAM_ID, NOW, 600)).toBe(false)
    expect(isRecentCallOf(transaction({ program: OTHER }), PROGRAM_ID, NOW, 600)).toBe(false)
  })
})
