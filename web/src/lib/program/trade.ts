import { getCreateAssociatedTokenIdempotentInstructionAsync } from "@solana-program/token"
import {
  getBase58Decoder,
  signAndSendTransactionMessageWithSigners,
  type Address,
  type Rpc,
  type Signature,
  type SolanaRpcApiMainnet,
  type TransactionSigner,
} from "@solana/kit"
import { associatedTokenAddress } from "@/lib/program/addresses"
import { USDC_MINT } from "@/lib/program/constants"
import { fetchExchange } from "@/lib/program/exchange"
import { mintInstruction, redeemInstruction } from "@/lib/program/instructions"
import { buildMessage, floor, liveAccounts, lookupTables, sendUnits, simulate } from "@/lib/program/transaction"
import type { Worldview } from "@/lib/worldviews"

/** A trade simulated against mainnet, ready to send with a floor of 99% of what it delivered. */
export type PreparedTrade = {
  /** What the simulation delivered: shares for a mint, USDC atoms for a redeem. */
  out: bigint
  /** The transaction to sign, with the floor and a compute budget from the simulation. */
  message: () => ReturnType<typeof buildMessage>
}

async function tokenBalance(rpc: Rpc<SolanaRpcApiMainnet>, account: Address) {
  const { value } = await rpc.getAccountInfo(account, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }).send()
  if (!value) return 0n
  return BigInt((await rpc.getTokenAccountBalance(account).send()).value.amount)
}

async function context(rpc: Rpc<SolanaRpcApiMainnet>, worldview: Worldview, user: TransactionSigner) {
  const exchange = await fetchExchange()
  const live = await liveAccounts(rpc, worldview, exchange)
  if (!live.initialized) throw new Error(`${worldview.symbol} is not live yet.`)
  const [userUsdc, userShares, tables] = await Promise.all([
    associatedTokenAddress(user.address, USDC_MINT),
    associatedTokenAddress(user.address, live.accounts.shareMint),
    lookupTables(rpc),
  ])
  return { exchange, accounts: live.accounts, userUsdc, userShares, tables }
}

/** Deposits `usdcIn` (atoms) and mints shares. */
export async function prepareMint(rpc: Rpc<SolanaRpcApiMainnet>, worldview: Worldview, user: TransactionSigner, usdcIn: bigint): Promise<PreparedTrade> {
  const { exchange, accounts, userUsdc, userShares, tables } = await context(rpc, worldview, user)
  const createShares = await getCreateAssociatedTokenIdempotentInstructionAsync({ payer: user, owner: user.address, mint: accounts.shareMint })
  const instructions = (minShares: bigint) => [createShares, mintInstruction(exchange, accounts, user, userUsdc, userShares, usdcIn, minShares)]
  const held = await tokenBalance(rpc, userShares)
  const simulation = await simulate(rpc, await buildMessage(rpc, user, instructions(1n), tables), userShares)
  const out = simulation.watched - held
  return { out, message: () => buildMessage(rpc, user, instructions(floor(out)), tables, sendUnits(simulation.units)) }
}

/** Burns `shares` (atoms) and pays out USDC. */
export async function prepareRedeem(rpc: Rpc<SolanaRpcApiMainnet>, worldview: Worldview, user: TransactionSigner, shares: bigint): Promise<PreparedTrade> {
  const { exchange, accounts, userUsdc, userShares, tables } = await context(rpc, worldview, user)
  const instructions = (minUsdc: bigint) => [redeemInstruction(exchange, accounts, user, userShares, userUsdc, shares, minUsdc)]
  const held = await tokenBalance(rpc, userUsdc)
  const simulation = await simulate(rpc, await buildMessage(rpc, user, instructions(1n), tables), userUsdc)
  const out = simulation.watched - held
  return { out, message: () => buildMessage(rpc, user, instructions(floor(out)), tables, sendUnits(simulation.units)) }
}

const CONFIRM_TIMEOUT_MS = 90_000
const POLL_MS = 1_500
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Signs and sends with the user's wallet, then waits until the cluster confirms it. `onSent` runs once
 * the wallet has sent it. Returns the signature.
 */
export async function sendTrade(rpc: Rpc<SolanaRpcApiMainnet>, trade: PreparedTrade, onSent?: () => void): Promise<string> {
  const signature = getBase58Decoder().decode(await signAndSendTransactionMessageWithSigners(await trade.message())) as Signature
  onSent?.()
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS
  while (Date.now() < deadline) {
    const { value } = await rpc.getSignatureStatuses([signature]).send()
    const status = value[0]
    if (status?.err) throw new Error("The transaction failed on chain.")
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return signature
    await sleep(POLL_MS)
  }
  throw new Error(`Not confirmed after ${CONFIRM_TIMEOUT_MS / 1000} seconds. Check your wallet's activity before trying again.`)
}
