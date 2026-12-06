/**
 * Instruction builders for the MacroMemes program. Each account list follows the layout
 * documented at the top of the matching Rust instruction (`programs/macromemes/src/instructions`)
 * and `venue.rs`.
 */
import {
  AccountRole,
  getAddressEncoder,
  getProgramDerivedAddress,
  getUtf8Encoder,
  type AccountMeta,
  type AccountSignerMeta,
  type Address,
  type Encoder,
  type Instruction,
  type TransactionSigner,
} from "@solana/kit"
import { associatedTokenAddress, programDataAddress, shareMintAddress, traderAddress, worldviewAddress } from "./addresses"
import {
  createMetadataParamsCodec,
  initializeParamsCodec,
  indexParamsCodec,
  mintParamsCodec,
  redeemParamsCodec,
  updateConfigParamsCodec,
  type InitializeParams,
  type Leg,
  type UpdateConfigParams,
} from "./codecs"
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  CROSS_SUBACCOUNT,
  EMBER_PROGRAM_ID,
  HAWKEYE_PROGRAM_ID,
  PHOENIX_GLOBAL_CONFIG,
  PHOENIX_LOG_AUTHORITY,
  PHOENIX_PROGRAM_ID,
  PROGRAM_ID,
  SYSTEM_PROGRAM_ID,
  TAG,
  TOKEN_METADATA_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  USDC_MINT,
} from "./constants"
import type { Exchange } from "./exchange"

type Meta = AccountMeta | AccountSignerMeta

const readonly = (address: Address): Meta => ({ address, role: AccountRole.READONLY })
const writable = (address: Address): Meta => ({ address, role: AccountRole.WRITABLE })
const signer = (account: TransactionSigner, isWritable: boolean): Meta => ({
  address: account.address,
  role: isWritable ? AccountRole.WRITABLE_SIGNER : AccountRole.READONLY_SIGNER,
  signer: account,
})

function instruction<T>(tag: number, codec: Encoder<T>, params: T, accounts: Meta[]): Instruction {
  const body = codec.encode(params)
  const data = new Uint8Array(1 + body.length)
  data[0] = tag
  data.set(body, 1)
  return { programAddress: PROGRAM_ID, accounts, data }
}

/** The worldview's own accounts, derived from its symbol and legs. */
export type WorldviewAccounts = {
  symbol: string
  legs: Leg[]
  worldview: Address
  shareMint: Address
  vaultUsdc: Address
  vaultCollateral: Address
  /** The worldview's own share account, where the first mint locks the dead shares. */
  deadShares: Address
  cross: Address
  /** One trader account per isolated leg, in leg order. */
  isolated: Address[]
}

export async function worldviewAccounts(symbol: string, legs: Leg[], exchange: Exchange): Promise<WorldviewAccounts> {
  const worldview = await worldviewAddress(symbol)
  return {
    symbol,
    legs,
    worldview,
    shareMint: await shareMintAddress(worldview),
    vaultUsdc: await associatedTokenAddress(worldview, USDC_MINT),
    vaultCollateral: await associatedTokenAddress(worldview, exchange.collateralMint),
    deadShares: await associatedTokenAddress(worldview, await shareMintAddress(worldview)),
    cross: await traderAddress(worldview, CROSS_SUBACCOUNT),
    isolated: await Promise.all(
      legs.filter((leg) => leg.subaccount !== CROSS_SUBACCOUNT).map((leg) => traderAddress(worldview, leg.subaccount)),
    ),
  }
}

const indexCounts = (exchange: Exchange) => ({
  globalTraderIndexCount: exchange.globalTraderIndex.length,
  activeTraderBufferCount: exchange.activeTraderBuffer.length,
})

/** The accounts mint, redeem and rebalance share, in `venue.rs` order. */
function venueAccounts(exchange: Exchange, accounts: WorldviewAccounts): Meta[] {
  return [
    readonly(TOKEN_PROGRAM_ID),
    readonly(EMBER_PROGRAM_ID),
    readonly(exchange.emberState),
    writable(exchange.emberVault),
    readonly(USDC_MINT),
    writable(exchange.collateralMint),
    readonly(PHOENIX_PROGRAM_ID),
    readonly(PHOENIX_LOG_AUTHORITY),
    writable(PHOENIX_GLOBAL_CONFIG),
    writable(exchange.perpAssetMap),
    writable(exchange.globalVault),
    readonly(HAWKEYE_PROGRAM_ID),
    writable(accounts.cross),
    ...accounts.isolated.map(writable),
    ...accounts.legs.flatMap((leg) => [writable(leg.orderbook), writable(leg.spline)]),
    ...exchange.globalTraderIndex.map(writable),
    ...exchange.activeTraderBuffer.map(writable),
  ]
}

