"use client"

import useSWR from "swr"
import { fetchMarketStats } from "@/lib/phoenix"
import { MARKETS, type MarketSymbol } from "@/lib/worldviews"

const SYMBOLS = Object.keys(MARKETS) as MarketSymbol[]

/** Live Phoenix stats for every market the baskets trade, refreshed every 15 seconds. */
export function useMarketStats() {
  return useSWR("phoenix/market-stats", () => fetchMarketStats(SYMBOLS), {
    refreshInterval: 15_000,
  })
}
