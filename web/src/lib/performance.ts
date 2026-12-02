import { LEVERAGE, type Leg, type MarketSymbol } from "@/lib/worldviews"

/** Daily closes of a reference price, oldest first: [ISO date, close]. */
export type Closes = [string, number][]

/** A token's value by day, starting at 1. */
export type Point = [string, number]

export type TokenHistory = {
  points: Point[]
  /** Legs that started trading after the history begins, and the day they started. */
  lateLegs: { market: MarketSymbol; from: string }[]
}

const DAY_MS = 86_400_000

/**
 * A token's value from its legs' daily closes: held at 2x and rebalanced daily, price moves only
 * (funding and fees are shown separately). A day counts when every listed leg has a close. Before a
 * leg lists, its weight is spread over the listed legs on the same side.
 */
export function tokenHistory(legs: Leg[], closes: Partial<Record<MarketSymbol, Closes>>): TokenHistory {
  const series = legs.map((leg) => {
    const prices = closes[leg.market]
    if (!prices?.length) throw new Error(`No closes for ${leg.market}`)
    return { leg, first: prices[0][0], byDate: new Map(prices) }
  })
  // Markets open on different calendars, so a leg that starts within a week of the first one is
  // not late: the history starts once all of those have a price.
  const earliest = series.reduce((min, s) => (s.first < min ? s.first : min), series[0].first)
  const graceEnd = new Date(Date.parse(earliest) + 7 * DAY_MS).toISOString().slice(0, 10)
  const start = series.filter((s) => s.first <= graceEnd).reduce((max, s) => (s.first > max ? s.first : max), earliest)
  const listedOn = (date: string) => series.filter((s) => s.first <= date)
  const dates = [...new Set(series.flatMap((s) => [...s.byDate.keys()]))]
    .sort()
    .filter((date) => date >= start && listedOn(date).every((s) => s.byDate.has(date)))

  const points: Point[] = []
  let value = 1
  dates.forEach((date, i) => {
    if (i > 0) {
      const previous = dates[i - 1]
      const listed = listedOn(previous)
      const move = listed.reduce((sum, s) => {
        const sameSide = (other: { leg: Leg }) => Math.sign(other.leg.weight) === Math.sign(s.leg.weight)
        const sideTotal = series.filter(sameSide).reduce((total, other) => total + Math.abs(other.leg.weight), 0)
        const listedTotal = listed.filter(sameSide).reduce((total, other) => total + Math.abs(other.leg.weight), 0)
        const weight = (s.leg.weight * sideTotal) / listedTotal
        return sum + weight * (s.byDate.get(date)! / s.byDate.get(previous)! - 1)
      }, 0)
      value *= Math.max(0, 1 + LEVERAGE * move)
    }
    points.push([date, value])
  })

  return {
    points,
    lateLegs: series.filter((s) => s.first > start).map((s) => ({ market: s.leg.market, from: s.first })),
  }
}

/** Change over the last `days` calendar days, or undefined if the history is shorter. */
export function change(points: Point[], days: number): number | undefined {
  if (points.length === 0) return undefined
  const [lastDate, lastValue] = points[points.length - 1]
  const cutoff = new Date(Date.parse(lastDate) - days * DAY_MS).toISOString().slice(0, 10)
  const base = points.findLast(([date]) => date <= cutoff)
  if (!base || base[1] === 0) return undefined
  return lastValue / base[1] - 1
}

/** The points from `days` calendar days before the last one. */
export function lastDays(points: Point[], days: number): Point[] {
  if (points.length === 0) return points
  const cutoff = new Date(Date.parse(points[points.length - 1][0]) - days * DAY_MS).toISOString().slice(0, 10)
  return points.filter(([date]) => date >= cutoff)
}

/** Every point in the last year and one a week before that: enough for a chart, a fifth of the data. */
export function thin(points: Point[]): Point[] {
  const recent = lastDays(points, 365)
  const older = points.slice(0, points.length - recent.length).filter((_, i) => i % 5 === 0)
  return [...older, ...recent]
}
