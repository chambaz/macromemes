"use client"

import { Signed } from "@/components/signed"
import { Skeleton } from "@/components/ui/skeleton"
import { useMarketStats } from "@/hooks/use-market-stats"
import { dayMove } from "@/lib/basket"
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

