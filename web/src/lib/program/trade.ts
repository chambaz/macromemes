import { getCreateAssociatedTokenIdempotentInstructionAsync } from "@solana-program/token"
import {
  getBase58Decoder,
  signAndSendTransactionMessageWithSigners,
  type Rpc,
  type Signature,
  type SolanaRpcApiMainnet,
  type TransactionSigner,
} from "@solana/kit"
import { associatedTokenAddress } from "@/lib/program/addresses"
import { USDC_MINT } from "@/lib/program/constants"
import { fetchExchange } from "@/lib/program/exchange"
import { mintInstruction, redeemInstruction } from "@/lib/program/instructions"
import { buildMessage, floor, liveAccounts, lookupTables, returnedAmount, sendUnits, simulate } from "@/lib/program/transaction"
import type { Worldview } from "@/lib/worldviews"

/**
 * A trade simulated against mainnet and ready to sign. `minOut` is the exact floor the signed
 * transaction carries (99% of what the simulation delivered), so the app shows the same number.
 */
export type PreparedTrade = {
  /** What the simulation delivered: shares for a mint, USDC atoms for a redeem. */
  out: bigint
  /** The floor the transaction enforces, in the same units. */
  minOut: bigint
  /** The transaction to sign: these instructions, with that floor and a compute budget from the simulation. */
  message: () => ReturnType<typeof buildMessage>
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

/** Simulates with no floor, reads the exact amount the program returned, then fixes the floor. */
async function prepare(
  rpc: Rpc<SolanaRpcApiMainnet>,
  user: TransactionSigner,
  tables: Awaited<ReturnType<typeof lookupTables>>,
  instructions: (minOut: bigint) => Parameters<typeof buildMessage>[2],
): Promise<PreparedTrade> {
  const simulation = await simulate(rpc, await buildMessage(rpc, user, instructions(1n), tables))
  const out = returnedAmount(simulation)
  const minOut = floor(out)
  return { out, minOut, message: () => buildMessage(rpc, user, instructions(minOut), tables, sendUnits(simulation.units)) }
}

/** Deposits `usdcIn` (atoms) and mints shares. */
export async function prepareMint(rpc: Rpc<SolanaRpcApiMainnet>, worldview: Worldview, user: TransactionSigner, usdcIn: bigint) {
  const { exchange, accounts, userUsdc, userShares, tables } = await context(rpc, worldview, user)
  const createShares = await getCreateAssociatedTokenIdempotentInstructionAsync({ payer: user, owner: user.address, mint: accounts.shareMint })
  return prepare(rpc, user, tables, (minShares) => [
    createShares,
    mintInstruction(exchange, accounts, user, userUsdc, userShares, usdcIn, minShares),
  ])
}

/** Burns `shares` (atoms) and pays out USDC, creating the wallet's USDC account if it has none. */
export async function prepareRedeem(rpc: Rpc<SolanaRpcApiMainnet>, worldview: Worldview, user: TransactionSigner, shares: bigint) {
  const { exchange, accounts, userUsdc, userShares, tables } = await context(rpc, worldview, user)
  const createUsdc = await getCreateAssociatedTokenIdempotentInstructionAsync({ payer: user, owner: user.address, mint: USDC_MINT })
  return prepare(rpc, user, tables, (minUsdc) => [
    createUsdc,
    redeemInstruction(exchange, accounts, user, userShares, userUsdc, shares, minUsdc),
  ])
}

/** A sent transaction's outcome. "unknown": sent, but its status could not be read in time. */
export type TradeOutcome = { signature: string; status: "confirmed" | "unknown" }

export class TradeFailedError extends Error {
  constructor(readonly signature: string) {
    super("The transaction failed on chain. Nothing changed.")
  }
}

const CONFIRM_TIMEOUT_MS = 90_000
const POLL_MS = 1_500
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Waits for a sent transaction. A failed status read is retried rather than reported, so a
 * transient RPC error never looks like a failed (and retryable) trade.
 */
export async function watchSignature(rpc: Rpc<SolanaRpcApiMainnet>, signature: string): Promise<TradeOutcome> {
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS
  while (Date.now() < deadline) {
    try {
      const { value } = await rpc.getSignatureStatuses([signature as Signature]).send()
      const status = value[0]
      if (status?.err) throw new TradeFailedError(signature)
      if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") {
        return { signature, status: "confirmed" }
      }
    } catch (error) {
      if (error instanceof TradeFailedError) throw error
    }
    await sleep(POLL_MS)
  }
  return { signature, status: "unknown" }
}

/** Signs and sends with the user's wallet. `onSent` gets the signature as soon as the wallet sends. */
export async function sendTrade(
  rpc: Rpc<SolanaRpcApiMainnet>,
  trade: PreparedTrade,
  onSent: (signature: string) => void,
): Promise<TradeOutcome> {
  const signature = getBase58Decoder().decode(await signAndSendTransactionMessageWithSigners(await trade.message()))
  onSent(signature)
  return watchSignature(rpc, signature)
}
