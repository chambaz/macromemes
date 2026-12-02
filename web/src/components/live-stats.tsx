"use client"

import { Signed } from "@/components/signed"
import { Skeleton } from "@/components/ui/skeleton"
import { useMarketStats } from "@/hooks/use-market-stats"
import { dayMove, marketActivity } from "@/lib/basket"
import { formatCompactUsd } from "@/lib/format"
import type { Leg } from "@/lib/worldviews"

function Live({ value, isLoading, digits }: { value: number | undefined; isLoading: boolean; digits: number }) {
  if (value === undefined && isLoading) return <Skeleton className="inline-block h-[1em] w-14 align-middle" />
  return <Signed value={value} digits={digits} />
}

/** The token's move over the last 24 hours at 2x, from Phoenix marks. */
export function DayMove({ legs }: { legs: Leg[] }) {
  const { data, isLoading } = useMarketStats()
  return <Live value={dayMove(legs, data)} isLoading={isLoading} digits={2} />
}


/** Open interest or 24h volume across the Phoenix markets the token trades. */
export function MarketActivity({ legs, metric }: { legs: Leg[]; metric: "openInterest" | "dayVolume" }) {
  const { data, isLoading } = useMarketStats()
  const value = marketActivity(legs, data)?.[metric]
  if (value === undefined && isLoading) return <Skeleton className="inline-block h-[1em] w-14 align-middle" />
  if (value === undefined) return <span className="text-muted-foreground">–</span>
  return <span className="font-mono tabular-nums">{formatCompactUsd(value)}</span>
}
