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

/** The user declined in their wallet: nothing was sent. */
export class WalletRejectedError extends Error {
  constructor() {
    super("You declined in your wallet. Nothing was sent.")
  }
}

/** The wallet failed without a signature: the transaction may or may not have been sent. */
export class SubmissionUnknownError extends Error {
  constructor() {
    super("Your wallet did not confirm whether it sent the transaction. Check its activity before trading again.")
  }
}

/** True for an explicit decline (EIP-1193 code 4001, or a "rejected" message), anywhere in the cause chain. */
export function isWalletRejection(error: unknown): boolean {
  const seen = new Set<unknown>()
  for (let current = error as { code?: unknown; message?: unknown; cause?: unknown; context?: { cause?: unknown } } | undefined; current && !seen.has(current); ) {
    seen.add(current)
    if (current.code === 4001 || /user rejected|rejected the request|user declined|user cancel/i.test(String(current.message ?? ""))) return true
    current = (current.cause ?? current.context?.cause) as typeof current
  }
  return false
}

const CONFIRM_TIMEOUT_MS = 90_000
const POLL_MS = 1_500
const REQUEST_TIMEOUT_MS = 5_000
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const settled = (status: { confirmationStatus: string | null } | null) =>
  status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized"

/**
 * Waits for a sent transaction. Success and failure count at the same commitment (confirmed); a
 * failed or slow status read is retried rather than reported, so a transient RPC error never looks
 * like a failed (and retryable) trade.
 */
export async function watchSignature(rpc: Rpc<SolanaRpcApiMainnet>, signature: string): Promise<TradeOutcome> {
  const deadline = Date.now() + CONFIRM_TIMEOUT_MS
  while (Date.now() < deadline) {
    try {
      const abortSignal = AbortSignal.timeout(Math.max(1, Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now())))
      const { value } = await rpc.getSignatureStatuses([signature as Signature]).send({ abortSignal })
      const status = value[0]
      if (settled(status) && status?.err) throw new TradeFailedError(signature)
      if (settled(status)) return { signature, status: "confirmed" }
    } catch (error) {
      if (error instanceof TradeFailedError) throw error
    }
    await sleep(POLL_MS)
  }
  return { signature, status: "unknown" }
}

/**
 * Signs and sends with the user's wallet. `onSent` gets the signature as soon as the wallet sends.
 * Throws WalletRejectedError if the user declined, SubmissionUnknownError if the wallet failed
 * without saying whether it sent.
 */
export async function sendTrade(
  rpc: Rpc<SolanaRpcApiMainnet>,
  trade: PreparedTrade,
  onSent: (signature: string) => void,
): Promise<TradeOutcome> {
  const message = await trade.message()
  let signatureBytes
  try {
    signatureBytes = await signAndSendTransactionMessageWithSigners(message)
  } catch (error) {
    throw isWalletRejection(error) ? new WalletRejectedError() : new SubmissionUnknownError()
  }
  const signature = getBase58Decoder().decode(signatureBytes)
  onSent(signature)
  return watchSignature(rpc, signature)
}