export async function initializeInstruction(
  exchange: Exchange,
  admin: TransactionSigner,
  accounts: WorldviewAccounts,
  params: Omit<InitializeParams, "symbol" | "legs" | "globalTraderIndexCount">,
): Promise<Instruction> {
  const metas: Meta[] = [
    signer(admin, true),
    writable(accounts.worldview),
    writable(accounts.shareMint),
    readonly(USDC_MINT),
    readonly(exchange.collateralMint),
    writable(accounts.vaultUsdc),
    writable(accounts.vaultCollateral),
    writable(accounts.deadShares),
    readonly(SYSTEM_PROGRAM_ID),
    readonly(TOKEN_PROGRAM_ID),
    readonly(ASSOCIATED_TOKEN_PROGRAM_ID),
    readonly(await programDataAddress()),
  ]
  const hasIsolated = accounts.isolated.length > 0
  if (hasIsolated) {
    metas.push(
      readonly(PHOENIX_PROGRAM_ID),
      readonly(PHOENIX_LOG_AUTHORITY),
      writable(PHOENIX_GLOBAL_CONFIG),
      writable(accounts.cross),
      ...accounts.isolated.map(writable),
      ...exchange.globalTraderIndex.map(writable),
    )
  }
  return instruction(
    TAG.initialize,
    initializeParamsCodec,
    {
      ...params,
      symbol: new TextEncoder().encode(accounts.symbol),
      legs: accounts.legs,
      globalTraderIndexCount: hasIsolated ? exchange.globalTraderIndex.length : 0,
    },
    metas,
  )
}

export function mintInstruction(
  exchange: Exchange,
  accounts: WorldviewAccounts,
  user: TransactionSigner,
  userUsdc: Address,
  userShares: Address,
  usdcIn: bigint,
  minSharesOut: bigint,
): Instruction {
  return instruction(TAG.mint, mintParamsCodec, { usdcIn, minSharesOut, ...indexCounts(exchange) }, [
    signer(user, true),
    readonly(accounts.worldview),
    writable(accounts.shareMint),
    writable(userUsdc),
    writable(userShares),
    writable(accounts.vaultUsdc),
    writable(accounts.vaultCollateral),
    writable(accounts.deadShares),
    ...venueAccounts(exchange, accounts),
  ])
}

export function redeemInstruction(
  exchange: Exchange,
  accounts: WorldviewAccounts,
  user: TransactionSigner,
  userShares: Address,
  userUsdc: Address,
  shares: bigint,
  minUsdcOut: bigint,
): Instruction {
  return instruction(TAG.redeem, redeemParamsCodec, { shares, minUsdcOut, ...indexCounts(exchange) }, [
    signer(user, true),
    readonly(accounts.worldview),
    writable(accounts.shareMint),
    writable(userShares),
    writable(userUsdc),
    writable(accounts.vaultUsdc),
    writable(accounts.vaultCollateral),
    writable(exchange.withdrawQueue),
    ...venueAccounts(exchange, accounts),
  ])
}

export function rebalanceInstruction(exchange: Exchange, accounts: WorldviewAccounts, keeper: TransactionSigner): Instruction {
  return instruction(TAG.rebalance, indexParamsCodec, indexCounts(exchange), [
    signer(keeper, false),
    // Rebalance records its time in the worldview account.
    writable(accounts.worldview),
    ...venueAccounts(exchange, accounts),
  ])
}

/** Read-only: simulate it and decode the return data with `navCodec`. */
export function viewNavInstruction(exchange: Exchange, accounts: WorldviewAccounts): Instruction {
  return instruction(TAG.viewNav, indexParamsCodec, indexCounts(exchange), [
    readonly(accounts.worldview),
    readonly(accounts.shareMint),
    readonly(HAWKEYE_PROGRAM_ID),
    readonly(PHOENIX_PROGRAM_ID),
    readonly(PHOENIX_GLOBAL_CONFIG),
    readonly(exchange.perpAssetMap),
    readonly(accounts.cross),
    ...accounts.isolated.map(readonly),
    ...exchange.globalTraderIndex.map(readonly),
    ...exchange.activeTraderBuffer.map(readonly),
  ])
}

export function updateConfigInstruction(
  accounts: WorldviewAccounts,
  admin: TransactionSigner,
  params: UpdateConfigParams,
): Instruction {
  return instruction(TAG.updateConfig, updateConfigParamsCodec, params, [signer(admin, false), writable(accounts.worldview)])
}

/**
 * Every account a worldview's mint, redeem and rebalance use, except the user's own. These go in
 * the worldview's address lookup table so a five-leg transaction fits.
 */
export function lookupTableAddresses(exchange: Exchange, accounts: WorldviewAccounts): Address[] {
  const all = [
    accounts.worldview,
    accounts.shareMint,
    accounts.vaultUsdc,
    accounts.vaultCollateral,
    accounts.deadShares,
    exchange.withdrawQueue,
    ...venueAccounts(exchange, accounts).map((meta) => meta.address),
  ]
  return [...new Set(all)]
}

/** The share mint's Metaplex metadata account. */
export async function metadataAddress(shareMint: Address) {
  const [address] = await getProgramDerivedAddress({
    programAddress: TOKEN_METADATA_PROGRAM_ID,
    seeds: [getUtf8Encoder().encode("metadata"), getAddressEncoder().encode(TOKEN_METADATA_PROGRAM_ID), getAddressEncoder().encode(shareMint)],
  })
  return address
}

/** Gives the share mint a name, symbol and image in wallets; the admin becomes its update authority. */
export async function createMetadataInstruction(
  admin: TransactionSigner,
  accounts: WorldviewAccounts,
  params: { name: string; symbol: string; uri: string },
): Promise<Instruction> {
  return instruction(TAG.createMetadata, createMetadataParamsCodec, params, [
    signer(admin, true),
    readonly(accounts.worldview),
    readonly(accounts.shareMint),
    writable(await metadataAddress(accounts.shareMint)),
    readonly(TOKEN_METADATA_PROGRAM_ID),
    readonly(SYSTEM_PROGRAM_ID),
  ])
}
