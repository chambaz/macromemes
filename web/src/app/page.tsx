import { PairVersus } from "@/components/pair-versus"
import { loadFunding } from "@/lib/funding"
import { loadTokenHistories } from "@/lib/history"
import { PAIRS } from "@/lib/worldviews"

export default async function Home() {
  const [histories, funding] = await Promise.all([loadTokenHistories(), loadFunding()])
  return (
    <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6 sm:py-20">
      <div className="max-w-3xl">
        <p className="font-mono text-sm tracking-wide text-muted-foreground uppercase">Three macro bets. Six tokens.</p>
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
          <PairVersus key={pair.axis} pair={pair} histories={histories} funding={funding} />
        ))}
      </div>

      <p className="mt-6 max-w-prose text-sm text-pretty text-muted-foreground">
        All moves are at 2x. 24h is live from Phoenix; 7 days and 1 month come from the reference prices the perps track,
        before funding. Rivals move exactly opposite each day, but daily moves compound, so over weeks their results
        differ.
        Funding is the average a week over the last 7 days on Phoenix: when one rival pays, the other earns the same.
      </p>
    </div>
  )
}
