"use client"

import { Skeleton } from "@/components/ui/skeleton"
import { useMarketStats } from "@/hooks/use-market-stats"
import { formatChange, formatPrice } from "@/lib/format"
import { cn } from "@/lib/utils"
import { LEVERAGE, MARKETS, type Leg } from "@/lib/worldviews"

function Signed({ value, digits }: { value: number; digits: number }) {
  return <span className={cn(value > 0 && "text-up", value < 0 && "text-down")}>{formatChange(value, digits)}</span>
}

/** Each leg with its live Phoenix mark, 24h move and the funding it earns or costs the token. */
export function BasketTable({ legs }: { legs: Leg[] }) {
  const { data, isLoading } = useMarketStats()

  return (
    <div className="-mx-4 overflow-x-auto sm:mx-0">
      <table className="w-full min-w-xl text-left text-sm">
        <thead className="text-muted-foreground">
          <tr className="border-b border-border">
            <th scope="col" className="py-2 pr-3 pl-4 font-normal sm:pl-0">Market</th>
            <th scope="col" className="px-3 py-2 font-normal">Position</th>
            <th scope="col" className="px-3 py-2 text-right font-normal">Mark</th>
            <th scope="col" className="px-3 py-2 text-right font-normal">24h</th>
            <th scope="col" className="py-2 pr-4 pl-3 text-right font-normal sm:pr-0">Funding / yr</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {legs.map((leg) => {
            const stat = data?.[leg.market]
            const market = MARKETS[leg.market]
            return (
              <tr key={leg.market}>
                <td className="py-3 pr-3 pl-4 align-top sm:pl-0">
                  <div className="font-medium">{market.name}</div>
                  {market.note && <div className="text-muted-foreground">{market.note}</div>}
                </td>
                <td className="px-3 py-3 align-top whitespace-nowrap">
                  {leg.weight > 0 ? "Long" : "Short"} {Math.round(Math.abs(leg.weight) * LEVERAGE * 100)}%
                  <div className="text-muted-foreground">{Math.round(Math.abs(leg.weight) * 100)}% at {LEVERAGE}x</div>
                </td>
                {stat ? (
                  <>
                    <td className="px-3 py-3 text-right align-top font-mono tabular-nums">{formatPrice(stat.markPrice)}</td>
                    <td className="px-3 py-3 text-right align-top font-mono tabular-nums">
                      <Signed value={stat.markPrice / stat.prevDayMarkPrice - 1} digits={2} />
                    </td>
                    <td className="py-3 pr-4 pl-3 text-right align-top font-mono tabular-nums sm:pr-0">
                      <Signed value={-LEVERAGE * leg.weight * stat.fundingPerYear} digits={1} />
                    </td>
                  </>
                ) : (
                  <td colSpan={3} className="py-3 pr-4 pl-3 text-right align-top text-muted-foreground sm:pr-0">
                    {isLoading ? <Skeleton className="ml-auto h-4 w-40" /> : "Phoenix data is unavailable."}
                  </td>
                )}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
