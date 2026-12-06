import { fetchAddressLookupTable } from "@solana-program/address-lookup-table"
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget"
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
  type Instruction,
  type Rpc,
  type SolanaRpcApiMainnet,
  type TransactionSigner,
} from "@solana/kit"
import { worldviewAddress } from "@/lib/program/addresses"
import { decodeWorldview } from "@/lib/program/codecs"
import { PROGRAM_ID } from "@/lib/program/constants"
import deployment from "@/lib/program/deployment.json"
import type { Exchange } from "@/lib/program/exchange"
import { worldviewAccounts, type WorldviewAccounts } from "@/lib/program/instructions"
import { programLegs } from "@/lib/program/legs"
import type { Worldview } from "@/lib/worldviews"

/** Priority fee on every transaction, enough to land promptly without overpaying. */
export const PRIORITY_MICRO_LAMPORTS = 50_000n
export const MAX_COMPUTE_UNITS = 1_400_000
/** Solana's limit on a serialized transaction. */
export const MAX_TRANSACTION_BYTES = 1232
/** Accept at most 1% less than the simulation delivered. */
export const floor = (amount: bigint) => (amount * 9_900n) / 10_000n

/**
 * A worldview's accounts. Once it is initialized, its legs come from chain: those are what the
 * program checks, whatever the app's config says, and reading them needs no market lookup. Only an
 * uninitialized worldview takes its legs from the config.
 */
export async function liveAccounts(rpc: Rpc<SolanaRpcApiMainnet>, worldview: Worldview, exchange: Exchange) {
  const { value } = await rpc.getAccountInfo(await worldviewAddress(worldview.symbol), { encoding: "base64" }).send()
  const state = value ? decodeWorldview({ owner: value.owner, data: getBase64Encoder().encode(value.data[0]) }, PROGRAM_ID) : undefined
  if (!state) return { accounts: await worldviewAccounts(worldview.symbol, programLegs(worldview, exchange), exchange), initialized: false }
  const accounts = await worldviewAccounts(worldview.symbol, state.legs.slice(0, state.legCount), exchange)
  return { accounts, initialized: true, state }
}

/** The shared lookup table's addresses, keyed by its address, or none before it exists. */
export async function lookupTables(rpc: Rpc<SolanaRpcApiMainnet>): Promise<Record<Address, Address[]>> {
  const table = deployment.lookupTable as Address | null
  if (!table) return {}
  const account = await fetchAddressLookupTable(rpc, table)
  return { [table]: [...account.data.addresses] }
}

/** A v0 message with a compute budget and priority fee, compressed with the lookup tables. */
export async function buildMessage(
  rpc: Rpc<SolanaRpcApiMainnet>,
  feePayer: TransactionSigner,
  instructions: Instruction[],
  tables: Record<Address, Address[]>,
  units = MAX_COMPUTE_UNITS,
) {
  const { value: blockhash } = await rpc.getLatestBlockhash().send()
  return pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) =>
      appendTransactionMessageInstructions(
        [
          getSetComputeUnitLimitInstruction({ units }),
          getSetComputeUnitPriceInstruction({ microLamports: PRIORITY_MICRO_LAMPORTS }),
          ...instructions,
        ],
        m,
      ),
    (m) => compressTransactionMessageUsingAddressLookupTables(m, tables),
  )
}

export class SimulationError extends Error {
  constructor(
    message: string,
    readonly logs: readonly string[],
  ) {
    super(message)
  }
}

/** Simulates a message without signatures. Returns the compute it used, its size, its logs and its return data. */
export async function simulate(rpc: Rpc<SolanaRpcApiMainnet>, message: Awaited<ReturnType<typeof buildMessage>>) {
  const wire = getBase64EncodedWireTransaction(compileTransaction(message))
  const bytes = getBase64Encoder().encode(wire).length
  if (bytes > MAX_TRANSACTION_BYTES) {
    throw new SimulationError(`The transaction is ${bytes} bytes, over Solana's ${MAX_TRANSACTION_BYTES}: is the lookup table created?`, [])
  }
  const { value } = await rpc
    .simulateTransaction(wire, {
      encoding: "base64",
      sigVerify: false,
      replaceRecentBlockhash: true,
    })
    .send()
  const logs = value.logs ?? []
  if (value.err) throw new SimulationError(describeError(value.err), logs)
  return {
    units: Number(value.unitsConsumed ?? BigInt(MAX_COMPUTE_UNITS)),
    bytes,
    logs,
    /** What the program returned with set_return_data (view_nav does), if anything. */
    returnData: value.returnData ?? undefined,
  }
}

/** The u64 a mint or redeem returns: the shares it minted, or the USDC atoms it paid out. */
export function returnedAmount(simulation: Awaited<ReturnType<typeof simulate>>): bigint {
  const data = simulation.returnData?.data[0]
  if (simulation.returnData?.programId !== PROGRAM_ID || !data) throw new Error("The program returned no amount")
  const bytes = getBase64Encoder().encode(data)
  if (bytes.length !== 8) throw new Error("The program returned an unexpected amount")
  return new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true)
}

/** Compute to request when sending: what the simulation used, plus a margin. */
export const sendUnits = (simulated: number) => Math.min(MAX_COMPUTE_UNITS, Math.ceil(simulated * 1.15) + 1_000)

/** The program's errors (programs/macromemes/src/error.rs), in words a user can act on. */
const PROGRAM_ERRORS: Record<number, string> = {
  6012: "A Phoenix price is unavailable right now. Try again shortly.",
  6013: "That amount is below the minimum mint.",
  6014: "The worldview cannot pay out right now.",
  6015: "Enter a valid amount.",
  6016: "Minting is paused for this worldview. Redeeming still works.",
  6017: "One of the basket's Phoenix markets is closed right now. Try again when it opens.",
  6018: "That would take the worldview past its deposit cap.",
  6019: "Prices moved more than the slippage limit. Try again.",
  6020: "Phoenix would queue this withdrawal, so nothing was redeemed. Try a smaller amount or try again later.",
  6022: "That amount is too small to redeem.",
  6023: "Phoenix is running a deposit cooldown, so minting is paused. Redeeming still works.",
}

/** Turns a simulation or transaction error into a sentence, naming the program error if there is one. */
export function describeError(error: unknown): string {
  const custom = (error as { InstructionError?: [number, { Custom?: number | bigint }] })?.InstructionError?.[1]?.Custom
  if (custom !== undefined) return PROGRAM_ERRORS[Number(custom)] ?? `The program refused it (error ${custom}).`
  return `The transaction would fail: ${JSON.stringify(error, (_, v) => (typeof v === "bigint" ? v.toString() : v))}`
}

export type { WorldviewAccounts }
