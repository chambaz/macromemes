import { PairVersus } from "@/components/pair-versus"
import { loadFunding } from "@/lib/funding"
import { loadHistories } from "@/lib/history"
import { loadOnchain } from "@/lib/onchain"
import { PAIRS } from "@/lib/worldviews"

// The page is prerendered from cached data and refreshed in the background, so blocking costs nothing.
export const instant = false

export default async function Home() {
  const [histories, funding, onchain] = await Promise.all([loadHistories(), loadFunding(), loadOnchain()])
  return (
    <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 sm:py-20">
      <div className="max-w-3xl">
        <p className="font-mono text-sm tracking-wide text-muted-foreground uppercase">Six macro bets. Twelve tokens.</p>
        <h1 className="mt-4 font-display text-5xl font-semibold tracking-tight text-balance uppercase sm:text-7xl">
          Pick a side.
        </h1>
        <p className="mt-6 max-w-[60ch] text-lg text-pretty text-muted-foreground">
          Hold a macro view, long or short, in one token. Each token is a fixed basket of Phoenix perps at 2x, held by a
          Solana program. No perp account and no margin to manage. Rivals hold exactly opposite baskets.
        </p>
      </div>

      <div className="mt-12 flex flex-col gap-6 sm:mt-16">
        {PAIRS.map((pair) => (
          <PairVersus key={pair.axis} pair={pair} histories={histories} funding={funding} onchain={onchain} />
        ))}
      </div>
    </div>
  )
}
