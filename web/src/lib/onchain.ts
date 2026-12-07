import { address, createNoopSigner, createSolanaRpc, getBase64Encoder, mainnet } from "@solana/kit"
import { cacheLife, cacheTag } from "next/cache"
import { worldviewAddress } from "@/lib/program/addresses"
import { decodeWorldview, navCodec } from "@/lib/program/codecs"
import { ATOMS_PER_USDC, DEAD_SHARES, PROGRAM_ID } from "@/lib/program/constants"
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
  /** The part of its TVL that holders own: all of it but the dead shares locked by the first mint. */
  heldValue: number | undefined
  /** USDC a share is worth; 1 before the first mint; undefined if its NAV could not be read. */
  navPerShare: number | undefined
  /** Unix seconds of the keeper's last rebalance, if any. */
  lastRebalancedAt: number | undefined
  paused: boolean
  /** Most equity the worldview takes, in USDC. 0 until it is verified and opened ("opening soon"). */
  depositCap: number
}

type Rpc = ReturnType<typeof createSolanaRpc>

/** The cache tag of the on-chain read: a confirmed trade expires it (`refreshAfterTrade`). */
export const ONCHAIN_TAG = "onchain"

/** The dead shares, in shares (they have USDC's 6 decimals). */
const DEAD_SHARE_COUNT = Number(DEAD_SHARES) / ATOMS_PER_USDC

/** Simulates `view_nav` and returns its equity and share supply, in USDC and shares. */
async function viewNav(rpc: Rpc, exchange: Exchange, accounts: WorldviewAccounts, tables: Awaited<ReturnType<typeof lookupTables>>) {
  const message = await buildMessage(rpc, SIMULATION_FEE_PAYER, [viewNavInstruction(exchange, accounts)], tables)
  const data = (await simulate(rpc, message)).returnData?.data[0]
  if (!data) throw new Error(`view_nav ${accounts.symbol} returned no data`)
  const view = navCodec.decode(getBase64Encoder().encode(data))
  return { equity: Number(view.equity) / ATOMS_PER_USDC, supply: Number(view.supply) / ATOMS_PER_USDC }
}

/**
 * Every initialized worldview's pause flag and last rebalance, with its TVL and share price when
 * they can be read; refreshed every two minutes. Worldviews that are not initialized are left out.
 * Each worldview stands alone: its state needs only its own account, so a failed NAV read, Phoenix
 * snapshot or lookup table leaves just its TVL and share price unknown, and a bad account affects
 * only itself.
 */
async function getOnchain(): Promise<Record<string, WorldviewOnchain>> {
  "use cache"
  cacheLife({ stale: 60, revalidate: 120, expire: 3600 })
  cacheTag(ONCHAIN_TAG)
  // `||`: an unset variable can arrive as an empty string.
  const rpc = createSolanaRpc(mainnet(process.env.RPC_URL || "https://api.mainnet-beta.solana.com"))
  const addresses = await Promise.all(WORLDVIEWS.map((worldview) => worldviewAddress(worldview.symbol)))
  const { value } = await rpc.getMultipleAccounts(addresses, { encoding: "base64" }).send()
  const states = value.map((account) =>
    account ? decodeWorldview({ owner: account.owner, data: getBase64Encoder().encode(account.data[0]) }, PROGRAM_ID) : undefined,
  )
  if (states.every((state) => !state)) return {}
  // Only the NAV reads need these; if either fails, every worldview still reports its state.
  const [exchange, tables] = await Promise.all([fetchExchange().catch(() => undefined), lookupTables(rpc).catch(() => undefined)])

  const entries = await Promise.all(
    states.map(async (state, i): Promise<[string, WorldviewOnchain] | undefined> => {
      if (!state) return undefined
      const { symbol } = WORLDVIEWS[i]
      const nav =
        exchange && tables
          ? await worldviewAccounts(symbol, state.legs.slice(0, state.legCount), exchange)
              .then((accounts) => viewNav(rpc, exchange, accounts, tables))
              .catch((error: unknown) => {
                console.error(`NAV of ${symbol} is unavailable:`, error)
                return undefined
              })
          : undefined
      return [
        symbol,
        {
          tvl: nav?.equity,
          heldValue: nav && (nav.supply > 0 ? (nav.equity * Math.max(0, nav.supply - DEAD_SHARE_COUNT)) / nav.supply : 0),
          navPerShare: nav && (nav.supply > 0 ? nav.equity / nav.supply : 1),
          lastRebalancedAt: state.lastRebalancedAt > 0n ? Number(state.lastRebalancedAt) : undefined,
          paused: state.paused,
          depositCap: Number(state.depositCap) / ATOMS_PER_USDC,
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
