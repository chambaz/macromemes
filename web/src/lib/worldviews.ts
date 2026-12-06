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
  | "BABA"
  | "BTC"
  | "ETH"
  | "SOL"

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
  BABA: { name: "Alibaba", reference: "BABA" },
  BTC: { name: "Bitcoin", reference: "BTC-USD" },
  ETH: { name: "Ether", reference: "ETH-USD" },
  SOL: { name: "Solana", reference: "SOL-USD" },
}

/** A basket leg: a signed share of the basket. Positive is long, negative is short. */
export type Leg = { market: MarketSymbol; weight: number }

/** Each pair has an A side and a B side, and each side has its color. */
export type Tone = "a" | "b"

export type Worldview = {
  /** URL slug, and the program's seed for the worldview. */
  symbol: string
  /** Ticker in wallets: the symbol, or a shorter one where it exceeds Metaplex's 10 characters. */
  ticker: string
  name: string
  /** Its emoji, the face of its coin logo in wallets. */
  emoji: string
  thesis: string
  /** What the token tracks, completing "Tracks …". */
  tracks: string
  tone: Tone
  rival: string
  legs: Leg[]
  /**
   * Smallest mint, in USDC. Each leg's order rounds down to whole lots, so this is set per pair
   * high enough that every leg lands within about 10% of its weight (10 lots of its coarsest leg).
   */
  minMint: number
}

export type Pair = { axis: string; question: string; tokens: [Worldview, Worldview] }

type Side = Omit<Worldview, "rival" | "legs" | "tone" | "minMint" | "ticker"> & { ticker?: string }

function rivals(axis: string, question: string, minMint: number, first: Side & { legs: Leg[] }, second: Side): Pair {
  return {
    axis,
    question,
    tokens: [
      { ...first, ticker: first.ticker ?? first.symbol, tone: "a", rival: second.symbol, minMint },
      {
        ...second,
        ticker: second.ticker ?? second.symbol,
        tone: "b",
        rival: first.symbol,
        minMint,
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
    40,
    {
      symbol: "BRRR",
      name: "BRRR",
      emoji: "🖨️",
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
      emoji: "🦅",
      thesis: "The Fed defends the dollar.",
      tracks: "rising real yields and a stronger dollar.",
    },
  ),
  rivals(
    "Inflation",
    "Will inflation come back down?",
    80,
    {
      symbol: "STICKY",
      name: "Sticky",
      emoji: "🍯",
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
      emoji: "⏳",
      thesis: "It's transitory.",
      tracks: "falling 5-year breakeven inflation.",
    },
  ),
  rivals(
    "AI",
    "Is AI a bubble?",
    50,
    {
      symbol: "BUBBLE",
      name: "Bubble",
      emoji: "🫧",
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
      emoji: "💥",
      thesis: "The AI trade unwinds.",
      tracks: "AI build-out stocks falling behind the rest of the market.",
    },
  ),
  rivals(
    "Store of value",
    "What holds value when money doesn't?",
    60,
    {
      symbol: "DIGITALGOLD",
      ticker: "DIGIGLD",
      name: "Digital Gold",
      emoji: "🪙",
      thesis: "Bitcoin is the new gold.",
      tracks: "Bitcoin beating gold and silver.",
      legs: [
        { market: "BTC", weight: 0.5 },
        { market: "GOLD", weight: -0.35 },
        { market: "SILVER", weight: -0.15 },
      ],
    },
    {
      symbol: "BOOMERROCK",
      name: "Boomer Rock",
      emoji: "🗿",
      thesis: "Gold has been money for 5,000 years.",
      tracks: "gold and silver beating Bitcoin.",
    },
  ),
  rivals(
    "World order",
    "Does America stay on top?",
    10,
    {
      symbol: "USA",
      name: "USA",
      emoji: "🇺🇸",
      thesis: "America stays on top.",
      tracks: "US stocks and the dollar beating China and the rest of the world.",
      legs: [
        { market: "SPY", weight: 0.4 },
        { market: "EURUSD", weight: -0.1 },
        { market: "GBPUSD", weight: -0.1 },
        { market: "USDJPY", weight: 0.1 },
        { market: "BABA", weight: -0.3 },
      ],
    },
    {
      symbol: "SELLAMERICA",
      ticker: "SELLUSA",
      name: "Sell America",
      emoji: "🌍",
      thesis: "The world moves on from America.",
      tracks: "China and the rest of the world beating US stocks and the dollar.",
    },
  ),
  rivals(
    "Crypto",
    "Does Bitcoin keep winning?",
    50,
    {
      symbol: "ALTSEASON",
      name: "Altseason",
      emoji: "🚀",
      thesis: "The rest of crypto catches up.",
      tracks: "Solana and Ether beating Bitcoin.",
      legs: [
        { market: "SOL", weight: 0.35 },
        { market: "ETH", weight: 0.15 },
        { market: "BTC", weight: -0.5 },
      ],
    },
    {
      symbol: "BTCMAXI",
      name: "BTC Maxi",
      emoji: "👑",
      thesis: "There is only Bitcoin.",
      tracks: "Bitcoin beating Solana and Ether.",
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
