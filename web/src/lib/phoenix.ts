import type { MarketSymbol } from "@/lib/worldviews"

const API = "https://perp-api.phoenix.trade"

/** Live numbers for one market. Fractions: 0.01 is 1%. */
export type MarketStats = {
  markPrice: number
  prevDayMarkPrice: number
  /** Open interest (one side) at the mark, in USD. */
  openInterestUsd: number
  /** Traded over the last 24 hours, in USD. */
  dayVolumeUsd: number
  /** Fraction of notional charged to takers. */
  takerFee: number
  active: boolean
}

export type MarketStatsMap = Partial<Record<MarketSymbol, MarketStats>>

/** Funding longs paid a week on each market, averaged over the last 7 days. Negative means shorts paid. */
export type FundingMap = Partial<Record<MarketSymbol, number>>

type StatsResponse = {
  markets: { symbol: string; mark_price: number; prev_day_mark_price: number; open_interest: number; day_volume_usd: number }[]
}
type MarketInfo = { symbol: string; marketStatus: string; takerFee: number }
type Candle = { time: number; markClose: number; volume: number }
type FundingOverview = {
  series: { symbol: string; points: { fundingAmountPerUnit: string; markPrice: string }[] }[]
}

const HOURS_PER_WEEK = 7 * 24

const MAX_ATTEMPTS = 4

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** GET from the Phoenix API. Phoenix limits bursts of requests; on 429 this waits as told and retries. */
async function fetchPhoenix<T>(path: string): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`${API}${path}`)
    if (response.status === 429 && attempt < MAX_ATTEMPTS) {
      const seconds = Number(response.headers.get("retry-after")) || 1
      await sleep(seconds * 1000)
      continue
    }
    if (!response.ok) throw new Error(`Phoenix API ${path}: ${response.status}`)
    return response.json() as Promise<T>
  }
}

/** Marks, 24h change, open interest, volume, fees and status for the markets the baskets trade. */
export async function fetchMarketStats(markets: readonly MarketSymbol[]): Promise<MarketStatsMap> {
  const [stats, info] = await Promise.all([
    fetchPhoenix<StatsResponse>("/v1/markets/stats/latest"),
    fetchPhoenix<MarketInfo[]>("/v1/view/exchange/markets"),
  ])
  const result: MarketStatsMap = {}
  for (const symbol of markets) {
    const stat = stats.markets.find((market) => market.symbol === symbol)
    const market = info.find((market) => market.symbol === symbol)
    if (!stat || !market) continue
    result[symbol] = {
      markPrice: stat.mark_price,
      prevDayMarkPrice: stat.prev_day_mark_price,
      openInterestUsd: stat.open_interest * stat.mark_price,
      dayVolumeUsd: stat.day_volume_usd,
      takerFee: market.takerFee,
      active: market.marketStatus === "active",
    }
  }
  return result
}

/**
 * Average funding over the last 7 days, from Phoenix's hourly history of every market. The current
 * hourly rate swings too much to show on its own.
 */
export async function fetchFunding(markets: readonly MarketSymbol[]): Promise<FundingMap> {
  const { series } = await fetchPhoenix<FundingOverview>("/v1/funding/overview")
  const result: FundingMap = {}
  for (const symbol of markets) {
    const points = series.find((market) => market.symbol === symbol)?.points
    if (!points?.length) continue
    // Each hour's payment per unit over that hour's mark is the hourly rate. (The `fundingRate`
    // field is rounded too coarsely for FX.)
    const hourly = points.map((point) => Number(point.fundingAmountPerUnit) / Number(point.markPrice))
    result[symbol] = (hourly.reduce((sum, rate) => sum + rate, 0) / hourly.length) * HOURS_PER_WEEK
  }
  return result
}

/** Gap between requests that stays inside Phoenix's burst limit. */
const PACE_MS = 500

/**
 * Hourly mark closes of each market for the last `hours` hours, oldest first, keyed by UTC hour
 * ("2026-12-01T05:00Z"). Fetched one market at a time, paced for Phoenix's rate limit. Hours before
 * a market listed (zero-volume padding) are dropped.
 */
export async function fetchHourlyMarks(markets: readonly MarketSymbol[], hours: number) {
  const result: Partial<Record<MarketSymbol, [string, number][]>> = {}
  for (const [i, symbol] of markets.entries()) {
    if (i > 0) await sleep(PACE_MS)
    const candles = await fetchPhoenix<Candle[]>(`/v1/candles/${symbol}?timeframe=1h&limit=${hours}`)
    const firstTraded = candles.findIndex((candle) => candle.volume > 0)
    if (firstTraded < 0) continue
    result[symbol] = candles
      .slice(firstTraded)
      .map((candle) => [new Date(candle.time).toISOString().slice(0, 16) + "Z", candle.markClose])
  }
  return result
}
