/** Every worldview token holds its basket at this leverage. */
export const LEVERAGE = 2

/** A Phoenix perp market that a basket trades. */
export type MarketSymbol = "GOLD" | "EURUSD" | "TLT" | "WTIOIL"

export const MARKETS: Record<MarketSymbol, { name: string; note?: string }> = {
  GOLD: { name: "Gold" },
  EURUSD: { name: "EUR/USD", note: "Short EUR/USD is long the dollar." },
  TLT: { name: "Treasury bonds (TLT)", note: "TLT falls when long-term yields rise." },
  WTIOIL: { name: "WTI crude oil" },
}

/** A basket leg: a signed share of the basket. Positive is long, negative is short. */
export type Leg = { market: MarketSymbol; weight: number }

/** Each pair has an easy-money side and a hard-money side, and each side has its color. */
export type Side = "easy" | "hard"

export type Worldview = {
  /** URL slug and share-token ticker. */
  symbol: string
  name: string
  thesis: string
  /** What the token tracks when it works. */
  tracks: string
  side: Side
  rival: string
  legs: Leg[]
}

export type Pair = { axis: string; question: string; tokens: [Worldview, Worldview] }

function rivals(
  axis: string,
  question: string,
  first: Omit<Worldview, "rival">,
  second: Omit<Worldview, "rival" | "legs">,
): Pair {
  return {
    axis,
    question,
    tokens: [
      { ...first, rival: second.symbol },
      {
        ...second,
        rival: first.symbol,
        legs: first.legs.map((leg) => ({ ...leg, weight: -leg.weight })),
      },
    ],
  }
}

export const PAIRS: Pair[] = [
  rivals(
    "Debasement",
    "Will the dollar hold its value?",
    {
      symbol: "BRRR",
      name: "BRRR",
      thesis: "They'll keep printing.",
      tracks: "Falling real yields and a weaker dollar.",
      side: "easy",
      legs: [
        { market: "GOLD", weight: 0.8 },
        { market: "EURUSD", weight: 0.2 },
      ],
    },
    {
      symbol: "HAWK",
      name: "HAWK",
      thesis: "The Fed defends the dollar.",
      tracks: "Rising real yields and a stronger dollar.",
      side: "hard",
    },
  ),
  rivals(
    "Rates",
    "Will the Fed cut?",
    {
      symbol: "HFL",
      name: "Higher for Longer",
      thesis: "The Fed keeps rates high.",
      tracks: "A rising 2-year Treasury yield.",
      side: "hard",
      legs: [
        { market: "TLT", weight: -0.6 },
        { market: "EURUSD", weight: -0.4 },
      ],
    },
    {
      symbol: "PIVOT",
      name: "Pivot",
      thesis: "The Fed cuts.",
      tracks: "A falling 2-year Treasury yield.",
      side: "easy",
    },
  ),
  rivals(
    "Inflation",
    "Will inflation come back down?",
    {
      symbol: "STICKY",
      name: "Sticky",
      thesis: "Inflation won't go away.",
      tracks: "Rising 5-year breakeven inflation.",
      side: "easy",
      legs: [
        { market: "WTIOIL", weight: 0.25 },
        { market: "TLT", weight: -0.75 },
      ],
    },
    {
      symbol: "TRANSITORY",
      name: "Transitory",
      thesis: "It's transitory.",
      tracks: "Falling 5-year breakeven inflation.",
      side: "hard",
    },
  ),
]

export const WORLDVIEWS: Worldview[] = PAIRS.flatMap((pair) => pair.tokens)

export function findWorldview(symbol: string): Worldview | undefined {
  return WORLDVIEWS.find((worldview) => worldview.symbol.toLowerCase() === symbol.toLowerCase())
}

export function findPair(symbol: string): Pair | undefined {
  return PAIRS.find((pair) => pair.tokens.some((token) => token.symbol === symbol))
}
