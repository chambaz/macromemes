"use client"

import { Signed } from "@/components/signed"
import { Skeleton } from "@/components/ui/skeleton"
import { useMarketStats } from "@/hooks/use-market-stats"
import { formatPrice } from "@/lib/format"
import { formatWeight, legExposure, legPosition } from "@/lib/labels"
import type { FundingMap } from "@/lib/phoenix"
import { LEVERAGE, MARKETS, type Leg } from "@/lib/worldviews"

/** Each leg with its live Phoenix mark, 24h move and the funding it earns or costs the token. */
export function BasketTable({ legs, funding }: { legs: Leg[]; funding?: FundingMap }) {
  const stats = useMarketStats()

  return (
    <div className="-mx-4 overflow-x-auto sm:mx-0">
      <table className="w-full min-w-xl text-left text-sm">
        <thead className="text-muted-foreground">
          <tr className="border-b border-border">
            <th scope="col" className="py-2 pr-3 pl-4 font-normal sm:pl-0">Leg</th>
            <th scope="col" className="px-3 py-2 text-right font-normal">Weight</th>
            <th scope="col" className="px-3 py-2 text-right font-normal">Mark</th>
            <th scope="col" className="px-3 py-2 text-right font-normal">24h</th>
            <th scope="col" className="py-2 pr-4 pl-3 text-right font-normal sm:pr-0">Funding / week</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {legs.map((leg) => {
            const stat = stats.data?.[leg.market]
            const rate = funding?.[leg.market]
            return (
              <tr key={leg.market}>
                <td className="py-3 pr-3 pl-4 align-top sm:pl-0">
                  <div className="font-medium">{legPosition(leg)}</div>
                  <div className="text-muted-foreground">{legExposure(leg)} on Phoenix</div>
                </td>
                <td className="px-3 py-3 text-right align-top font-mono tabular-nums">{formatWeight(leg.weight)}</td>
                {stat ? (
                  <>
                    <td className="px-3 py-3 text-right align-top font-mono tabular-nums">{formatPrice(stat.markPrice)}</td>
                    <td className="px-3 py-3 text-right align-top">
                      <Signed value={stat.markPrice / stat.prevDayMarkPrice - 1} />
                    </td>
                  </>
                ) : (
                  <td colSpan={2} className="px-3 py-3 text-right align-top text-muted-foreground">
                    {stats.isLoading ? <Skeleton className="ml-auto h-4 w-28" /> : `${MARKETS[leg.market].name} data is unavailable.`}
                  </td>
                )}
                <td className="py-3 pr-4 pl-3 text-right align-top sm:pr-0">
                  <Signed value={rate === undefined ? undefined : -LEVERAGE * leg.weight * rate} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
