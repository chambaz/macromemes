/**
 * Forwards the browser's Solana RPC calls to RPC_URL, so the provider's key stays on the server.
 * Only the light methods the app needs pass; the wallet sends transactions itself.
 */
import { createRateLimit } from "@/lib/rate-limit"

const RPC_URL = process.env.RPC_URL || "https://api.mainnet-beta.solana.com"

const ALLOWED = new Set([
  "getAccountInfo",
  "getBalance",
  "getLatestBlockhash",
  "getMultipleAccounts",
  "getSignatureStatuses",
  "getTokenAccountBalance",
  "simulateTransaction",
])

/** A simulated transaction is under 2 KB as base64; anything far larger is not ours. */
const MAX_BODY_BYTES = 8_192

/**
 * Requests one address may make a minute. A trade's confirmation polling and the balance refresh
 * stay well under it; it stops anyone spending the provider quota.
 */
const allowed = createRateLimit(120, 60_000)

export async function POST(request: Request) {
  // Railway's edge sets X-Real-IP to the visitor's address and overwrites any copy the caller sends.
  const client = request.headers.get("x-real-ip")?.trim() || "unknown"
  if (!allowed(client)) return Response.json({ error: "Too many requests" }, { status: 429, headers: { "retry-after": "60" } })
  const body = await request.text()
  if (body.length > MAX_BODY_BYTES) return Response.json({ error: "Request too large" }, { status: 413 })

  let method: unknown
  try {
    method = (JSON.parse(body) as { method?: unknown }).method
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 })
  }
  // One call per request: a batch is an array, and has no method.
  if (typeof method !== "string" || !ALLOWED.has(method)) {
    return Response.json({ error: `Method not allowed: ${String(method)}` }, { status: 403 })
  }

  const upstream = await fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body })
  return new Response(upstream.body, { status: upstream.status, headers: { "content-type": "application/json" } })
}
