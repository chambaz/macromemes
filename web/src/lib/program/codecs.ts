/**
 * Borsh layouts of the program's instruction parameters and accounts, mirroring the Rust structs
 * (`programs/macromemes/src`). Borsh: little-endian integers, `Vec` with a u32 length, `Option`
 * with a one-byte tag, a Pubkey as 32 bytes.
 */
import {
  addCodecSizePrefix,
  fixCodecSize,
  getAddressCodec,
  getArrayCodec,
  getBooleanCodec,
  getBytesCodec,
  getI16Codec,
  getI64Codec,
  getOptionCodec,
  getStructCodec,
  getU16Codec,
  getU32Codec,
  getU64Codec,
  getU8Codec,
  getUtf8Codec,
  type Address,
  type Option,
  type ReadonlyUint8Array,
} from "@solana/kit"

export const MAX_LEGS = 6

/** One basket leg, as the program stores it. */
export type Leg = {
  assetId: number
  orderbook: Address
  spline: Address
  /** Signed share of gross exposure; the legs' sizes sum to 10,000. */
  weightBps: number
  /** 0 for the cross account, or the leg's own isolated subaccount (1 to 4). */
  subaccount: number
}

export const legCodec = getStructCodec([
  ["assetId", getU32Codec()],
  ["orderbook", getAddressCodec()],
  ["spline", getAddressCodec()],
  ["weightBps", getI16Codec()],
  ["subaccount", getU8Codec()],
])

export type InitializeParams = {
  symbol: ReadonlyUint8Array
  keeper: Address
  leverageBps: number
  maxSlippageBps: number
  depositCap: bigint
  minMint: bigint
  legs: Leg[]
  globalTraderIndexCount: number
}

export const initializeParamsCodec = getStructCodec([
  ["symbol", addCodecSizePrefix(getBytesCodec(), getU32Codec())],
  ["keeper", getAddressCodec()],
  ["leverageBps", getU16Codec()],
  ["maxSlippageBps", getU16Codec()],
  ["depositCap", getU64Codec()],
  ["minMint", getU64Codec()],
  ["legs", getArrayCodec(legCodec, { size: getU32Codec() })],
  ["globalTraderIndexCount", getU8Codec()],
])

/** The index account counts every trading instruction carries. */
type IndexCounts = { globalTraderIndexCount: number; activeTraderBufferCount: number }
const indexCounts = [
  ["globalTraderIndexCount", getU8Codec()],
  ["activeTraderBufferCount", getU8Codec()],
] as const

export type MintParams = { usdcIn: bigint; minSharesOut: bigint } & IndexCounts
export const mintParamsCodec = getStructCodec([
  ["usdcIn", getU64Codec()],
  ["minSharesOut", getU64Codec()],
  ...indexCounts,
])

export type RedeemParams = { shares: bigint; minUsdcOut: bigint } & IndexCounts
export const redeemParamsCodec = getStructCodec([
  ["shares", getU64Codec()],
  ["minUsdcOut", getU64Codec()],
  ...indexCounts,
])

export type IndexParams = IndexCounts
export const indexParamsCodec = getStructCodec([...indexCounts])

export type UpdateConfigParams = {
  paused: Option<boolean>
  admin: Option<Address>
  keeper: Option<Address>
  depositCap: Option<bigint>
  minMint: Option<bigint>
  maxSlippageBps: Option<number>
}
export const updateConfigParamsCodec = getStructCodec([
  ["paused", getOptionCodec(getBooleanCodec())],
  ["admin", getOptionCodec(getAddressCodec())],
  ["keeper", getOptionCodec(getAddressCodec())],
  ["depositCap", getOptionCodec(getU64Codec())],
  ["minMint", getOptionCodec(getU64Codec())],
  ["maxSlippageBps", getOptionCodec(getU16Codec())],
])

/** The worldview account (`state.rs`). */
export const worldviewCodec = getStructCodec([
  ["discriminator", fixCodecSize(getBytesCodec(), 8)],
  ["version", getU8Codec()],
  ["bump", getU8Codec()],
  ["mintBump", getU8Codec()],
  ["paused", getBooleanCodec()],
  ["symbolLen", getU8Codec()],
  ["symbol", fixCodecSize(getBytesCodec(), 16)],
  ["admin", getAddressCodec()],
  ["keeper", getAddressCodec()],
  ["shareMint", getAddressCodec()],
  ["vaultUsdc", getAddressCodec()],
  ["vaultCollateral", getAddressCodec()],
  ["leverageBps", getU16Codec()],
  ["maxSlippageBps", getU16Codec()],
  ["depositCap", getU64Codec()],
  ["minMint", getU64Codec()],
  /** Unix seconds of the last rebalance; 0 if never. */
  ["lastRebalancedAt", getI64Codec()],
  ["legCount", getU8Codec()],
  ["legs", getArrayCodec(legCodec, { size: MAX_LEGS })],
  ["reserved", fixCodecSize(getBytesCodec(), 64)],
])

/** `create_metadata` parameters (`create_metadata.rs`): borsh strings, each with a u32 length. */
const borshString = addCodecSizePrefix(getUtf8Codec(), getU32Codec())
export const createMetadataParamsCodec = getStructCodec([
  ["name", borshString],
  ["symbol", borshString],
  ["uri", borshString],
])

/** `view_nav` return data (`view_nav.rs`). Equity is in USDC atoms. */
export const navCodec = getStructCodec([
  ["equity", getI64Codec()],
  ["supply", getU64Codec()],
  ["legCount", getU8Codec()],
  [
    "legs",
    getArrayCodec(
      getStructCodec([
        ["baseLots", getI64Codec()],
        ["markTicks", getU64Codec()],
        ["value", getI64Codec()],
      ]),
      { size: MAX_LEGS },
    ),
  ],
])

const WORLDVIEW_DISCRIMINATOR = "WRLDVIEW"
const WORLDVIEW_VERSION = 3

/**
 * A worldview account's state, or undefined if the account is not an initialized worldview: not
 * owned by the program, the wrong size, or without the discriminator and version (`state.rs`).
 * A funded but uninitialized PDA is therefore "not initialized", not an error.
 */
export function decodeWorldview(account: { owner: Address; data: ReadonlyUint8Array }, programId: Address) {
  if (account.owner !== programId || account.data.length < worldviewCodec.fixedSize) return undefined
  if (new TextDecoder().decode(account.data.slice(0, 8)) !== WORLDVIEW_DISCRIMINATOR || account.data[8] !== WORLDVIEW_VERSION) return undefined
  return worldviewCodec.decode(account.data)
}
