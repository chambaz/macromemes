import data from "@/data/backtests.json"

// JSON imports type tuples as arrays; scripts/backtest.py writes [date, value] pairs.
const SERIES = data.series as unknown as Record<string, [string, number][]>

export type Backtest = {
  /** Weekly [ISO date, value] points; the value starts at 1. */
  points: [string, number][]
  total: number
  maxDrawdown: number
}

/** Period the backtests cover, and how they were made (see scripts/backtest.py). */
export const BACKTEST_PERIOD = { from: data.from, to: data.to }
export const BACKTEST_NOTE =
  "Backtest at 2x since 2015, rebalanced daily, after estimated funding and before trading fees. It is not a live track record."

export function backtest(symbol: string): Backtest {
  const points = SERIES[symbol]
  if (!points) throw new Error(`No backtest for ${symbol}`)
  let peak = 0
  let maxDrawdown = 0
  for (const [, value] of points) {
    peak = Math.max(peak, value)
    maxDrawdown = Math.min(maxDrawdown, value / peak - 1)
  }
  return { points, total: points[points.length - 1][1] - 1, maxDrawdown }
}
