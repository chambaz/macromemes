"use server"

import { createSolanaRpc, isSignature, mainnet, signature as toSignature } from "@solana/kit"
import { refresh, updateTag } from "next/cache"
import { headers } from "next/headers"
import { ONCHAIN_TAG } from "@/lib/onchain"
import { PROGRAM_ID } from "@/lib/program/constants"
import { isRecentCallOf } from "@/lib/program/trade-check"
import { createRateLimit } from "@/lib/rate-limit"

/** A trade older than this no longer refreshes anything: the cache has moved on by then. */
const MAX_AGE_SECONDS = 600
/** Calls one address may make a minute: one per trade is all the app needs. */
const perClient = createRateLimit(10, 60_000)
/** Each trade refreshes once, so replaying one signature cannot spend the RPC quota. */
const perTrade = createRateLimit(1, MAX_AGE_SECONDS * 1000)

/**
 * After a confirmed trade, expires the cached on-chain read (TVL, share prices, the money split) and
 * re-renders the page, so the trade shows at once. The server checks the transaction with its own
 * RPC first: only a recent, successful call of the program refreshes. The browser sends just the
 * signature, so the RPC key stays here.
 */
export async function refreshAfterTrade(signature: string): Promise<boolean> {
  // Railway's edge sets X-Real-IP to the visitor's address and overwrites any copy the caller sends.
  const client = (await headers()).get("x-real-ip")?.trim() || "unknown"
  if (!isSignature(signature) || !perClient(client) || !perTrade(signature)) return false

  const rpc = createSolanaRpc(mainnet(process.env.RPC_URL || "https://api.mainnet-beta.solana.com"))
  // A load-balanced RPC can lag the node that confirmed the trade: give it a few seconds.
  for (let attempt = 0; attempt < 4; attempt++) {
    const transaction = await rpc
      .getTransaction(toSignature(signature), { commitment: "confirmed", encoding: "json", maxSupportedTransactionVersion: 0 })
      .send()
    if (transaction) {
      if (!isRecentCallOf(transaction, PROGRAM_ID, Date.now() / 1000, MAX_AGE_SECONDS)) return false
      updateTag(ONCHAIN_TAG)
      refresh()
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 1_500))
  }
  return false
}
