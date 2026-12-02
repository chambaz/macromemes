"use client"

import { Skeleton } from "@/components/ui/skeleton"
import { useMarketStats } from "@/hooks/use-market-stats"
import { dayMove, fundingPerYear } from "@/lib/basket"
import { formatChange } from "@/lib/format"
import { cn } from "@/lib/utils"
import { findWorldview } from "@/lib/worldviews"

function Value({ value, digits = 2 }: { value: number | undefined; digits?: number }) {
  const { error, isLoading } = useMarketStats()
  if (value === undefined) {
    if (isLoading) return <Skeleton className="inline-block h-[1em] w-14 align-middle" />
    return <span className="text-muted-foreground" title={error ? "Phoenix data is unavailable." : undefined}>–</span>
  }
  return <span className={cn("font-mono tabular-nums", value > 0 && "text-up", value < 0 && "text-down")}>{formatChange(value, digits)}</span>
}

/** The token's move over the last 24 hours, at 2x. */
export function DayMove({ symbol }: { symbol: string }) {
  const { data } = useMarketStats()
  return <Value value={dayMove(findWorldview(symbol)?.legs ?? [], data)} />
}

/** Funding the token earns (positive) or pays (negative) a year at current rates. */
export function FundingRate({ symbol }: { symbol: string }) {
  const { data } = useMarketStats()
  return <Value value={fundingPerYear(findWorldview(symbol)?.legs ?? [], data)} digits={1} />
}
