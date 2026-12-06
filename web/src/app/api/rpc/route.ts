/**
 * Forwards the browser's Solana RPC calls to RPC_URL, so the provider's key stays on the server.
 * Only the light methods the app needs pass; the wallet sends transactions itself.
 */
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

export async function POST(request: Request) {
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
