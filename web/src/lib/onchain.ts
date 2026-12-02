import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createSolanaRpc,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Address,
} from "@solana/kit"
import { cacheLife } from "next/cache"
import { fetchPhoenix } from "@/lib/phoenix"
import { navCodec, worldviewCodec } from "@/lib/program/codecs"
import { ATOMS_PER_USDC } from "@/lib/program/constants"
import { fetchExchange, type Exchange } from "@/lib/program/exchange"
import { viewNavInstruction, worldviewAccounts } from "@/lib/program/instructions"
import { programLegs } from "@/lib/program/legs"
import { WORLDVIEWS } from "@/lib/worldviews"

/** A funded account Phoenix's SDK uses as the fee payer for read-only simulations. */
const SIMULATION_FEE_PAYER = address("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM")
const DAY_SECONDS = 86_400

/** What a worldview holds on chain. Amounts are in USDC. */
export type WorldviewOnchain = {
  tvl: number
  /** USDC a share is worth; 1 before the first mint. */
  navPerShare: number
  /** Phoenix volume of the worldview's own trades (mints, redeems, rebalances) over 24 hours. */
  volume24h: number | undefined
  /** Unix seconds of the keeper's last rebalance, if any. */
  lastRebalancedAt: number | undefined
  paused: boolean
}

type Fill = { timestamp: number | string; virtualQuoteLotsDelta: string }

/** Phoenix sends fill times as ISO strings, or as unix seconds or milliseconds. */
function fillSeconds(timestamp: Fill["timestamp"]): number {
  if (typeof timestamp === "string") return Date.parse(timestamp) / 1000
  return timestamp > 1e12 ? timestamp / 1000 : timestamp
}

/** Sums the absolute quote amount of a trader authority's fills over the last 24 hours (up to its last 100 fills). */
async function volume24h(authority: Address): Promise<number> {
  const { data } = await fetchPhoenix<{ data: Fill[] }>(`/v1/trader/${authority}/trades-history?limit=100`)
  const since = Date.now() / 1000 - DAY_SECONDS
  // One quote lot is one USDC atom.
  const atoms = data
    .filter((fill) => fillSeconds(fill.timestamp) >= since)
    .reduce((sum, fill) => sum + Math.abs(Number(fill.virtualQuoteLotsDelta)), 0)
  return atoms / ATOMS_PER_USDC
}

/** Simulates `view_nav` and returns its equity and share supply, in USDC and shares. */
async function viewNav(rpc: ReturnType<typeof createSolanaRpc>, exchange: Exchange, accounts: Awaited<ReturnType<typeof worldviewAccounts>>) {
  const { value: blockhash } = await rpc.getLatestBlockhash().send()
  const transaction = compileTransaction(
    pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(SIMULATION_FEE_PAYER, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions([viewNavInstruction(exchange, accounts)], m),
    ),
  )
  const { value } = await rpc
    .simulateTransaction(getBase64EncodedWireTransaction(transaction), {
      encoding: "base64",
      sigVerify: false,
      replaceRecentBlockhash: true,
    })
    .send()
  const data = value.returnData?.data[0]
  if (value.err || !data) throw new Error(`view_nav ${accounts.symbol} failed in simulation`)
  const view = navCodec.decode(getBase64Encoder().encode(data))
  return { equity: Number(view.equity) / ATOMS_PER_USDC, supply: Number(view.supply) / ATOMS_PER_USDC }
}

/**
 * Every initialized worldview's TVL, share price, 24h volume and last rebalance, refreshed every
 * two minutes. Worldviews that are not initialized are left out.
 */
async function getOnchain(): Promise<Record<string, WorldviewOnchain>> {
  "use cache"
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 })
  const rpc = createSolanaRpc(process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com")
  const exchange = await fetchExchange()
  const all = await Promise.all(
    WORLDVIEWS.map(async (worldview) => worldviewAccounts(worldview.symbol, programLegs(worldview, exchange), exchange)),
  )
  const { value } = await rpc.getMultipleAccounts(all.map((accounts) => accounts.worldview), { encoding: "base64" }).send()

  const result: Record<string, WorldviewOnchain> = {}
  for (const [i, account] of value.entries()) {
    if (!account) continue
    const state = worldviewCodec.decode(getBase64Encoder().encode(account.data[0]))
    // Trade with the legs on chain, which are what the program checks.
    const accounts = await worldviewAccounts(all[i].symbol, state.legs.slice(0, state.legCount), exchange)
    const nav = await viewNav(rpc, exchange, accounts)
    result[accounts.symbol] = {
      tvl: nav.equity,
      navPerShare: nav.supply > 0 ? nav.equity / nav.supply : 1,
      volume24h: await volume24h(accounts.worldview).catch(() => undefined),
      lastRebalancedAt: state.lastRebalancedAt > 0n ? Number(state.lastRebalancedAt) : undefined,
      paused: state.paused,
    }
  }
  return result
}

/** The on-chain state, or an empty record if it cannot be read, so pages still render. */
export async function loadOnchain(): Promise<Record<string, WorldviewOnchain>> {
  try {
    return await getOnchain()
  } catch (error) {
    console.error("On-chain state is unavailable:", error)
    return {}
  }
}
