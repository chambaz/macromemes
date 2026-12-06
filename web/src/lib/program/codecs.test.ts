import { getAddressDecoder, none, some } from "@solana/kit"
import { describe, expect, it } from "vitest"
import {
  createMetadataParamsCodec,
  decodeWorldview,
  initializeParamsCodec,
  mintParamsCodec,
  redeemParamsCodec,
  updateConfigParamsCodec,
  worldviewCodec,
} from "./codecs"

// The same vectors are asserted against the Rust structs in programs/macromemes/tests/golden.rs.
const GOLDEN = {
  initialize:
    "040000004841574b0303030303030303030303030303030303030303030303030303030303030303204e640000f2052a01000000809698000000000002000000140001000101010101010101010101010101010101010101010101010101010101010101020202020202020202020202020202020202020202020202020202020202020290e801690001000101010101010101010101010101010101010101010101010101010101010101020202020202020202020202020202020202020202020202020202020202020236050001",
  mint: "80f0fa020000000040aeeb02000000000101",
  redeem: "070000000000000008000000000000000102",
  updateConfig: "010100000109000000000000000000",
  createMetadata: "040000004841574b040000004841574b1600000068747470733a2f2f782e696f2f4841574b2e6a736f6e",
}

const hex = (bytes: ArrayLike<number>) => Buffer.from(Uint8Array.from(bytes)).toString("hex")
/** The address of 32 copies of one byte. */
const filled = (byte: number) => getAddressDecoder().decode(new Uint8Array(32).fill(byte))

describe("program codecs match the Rust structs", () => {
  it("encodes initialize", () => {
    const leg = (assetId: number, weightBps: number, subaccount: number) => ({
      assetId,
      orderbook: filled(1),
      spline: filled(2),
      weightBps,
      subaccount,
    })
    const bytes = initializeParamsCodec.encode({
      symbol: new TextEncoder().encode("HAWK"),
      keeper: filled(3),
      leverageBps: 20_000,
      maxSlippageBps: 100,
      depositCap: 5_000_000_000n,
      minMint: 10_000_000n,
      legs: [leg(65_556, -6_000, 1), leg(65_641, 1_334, 0)],
      globalTraderIndexCount: 1,
    })
    expect(hex(bytes)).toBe(GOLDEN.initialize)
  })

  it("encodes mint, redeem and update_config", () => {
    expect(
      hex(mintParamsCodec.encode({ usdcIn: 50_000_000n, minSharesOut: 49_000_000n, globalTraderIndexCount: 1, activeTraderBufferCount: 1 })),
    ).toBe(GOLDEN.mint)
    expect(hex(redeemParamsCodec.encode({ shares: 7n, minUsdcOut: 8n, globalTraderIndexCount: 1, activeTraderBufferCount: 2 }))).toBe(
      GOLDEN.redeem,
    )
    expect(
      hex(
        updateConfigParamsCodec.encode({
          paused: some(true),
          admin: none(),
          keeper: none(),
          depositCap: some(9n),
          minMint: none(),
          maxSlippageBps: none(),
        }),
      ),
    ).toBe(GOLDEN.updateConfig)
    expect(hex(createMetadataParamsCodec.encode({ name: "HAWK", symbol: "HAWK", uri: "https://x.io/HAWK.json" }))).toBe(
      GOLDEN.createMetadata,
    )
  })
})

describe("decodeWorldview", () => {
  const program = filled(9)
  const leg = { assetId: 0, orderbook: filled(0), spline: filled(0), weightBps: 0, subaccount: 0 }
  const state = worldviewCodec.encode({
    discriminator: new TextEncoder().encode("WRLDVIEW"),
    version: 3,
    bump: 255,
    mintBump: 254,
    paused: false,
    symbolLen: 4,
    symbol: new Uint8Array(16),
    admin: filled(1),
    keeper: filled(2),
    shareMint: filled(3),
    vaultUsdc: filled(4),
    vaultCollateral: filled(5),
    leverageBps: 20_000,
    maxSlippageBps: 100,
    depositCap: 0n,
    minMint: 40_000_000n,
    lastRebalancedAt: 0n,
    legCount: 0,
    legs: Array(6).fill(leg),
    reserved: new Uint8Array(64),
  })

  it("reads an initialized worldview owned by the program", () => {
    expect(decodeWorldview({ owner: program, data: state }, program)?.minMint).toBe(40_000_000n)
  })

  it("treats anything else at the address as not initialized", () => {
    expect(decodeWorldview({ owner: filled(8), data: state }, program)).toBeUndefined() // another owner
    expect(decodeWorldview({ owner: program, data: new Uint8Array(0) }, program)).toBeUndefined() // funded, no data
    const wrongVersion = Uint8Array.from(state)
    wrongVersion[8] = 2
    expect(decodeWorldview({ owner: program, data: wrongVersion }, program)).toBeUndefined()
  })
})
