import { describe, expect, it } from "vitest"
import { isWalletRejection } from "@/lib/program/trade"

describe("isWalletRejection", () => {
  it("recognizes an explicit decline, also when wrapped", () => {
    expect(isWalletRejection({ code: 4001, message: "User rejected the request." })).toBe(true)
    expect(isWalletRejection(new Error("Transaction failed", { cause: new Error("User rejected the request.") }))).toBe(true)
    expect(isWalletRejection({ message: "wrapped", context: { cause: { code: 4001 } } })).toBe(true)
  })

  it("treats every other wallet failure as 'may have been sent'", () => {
    expect(isWalletRejection(new Error("Network request failed"))).toBe(false)
    expect(isWalletRejection(undefined)).toBe(false)
  })
})
