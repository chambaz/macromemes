/** Every worldview token holds its basket at this leverage. */
export const LEVERAGE = 2

/** A Phoenix perp market that a basket trades. */
export type MarketSymbol =
  | "GOLD"
  | "SILVER"
  | "WTIOIL"
  | "EURUSD"
  | "GBPUSD"
  | "USDJPY"
  | "NVDA"
  | "TSM"
  | "MU"
  | "ANT"
  | "SPY"
  | "QQQ"

export type Market = {
  name: string
  /** Yahoo Finance ticker of the reference price the perp tracks. */
  reference: string
  /** For a dollar pair: the other currency, and whether a long position is long the dollar. */
  usd?: { currency: string; longIsLongUsd: boolean }
}

export const MARKETS: Record<MarketSymbol, Market> = {
  GOLD: { name: "Gold", reference: "GC=F" },
  SILVER: { name: "Silver", reference: "SI=F" },
  WTIOIL: { name: "WTI crude oil", reference: "CL=F" },
  EURUSD: { name: "EUR/USD", reference: "EURUSD=X", usd: { currency: "EUR", longIsLongUsd: false } },
  GBPUSD: { name: "GBP/USD", reference: "GBPUSD=X", usd: { currency: "GBP", longIsLongUsd: false } },
  USDJPY: { name: "USD/JPY", reference: "JPY=X", usd: { currency: "JPY", longIsLongUsd: true } },
  NVDA: { name: "NVIDIA", reference: "NVDA" },
  TSM: { name: "TSMC", reference: "TSM" },
  MU: { name: "Micron", reference: "MU" },
  ANT: { name: "Anthropic", reference: "ANT" },
  SPY: { name: "S&P 500 (SPY)", reference: "SPY" },
  QQQ: { name: "Nasdaq 100 (QQQ)", reference: "QQQ" },
}

/** A basket leg: a signed share of the basket. Positive is long, negative is short. */
export type Leg = { market: MarketSymbol; weight: number }

/** Each pair has an A side and a B side, and each side has its color. */
export type Tone = "a" | "b"

export type Worldview = {
  /** URL slug and share-token ticker. */
  symbol: string
  name: string
  thesis: string
  /** What the token tracks, completing "Tracks …". */
  tracks: string
  tone: Tone
  rival: string
  legs: Leg[]
}

export type Pair = { axis: string; question: string; tokens: [Worldview, Worldview] }

type Side = Omit<Worldview, "rival" | "legs" | "tone">

function rivals(axis: string, question: string, first: Side & { legs: Leg[] }, second: Side): Pair {
  return {
    axis,
    question,
    tokens: [
      { ...first, tone: "a", rival: second.symbol },
      {
        ...second,
        tone: "b",
        rival: first.symbol,
        legs: first.legs.map((leg) => ({ ...leg, weight: -leg.weight })),
      },
    ],
  }
}

// Weights are whole basis points, as the program stores them, and their sizes add up to 1.
export const PAIRS: Pair[] = [
  rivals(
    "Debasement",
    "Will the dollar hold its value?",
    {
      symbol: "BRRR",
      name: "BRRR",
      thesis: "They'll keep printing.",
      tracks: "falling real yields and a weaker dollar.",
      legs: [
        { market: "GOLD", weight: 0.6 },
        { market: "EURUSD", weight: 0.1334 },
        { market: "GBPUSD", weight: 0.1333 },
        { market: "USDJPY", weight: -0.1333 },
      ],
    },
    {
      symbol: "HAWK",
      name: "HAWK",
      thesis: "The Fed defends the dollar.",
      tracks: "rising real yields and a stronger dollar.",
    },
  ),
  rivals(
    "Inflation",
    "Will inflation come back down?",
    {
      symbol: "STICKY",
      name: "Sticky",
      thesis: "Inflation won't go away.",
      tracks: "rising 5-year breakeven inflation.",
      legs: [
        { market: "WTIOIL", weight: 0.4 },
        { market: "GOLD", weight: 0.25 },
        { market: "SILVER", weight: 0.15 },
        { market: "QQQ", weight: -0.2 },
      ],
    },
    {
      symbol: "TRANSITORY",
      name: "Transitory",
      thesis: "It's transitory.",
      tracks: "falling 5-year breakeven inflation.",
    },
  ),
  rivals(
    "AI",
    "Is AI a bubble?",
    {
      symbol: "BUBBLE",
      name: "Bubble",
      thesis: "The AI build-out keeps going.",
      tracks: "AI build-out stocks beating the rest of the market.",
      legs: [
        { market: "NVDA", weight: 0.3 },
        { market: "TSM", weight: 0.15 },
        { market: "MU", weight: 0.15 },
        { market: "ANT", weight: 0.15 },
        { market: "SPY", weight: -0.25 },
      ],
    },
    {
      symbol: "POP",
      name: "Pop",
      thesis: "The AI trade unwinds.",
      tracks: "AI build-out stocks falling behind the rest of the market.",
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
