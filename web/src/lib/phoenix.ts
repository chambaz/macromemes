import type { MarketSymbol } from "@/lib/worldviews"

const API = "https://perp-api.phoenix.trade"

/** Live numbers for one market, as fractions (0.01 is 1%). */
export type MarketStats = {
  symbol: string
  markPrice: number
  prevDayMarkPrice: number
  /** Funding that longs pay a year, at the current rate. Negative means shorts pay. */
  fundingPerYear: number
  /** Fraction of notional charged to takers. */
  takerFee: number
  active: boolean
}

export type MarketStatsMap = Partial<Record<MarketSymbol, MarketStats>>

type StatsResponse = {
  markets: { symbol: string; mark_price: number; prev_day_mark_price: number; annualized_funding_rate: number }[]
}
type MarketInfo = { symbol: string; marketStatus: string; takerFee: number }

async function get<T>(path: string): Promise<T> {
  const response = await fetch(`${API}${path}`)
  if (!response.ok) throw new Error(`Phoenix API ${path}: ${response.status}`)
  return response.json() as Promise<T>
}

/** Marks, funding and fees for the markets the baskets trade. */
export async function fetchMarketStats(markets: readonly MarketSymbol[]): Promise<MarketStatsMap> {
  const [stats, info] = await Promise.all([
    get<StatsResponse>("/v1/markets/stats/latest"),
    get<MarketInfo[]>("/v1/view/exchange/markets"),
  ])
  const result: MarketStatsMap = {}
  for (const symbol of markets) {
    const stat = stats.markets.find((market) => market.symbol === symbol)
    const market = info.find((market) => market.symbol === symbol)
    if (!stat || !market) continue
    result[symbol] = {
      symbol,
      markPrice: stat.mark_price,
      prevDayMarkPrice: stat.prev_day_mark_price,
      // The API gives the annualized rate in percent.
      fundingPerYear: stat.annualized_funding_rate / 100,
      takerFee: market.takerFee,
      active: market.marketStatus === "active",
    }
  }
  return result
}
