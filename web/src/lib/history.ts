import { cacheLife } from "next/cache"
import { tokenHistory, type Closes, type TokenHistory } from "@/lib/performance"
import { fetchHourlyMarks } from "@/lib/phoenix"
import { MARKETS, WORLDVIEWS, type MarketSymbol } from "@/lib/worldviews"

const SYMBOLS = Object.keys(MARKETS) as MarketSymbol[]

/** Hours of Phoenix marks to fetch: 7 days, plus a margin. */
const HOURS = 8 * 24

type ChartResponse = {
  chart: {
    result?: {
      meta: { gmtoffset: number }
      timestamp: number[]
      indicators: { quote: { close: (number | null)[] }[] }
    }[]
  }
}

/** Daily closes of a Yahoo Finance ticker for the last 3 months, each dated in its exchange's time zone. */
async function fetchDailyCloses(ticker: string): Promise<Closes> {
  "use cache"
  cacheLife("hours")
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=3mo&interval=1d`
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
 * Each worldview's daily value from the reference prices its perps track, refreshed hourly. Phoenix's
 * markets are too new for 30 days of their own history. Throws if any reference price is unavailable.
 */
async function getDailyHistories(): Promise<Record<string, TokenHistory>> {
  "use cache"
  cacheLife("hours")
  const closes = Object.fromEntries(
    await Promise.all(SYMBOLS.map(async (symbol) => [symbol, await fetchDailyCloses(MARKETS[symbol].reference)] as const)),
  )
  return Object.fromEntries(WORLDVIEWS.map((worldview) => [worldview.symbol, tokenHistory(worldview.legs, closes)]))
}

/** Each worldview's hourly value over the last week, from Phoenix's mark prices, refreshed every 5 minutes. */
async function getHourlyHistories(): Promise<Record<string, TokenHistory>> {
  "use cache"
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 })
  const marks = await fetchHourlyMarks(SYMBOLS, HOURS)
  return Object.fromEntries(WORLDVIEWS.map((worldview) => [worldview.symbol, tokenHistory(worldview.legs, marks)]))
}

export type Histories = {
  /** Daily, from reference prices: for 30 days. */
  daily?: Record<string, TokenHistory>
  /** Hourly, from Phoenix marks: for 24 hours and 7 days. */
  hourly?: Record<string, TokenHistory>
}

/** Both histories. Either is undefined if its source is unavailable, so pages still render. */
export async function loadHistories(): Promise<Histories> {
  const [daily, hourly] = await Promise.allSettled([getDailyHistories(), getHourlyHistories()])
  if (daily.status === "rejected") console.error("Daily histories are unavailable:", daily.reason)
  if (hourly.status === "rejected") console.error("Hourly histories are unavailable:", hourly.reason)
  return {
    daily: daily.status === "fulfilled" ? daily.value : undefined,
    hourly: hourly.status === "fulfilled" ? hourly.value : undefined,
  }
}
