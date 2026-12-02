import { cacheLife } from "next/cache"
import { tokenHistory, type Closes, type TokenHistory } from "@/lib/performance"
import { MARKETS, WORLDVIEWS, type MarketSymbol } from "@/lib/worldviews"

/** Start of the history the charts can show. */
const FROM = Date.UTC(2015, 0, 1) / 1000

type ChartResponse = {
  chart: {
    result?: {
      meta: { gmtoffset: number }
      timestamp: number[]
      indicators: { quote: { close: (number | null)[] }[] }
    }[]
  }
}

/** Daily closes of a Yahoo Finance ticker since 2015, each dated in its exchange's time zone. */
async function fetchCloses(ticker: string): Promise<Closes> {
  "use cache"
  cacheLife("hours")
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?period1=${FROM}&period2=9999999999&interval=1d`
  const response = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } })
  if (!response.ok) throw new Error(`Yahoo Finance ${ticker}: ${response.status}`)
  const result = ((await response.json()) as ChartResponse).chart.result?.[0]
  if (!result) throw new Error(`Yahoo Finance ${ticker}: no data`)

  const byDate = new Map<string, number>()
  result.timestamp.forEach((time, i) => {
    const close = result.indicators.quote[0].close[i]
    if (close === null || close <= 0) return
    // The last close of each local day wins, so an intraday print does not add a second point.
    byDate.set(new Date((time + result.meta.gmtoffset) * 1000).toISOString().slice(0, 10), close)
  })
  return [...byDate]
}

/**
 * Each worldview's value since 2015 from the reference prices its perps track, refreshed hourly.
 * Throws if any reference price is unavailable.
 */
export async function getTokenHistories(): Promise<Record<string, TokenHistory>> {
  "use cache"
  cacheLife("hours")
  const symbols = Object.keys(MARKETS) as MarketSymbol[]
  const closes = Object.fromEntries(
    await Promise.all(symbols.map(async (symbol) => [symbol, await fetchCloses(MARKETS[symbol].reference)] as const)),
  )
  return Object.fromEntries(WORLDVIEWS.map((worldview) => [worldview.symbol, tokenHistory(worldview.legs, closes)]))
}

/** The histories, or undefined if Yahoo Finance is unavailable, so pages still render without them. */
export async function loadTokenHistories(): Promise<Record<string, TokenHistory> | undefined> {
  try {
    return await getTokenHistories()
  } catch (error) {
    console.error("Token histories are unavailable:", error)
    return undefined
  }
}
