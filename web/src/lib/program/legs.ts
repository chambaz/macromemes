import { BPS, CROSS_SUBACCOUNT } from "./constants"
import type { Leg } from "./codecs"
import { exchangeMarket, type Exchange } from "./exchange"
import type { Worldview } from "@/lib/worldviews"

/**
 * A worldview's legs as the program stores them. Legs on isolated-only markets get their own
 * subaccounts, numbered 1, 2, 3 in leg order; the others share the cross account.
 */
export function programLegs(worldview: Worldview, exchange: Exchange): Leg[] {
  let nextIsolated = 1
  const legs = worldview.legs.map((leg): Leg => {
    const market = exchangeMarket(exchange, leg.market)
    return {
      assetId: market.assetId,
      orderbook: market.orderbook,
      spline: market.spline,
      weightBps: Math.round(leg.weight * BPS),
      subaccount: market.isolatedOnly ? nextIsolated++ : CROSS_SUBACCOUNT,
    }
  })
  const total = legs.reduce((sum, leg) => sum + Math.abs(leg.weightBps), 0)
  if (total !== BPS) throw new Error(`${worldview.symbol}: leg weights sum to ${total} bps, not ${BPS}`)
  return legs
}
