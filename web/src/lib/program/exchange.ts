import { address, type Address } from "@solana/kit"
import type { MarketSymbol } from "@/lib/worldviews"
import { emberStateAddress, emberVaultAddress } from "./addresses"

const API = "https://perp-api.phoenix.trade"

/** One Phoenix perp market, from the exchange snapshot. */
export type ExchangeMarket = {
  symbol: string
  assetId: number
  orderbook: Address
  spline: Address
  /** Commodities trade only on isolated accounts. */
  isolatedOnly: boolean
  active: boolean
  /** Base units per base lot is 10^-baseLotsDecimals. */
  baseLotsDecimals: number
}

/** The Phoenix and Ember accounts every trading instruction uses. */
export type Exchange = {
  collateralMint: Address
  globalVault: Address
  perpAssetMap: Address
  globalTraderIndex: Address[]
  activeTraderBuffer: Address[]
  withdrawQueue: Address
  emberState: Address
  emberVault: Address
  markets: Map<string, ExchangeMarket>
}

type Snapshot = {
  exchange: {
    canonicalMint: string
    globalVault: string
    perpAssetMap: string
    globalTraderIndex: string[]
    activeTraderBuffer: string[]
    withdrawQueue: string
  }
  markets: {
    symbol: string
    assetId: number
    marketStatus: string
    marketPubkey: string
    splinePubkey: string
    isolatedOnly: boolean
    baseLotsDecimals: number
  }[]
}

/** Phoenix's current exchange accounts and markets. */
export async function fetchExchange(): Promise<Exchange> {
  const response = await fetch(`${API}/v1/exchange/snapshot`)
  if (!response.ok) throw new Error(`Phoenix snapshot: ${response.status}`)
  const { exchange, markets } = (await response.json()) as Snapshot
  return {
    collateralMint: address(exchange.canonicalMint),
    globalVault: address(exchange.globalVault),
    perpAssetMap: address(exchange.perpAssetMap),
    globalTraderIndex: exchange.globalTraderIndex.map(address),
    activeTraderBuffer: exchange.activeTraderBuffer.map(address),
    withdrawQueue: address(exchange.withdrawQueue),
    emberState: await emberStateAddress(),
    emberVault: await emberVaultAddress(),
    // One malformed entry in Phoenix's catalog is skipped, so it cannot break trades in others.
    markets: new Map(
      markets.flatMap((market) => {
        const parsed = parseMarket(market)
        return parsed ? [[market.symbol, parsed] as const] : []
      }),
    ),
  }
}

function parseMarket(market: Snapshot["markets"][number]): ExchangeMarket | undefined {
  try {
    return {
      symbol: market.symbol,
      assetId: market.assetId,
      orderbook: address(market.marketPubkey),
      spline: address(market.splinePubkey),
      isolatedOnly: market.isolatedOnly,
      active: market.marketStatus === "active",
      baseLotsDecimals: market.baseLotsDecimals,
    }
  } catch {
    return undefined
  }
}

export function exchangeMarket(exchange: Exchange, symbol: MarketSymbol): ExchangeMarket {
  const market = exchange.markets.get(symbol)
  if (!market) throw new Error(`Phoenix has no ${symbol} market`)
  return market
}
