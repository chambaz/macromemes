import type { Address } from "@solana/kit"

/** The parts of a `getTransaction` result (json encoding) that the check reads. */
export type FetchedTransaction = {
  blockTime: bigint | number | null
  meta: { err: unknown } | null
  transaction: { message: { accountKeys: readonly Address[]; instructions: readonly { programIdIndex: number }[] } }
}

/**
 * True if the transaction succeeded within `maxAgeSeconds` and one of its instructions calls
 * `programId`. A program a transaction calls is always among its static account keys.
 */
export function isRecentCallOf(transaction: FetchedTransaction | null, programId: Address, nowSeconds: number, maxAgeSeconds: number) {
  if (!transaction?.meta || transaction.meta.err !== null || transaction.blockTime === null) return false
  if (nowSeconds - Number(transaction.blockTime) > maxAgeSeconds) return false
  const { accountKeys, instructions } = transaction.transaction.message
  return instructions.some((instruction) => accountKeys[instruction.programIdIndex] === programId)
}
