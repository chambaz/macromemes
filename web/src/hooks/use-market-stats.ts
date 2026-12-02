"use client"

import useSWR from "swr"
import { fetchMarketStats } from "@/lib/phoenix"
import { MARKETS, type MarketSymbol } from "@/lib/worldviews"

const SYMBOLS = Object.keys(MARKETS) as MarketSymbol[]

/** Live Phoenix marks, fees and status for every market the baskets trade, every 15 seconds. */
export function useMarketStats() {
  return useSWR("phoenix/market-stats", () => fetchMarketStats(SYMBOLS), { refreshInterval: 15_000 })
}
