import { address, AccountRole, createNoopSigner, type Address } from "@solana/kit"
import { describe, expect, it } from "vitest"
import { traderAddress, worldviewAddress } from "./addresses"
import { mintParamsCodec, redeemParamsCodec, type Leg } from "./codecs"
import type { Exchange } from "./exchange"
import { lookupTableAddresses, mintInstruction, redeemInstruction, worldviewAccounts } from "./instructions"
import { minimumAmount, parseAmount } from "@/lib/amount"

// Placeholder accounts: distinct, valid addresses.
const key = (n: number) => address(`${"1".repeat(31)}${"23456789ABCDEFGHJKLMNPQRSTUVWXYZ"[n]}`)

const exchange: Exchange = {
  collateralMint: key(0),
  globalVault: key(1),
  perpAssetMap: key(2),
  globalTraderIndex: [key(3)],
  activeTraderBuffer: [key(4)],
  withdrawQueue: key(5),
  emberState: key(6),
  emberVault: key(7),
  markets: new Map(),
}

const legs: Leg[] = [
  { assetId: 1, orderbook: key(10), spline: key(11), weightBps: 4_000, subaccount: 1 },
  { assetId: 2, orderbook: key(12), spline: key(13), weightBps: 2_500, subaccount: 2 },
  { assetId: 3, orderbook: key(14), spline: key(15), weightBps: -3_500, subaccount: 0 },
]

describe("program addresses", () => {
  it("derive the onboarded HAWK worldview and its Phoenix trader account", async () => {
    const hawk = await worldviewAddress("HAWK")
    expect(hawk).toBe("DD8gAuzaogEC1VRimdYXcsAgytQAjB81DVtb5j3SU1JC")
    expect(await traderAddress(hawk, 0)).toBe("2Rrsv9xMXXErrPJcpmj8aDjwF9FtyEpcHmFoaS4rcJdv")
  })
})

describe("mint instruction", () => {
  it("lists accounts in the program's order", async () => {
    const accounts = await worldviewAccounts("STICKY", legs, exchange)
    const user = createNoopSigner(key(20))
    const ix = mintInstruction(exchange, accounts, user, key(21), key(22), 1n, 1n)
    const addresses = ix.accounts!.map((meta) => meta.address)
    // 8 own accounts (the last is the dead-shares account), 13 venue accounts, 2 isolated
    // traders, 3 legs × 2, 1 + 1 index accounts.
    expect(addresses).toHaveLength(8 + 13 + 2 + 6 + 2)
    expect(ix.accounts![0].role).toBe(AccountRole.WRITABLE_SIGNER)
    const at = (address: Address) => addresses.indexOf(address)
    expect(at(accounts.deadShares)).toBe(7)
    expect(at(accounts.cross)).toBe(20)
    expect(addresses.slice(21, 23)).toEqual(accounts.isolated)
    expect(addresses.slice(23, 29)).toEqual([key(10), key(11), key(12), key(13), key(14), key(15)])
    expect(addresses.slice(29)).toEqual([key(3), key(4)])
  })

  it("puts every shared account in the lookup table, but none of the user's", async () => {
    const accounts = await worldviewAccounts("STICKY", legs, exchange)
    const table = lookupTableAddresses(exchange, accounts)
    expect(table).toContain(accounts.worldview)
    expect(table).toContain(exchange.withdrawQueue)
    expect(table).toContain(accounts.deadShares)
    expect(table).not.toContain(key(20))
    expect(new Set(table).size).toBe(table.length)
  })
})

describe("the signed minimum the app shows", () => {
  // A floor just under a round number: a rounding formatter would show 100.00, more than is signed.
  const minOut = 99_999_999n
  const shown = (unit: string) => {
    const text = minimumAmount(minOut, unit)
    expect(text).toBe(`99.99 ${unit}`)
    return parseAmount(text.slice(0, -unit.length - 1))
  }

  it("never shows more than the floor in the mint instruction", async () => {
    const accounts = await worldviewAccounts("STICKY", legs, exchange)
    const ix = mintInstruction(exchange, accounts, createNoopSigner(key(20)), key(21), key(22), 100_000_000n, minOut)
    const params = mintParamsCodec.decode(ix.data!.slice(1))
    expect(params.minSharesOut).toBe(minOut)
    expect(shown("STICKY")).toEqual({ atoms: 99_990_000n })
  })

  it("never shows more than the floor in the redeem instruction", async () => {
    const accounts = await worldviewAccounts("STICKY", legs, exchange)
    const ix = redeemInstruction(exchange, accounts, createNoopSigner(key(20)), key(22), key(21), 100_000_000n, minOut)
    const params = redeemParamsCodec.decode(ix.data!.slice(1))
    expect(params.minUsdcOut).toBe(minOut)
    expect(shown("USDC")).toEqual({ atoms: 99_990_000n })
  })
})
