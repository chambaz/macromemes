"use client"

import { useState } from "react"
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts"
import { Signed } from "@/components/signed"
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { formatChange } from "@/lib/format"
import { lastDays, type Point } from "@/lib/performance"
import type { Tone } from "@/lib/worldviews"

/** A token's history: hourly Phoenix marks for 24H and 7D, daily reference prices for 30D. */
type Series = { symbol: string; name: string; tone: Tone; hourly?: Point[]; daily?: Point[] }

const RANGES = {
  "24H": { days: 1, source: "hourly" },
  "7D": { days: 7, source: "hourly" },
  "30D": { days: 30, source: "daily" },
} as const
type Range = keyof typeof RANGES

const TONE_COLOR: Record<Tone, string> = { a: "var(--side-a)", b: "var(--side-b)" }

/** Hourly points in the reader's time zone; daily points are calendar days, so they print in UTC. */
function formatTime(time: string | undefined, range: Range, use: "tick" | "label") {
  if (!time) return ""
  const hourly = RANGES[range].source === "hourly"
  const options: Intl.DateTimeFormatOptions = hourly
    ? use === "tick" && range === "24H"
      ? { hour: "numeric" }
      : { month: "short", day: "numeric", ...(use === "label" && { hour: "numeric" }) }
    : { month: "short", day: "numeric", timeZone: "UTC" }
  return new Date(time).toLocaleString("en-US", options)
}

function rebase(points: Point[]): Point[] {
  const base = points[0]?.[1]
  return base ? points.map(([date, value]) => [date, value / base - 1]) : []
}

/** The token against its rival over a chosen range, as the change from the start of the range. */
export function PerformanceChart({ token, rival }: { token: Series; rival: Series }) {
  const [range, setRange] = useState<Range>("30D")
  const { days, source } = RANGES[range]
  const tokenPoints = rebase(lastDays(token[source] ?? [], days))
  const rivalByDate = new Map(rebase(lastDays(rival[source] ?? [], days)))
  const rows = tokenPoints.map(([date, value]) => ({ date, [token.symbol]: value, [rival.symbol]: rivalByDate.get(date) }))
  const config = {
    [token.symbol]: { label: token.name, color: TONE_COLOR[token.tone] },
    [rival.symbol]: { label: rival.name, color: TONE_COLOR[rival.tone] },
  } satisfies ChartConfig

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="text-2xl">
          <Signed value={tokenPoints.at(-1)?.[1]} />
        </div>
        <Tabs value={range} onValueChange={(next: Range) => setRange(next)}>
          <TabsList>
            {(Object.keys(RANGES) as Range[]).map((key) => (
              <TabsTrigger key={key} value={key} className="px-2.5">
                {key}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      {rows.length < 2 ? (
        <p className="mt-4 flex h-72 items-center justify-center text-muted-foreground">This history is unavailable right now.</p>
      ) : (
      <ChartContainer config={config} className="mt-4 aspect-auto h-72 w-full">
        <LineChart data={rows} margin={{ left: 4, right: 4, top: 8 }}>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="date"
            tickLine={false}
            axisLine={false}
            minTickGap={48}
            tickFormatter={(time: string) => formatTime(time, range, "tick")}
          />
          <YAxis tickLine={false} axisLine={false} width={56} tickFormatter={(value: number) => formatChange(value, 0)} />
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={(_, payload) => formatTime(payload[0]?.payload.date, range, "label")}
                formatter={(value, name) => (
                  <div className="flex w-full justify-between gap-4">
                    <span className="text-muted-foreground">{config[name as string]?.label}</span>
                    <span className="font-mono tabular-nums">{formatChange(Number(value), 1)}</span>
                  </div>
                )}
              />
            }
          />
          <Line dataKey={token.symbol} stroke={`var(--color-${token.symbol})`} strokeWidth={2} dot={false} isAnimationActive={false} />
          <Line
            dataKey={rival.symbol}
            stroke={`var(--color-${rival.symbol})`}
            strokeWidth={1.5}
            strokeOpacity={0.5}
            dot={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ChartContainer>
      )}
      <div className="mt-3 flex gap-4 text-sm text-muted-foreground">
        {[token, rival].map((series) => (
          <span key={series.symbol} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2 rounded-xs" style={{ backgroundColor: TONE_COLOR[series.tone] }} />
            {series.name}
          </span>
        ))}
      </div>
    </div>
  )
}
