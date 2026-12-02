import { formatPercent } from "@/lib/format"
import { LEVERAGE, MARKETS, type Leg, type Tone } from "@/lib/worldviews"

/** Text color of each side of a pair. */
export const TONE_TEXT: Record<Tone, string> = { a: "text-side-a", b: "text-side-b" }
export const TONE_BG: Record<Tone, string> = { a: "bg-side-a", b: "bg-side-b" }

/** A share of the basket as a percentage, for example "60%" or "13.3%". */
export function formatWeight(weight: number) {
  const percent = Math.abs(weight) * 100
  return `${Number.isInteger(Math.round(percent * 10) / 10) ? Math.round(percent) : percent.toFixed(1)}%`
}

/** +1 if the leg is long the dollar, −1 if short, undefined if it is not a dollar pair. */
export function usdDirection(leg: Leg): 1 | -1 | undefined {
  const usd = MARKETS[leg.market].usd
  if (!usd) return undefined
  return (leg.weight > 0) === usd.longIsLongUsd ? 1 : -1
}

/** What a leg holds, in plain words: "Long gold" or "Short USD vs EUR". */
export function legPosition(leg: Leg) {
  const side = leg.weight > 0 ? "Long" : "Short"
  const usd = MARKETS[leg.market].usd
  if (usd) return `${usdDirection(leg) === 1 ? "Long" : "Short"} USD vs ${usd.currency}`
  return `${side} ${MARKETS[leg.market].name}`
}

/** The perp order behind a leg at full leverage: "Long EUR/USD 26.7%". */
export function legExposure(leg: Leg) {
  return `${leg.weight > 0 ? "Long" : "Short"} ${MARKETS[leg.market].name} ${formatWeight(leg.weight * LEVERAGE)}`
}

/**
 * The basket in one line, with the dollar legs grouped:
 * ["Long Gold 60%", "Short USD 40% (vs EUR, GBP, JPY)"].
 */
export function basketSummary(legs: Leg[]): string[] {
  const dollar = legs.filter((leg) => usdDirection(leg) !== undefined)
  const directions = new Set(dollar.map(usdDirection))
  const grouped = dollar.length > 1 && directions.size === 1
  const parts = legs
    .filter((leg) => !grouped || usdDirection(leg) === undefined)
    .map((leg) => `${legPosition(leg)} ${formatWeight(leg.weight)}`)
  if (grouped) {
    const total = dollar.reduce((sum, leg) => sum + Math.abs(leg.weight), 0)
    const currencies = dollar.map((leg) => MARKETS[leg.market].usd?.currency).join(", ")
    parts.push(`${[...directions][0] === 1 ? "Long" : "Short"} USD ${formatWeight(total)} (vs ${currencies})`)
  }
  return parts
}

/**
 * Funding read as betting odds. The side that pays funding backs the view the crowd already holds:
 * the favorite. Its rival earns about the same rate: the underdog, paid to disagree.
 */
export type Odds = { role: "Favorite" | "Underdog" | "Even"; funding: string; tone: "down" | "up" | "neutral" }

/** The odds for a token that earns `perWeek` of its value a week in funding (negative: it pays). */
export function fundingOdds(perWeek: number): Odds {
  const rate = formatPercent(Math.abs(perWeek))
  if (rate === formatPercent(0)) return { role: "Even", funding: "no funding", tone: "neutral" }
  if (perWeek < 0) return { role: "Favorite", funding: `pays ${rate} a week`, tone: "down" }
  return { role: "Underdog", funding: `earns ${rate} a week`, tone: "up" }
}
