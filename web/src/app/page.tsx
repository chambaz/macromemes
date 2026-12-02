import { PairVersus } from "@/components/pair-versus"
import { BACKTEST_NOTE } from "@/lib/backtests"
import { PAIRS } from "@/lib/worldviews"

export default function Home() {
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
          <PairVersus key={pair.axis} pair={pair} />
        ))}
      </div>

      <p className="mt-6 max-w-prose text-sm text-pretty text-muted-foreground">
        24h and funding are live from Phoenix, at 2x. Funding is what the token earns or pays a year at the current rate;
        rivals hold opposite positions, so when one pays, the other earns the same rate. {BACKTEST_NOTE}
      </p>
    </div>
  )
}
