import { createSolanaRpc } from "@solana/kit"

let rpc: ReturnType<typeof createSolanaRpc> | undefined

/** Solana RPC for the browser, through this app's /api/rpc proxy so the provider key stays private. */
export function browserRpc() {
  rpc ??= createSolanaRpc(new URL("/api/rpc", window.location.origin).toString())
  return rpc
}
