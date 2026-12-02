import { MARKETS, type Leg, type Side } from "@/lib/worldviews"

/** Text color of each side of a pair. */
export const SIDE_TEXT: Record<Side, string> = { easy: "text-easy", hard: "text-hard" }

/** For example "Long Gold 80%". */
export function legLabel(leg: Leg) {
  return `${leg.weight > 0 ? "Long" : "Short"} ${MARKETS[leg.market].name} ${Math.round(Math.abs(leg.weight) * 100)}%`
}
