import { address, createNoopSigner, createSolanaRpc, getBase64Encoder, mainnet } from "@solana/kit"
import { cacheLife } from "next/cache"
import { worldviewAddress } from "@/lib/program/addresses"
import { navCodec, worldviewCodec } from "@/lib/program/codecs"
import { ATOMS_PER_USDC } from "@/lib/program/constants"
import { fetchExchange, type Exchange } from "@/lib/program/exchange"
import { viewNavInstruction, worldviewAccounts, type WorldviewAccounts } from "@/lib/program/instructions"
import { buildMessage, lookupTables, simulate } from "@/lib/program/transaction"
import { WORLDVIEWS } from "@/lib/worldviews"

/** A funded account Phoenix's SDK uses as the fee payer for read-only simulations. It never signs. */
const SIMULATION_FEE_PAYER = createNoopSigner(address("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"))

/** What an initialized worldview holds on chain. Amounts are in USDC. */
export type WorldviewOnchain = {
  /** Undefined if its NAV could not be read just now. */
  tvl: number | undefined
  /** USDC a share is worth; 1 before the first mint; undefined if its NAV could not be read. */
  navPerShare: number | undefined
  /** Unix seconds of the keeper's last rebalance, if any. */
  lastRebalancedAt: number | undefined
  paused: boolean
}

type Rpc = ReturnType<typeof createSolanaRpc>

/** Simulates `view_nav` and returns its equity and share supply, in USDC and shares. */
async function viewNav(rpc: Rpc, exchange: Exchange, accounts: WorldviewAccounts, tables: Awaited<ReturnType<typeof lookupTables>>) {
  const message = await buildMessage(rpc, SIMULATION_FEE_PAYER, [viewNavInstruction(exchange, accounts)], tables)
  const data = (await simulate(rpc, message)).returnData?.data[0]
  if (!data) throw new Error(`view_nav ${accounts.symbol} returned no data`)
  const view = navCodec.decode(getBase64Encoder().encode(data))
  return { equity: Number(view.equity) / ATOMS_PER_USDC, supply: Number(view.supply) / ATOMS_PER_USDC }
}

/**
 * Every initialized worldview's TVL, share price, pause flag and last rebalance, refreshed every two
 * minutes. Worldviews that are not initialized are left out. Worldviews are found by their symbols
 * and read with their stored legs, so no market lookup can hide one; one NAV read failing leaves
 * only that worldview's TVL and share price unknown.
 */
async function getOnchain(): Promise<Record<string, WorldviewOnchain>> {
  "use cache"
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 })
  // `||`: an unset variable can arrive as an empty string.
  const rpc = createSolanaRpc(mainnet(process.env.RPC_URL || "https://api.mainnet-beta.solana.com"))
  const addresses = await Promise.all(WORLDVIEWS.map((worldview) => worldviewAddress(worldview.symbol)))
  const { value } = await rpc.getMultipleAccounts(addresses, { encoding: "base64" }).send()
  if (value.every((account) => !account)) return {}
  const [exchange, tables] = await Promise.all([fetchExchange(), lookupTables(rpc)])

  const entries = await Promise.all(
    value.map(async (account, i): Promise<[string, WorldviewOnchain] | undefined> => {
      if (!account) return undefined
      const state = worldviewCodec.decode(getBase64Encoder().encode(account.data[0]))
      // Read with the legs on chain, which are what the program checks.
      const accounts = await worldviewAccounts(WORLDVIEWS[i].symbol, state.legs.slice(0, state.legCount), exchange)
      const nav = await viewNav(rpc, exchange, accounts, tables).catch((error: unknown) => {
        console.error(`NAV of ${accounts.symbol} is unavailable:`, error)
        return undefined
      })
      return [
        accounts.symbol,
        {
          tvl: nav?.equity,
          navPerShare: nav && (nav.supply > 0 ? nav.equity / nav.supply : 1),
          lastRebalancedAt: state.lastRebalancedAt > 0n ? Number(state.lastRebalancedAt) : undefined,
          paused: state.paused,
        },
      ]
    }),
  )
  return Object.fromEntries(entries.filter((entry) => entry !== undefined))
}

/**
 * The on-chain state, or undefined if Solana cannot be read right now: callers tell "unavailable"
 * apart from "not initialized", so a failed read never looks like a worldview that is not live.
 */
export async function loadOnchain(): Promise<Record<string, WorldviewOnchain> | undefined> {
  try {
    return await getOnchain()
  } catch (error) {
    console.error("On-chain state is unavailable:", error)
    return undefined
  }
}
