import { cacheLife } from "next/cache"
import { fetchFunding, type FundingMap } from "@/lib/phoenix"
import { MARKETS, type MarketSymbol } from "@/lib/worldviews"

/** Phoenix's 7-day average funding for every market, fetched once for all visitors every 10 minutes. */
async function getFunding(): Promise<FundingMap> {
  "use cache"
  cacheLife({ stale: 300, revalidate: 600, expire: 3600 })
  return fetchFunding(Object.keys(MARKETS) as MarketSymbol[])
}

/** The funding, or undefined if Phoenix is unavailable, so pages still render without it. */
export async function loadFunding(): Promise<FundingMap | undefined> {
  try {
    return await getFunding()
  } catch (error) {
    console.error("Funding is unavailable:", error)
    return undefined
  }
}
