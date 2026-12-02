"use client"

import { CartesianGrid, Line, LineChart, XAxis, YAxis } from "recharts"
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart"
import { formatUsd } from "@/lib/format"
import type { Side } from "@/lib/worldviews"

type Series = { symbol: string; name: string; side: Side; points: [string, number][] }

const SIDE_COLOR: Record<Side, string> = { easy: "var(--easy)", hard: "var(--hard)" }

/** What $100 in each token would be worth over the backtest, on a log scale. */
export function BacktestChart({ token, rival }: { token: Series; rival: Series }) {
  const config = {
    [token.symbol]: { label: token.name, color: SIDE_COLOR[token.side] },
    [rival.symbol]: { label: rival.name, color: SIDE_COLOR[rival.side] },
  } satisfies ChartConfig
  const rows = token.points.map(([date, value], i) => ({
    date,
    [token.symbol]: value * 100,
    [rival.symbol]: rival.points[i][1] * 100,
  }))

  return (
    <ChartContainer config={config} className="aspect-auto h-72 w-full">
      <LineChart data={rows} margin={{ left: 4, right: 4, top: 8 }}>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={48} tickFormatter={(date: string) => date.slice(0, 4)} />
        <YAxis
          scale="log"
          domain={["auto", "auto"]}
          tickLine={false}
          axisLine={false}
          width={56}
          tickFormatter={(value: number) => `$${Math.round(value)}`}
        />
        <ChartTooltip
          content={
            <ChartTooltipContent
              labelFormatter={(_, payload) => payload[0]?.payload.date}
              formatter={(value, name) => (
                <div className="flex w-full justify-between gap-4">
                  <span className="text-muted-foreground">{config[name as string]?.label}</span>
                  <span className="font-mono tabular-nums">{formatUsd(Number(value))}</span>
                </div>
              )}
            />
          }
        />
        <ChartLegend content={<ChartLegendContent />} />
        <Line dataKey={token.symbol} stroke={`var(--color-${token.symbol})`} strokeWidth={2} dot={false} isAnimationActive={false} />
        <Line dataKey={rival.symbol} stroke={`var(--color-${rival.symbol})`} strokeWidth={1.5} strokeOpacity={0.5} dot={false} isAnimationActive={false} />
      </LineChart>
    </ChartContainer>
  )
}
