import Link from "next/link"
import { DayMove, FundingRate } from "@/components/live-stats"
import { Sparkline } from "@/components/sparkline"
import { backtest } from "@/lib/backtests"
import { formatChange } from "@/lib/format"
import { legLabel, SIDE_TEXT } from "@/lib/sides"
import { cn } from "@/lib/utils"
import type { Pair, Worldview } from "@/lib/worldviews"

export function PairVersus({ pair }: { pair: Pair }) {
  const [first, second] = pair.tokens
  return (
    <section aria-labelledby={`pair-${first.symbol}`} className="rounded-2xl bg-card inset-ring inset-ring-white/5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-border px-5 py-4 sm:px-6">
        <h2 id={`pair-${first.symbol}`} className="font-mono text-sm tracking-wide text-muted-foreground uppercase">
          {pair.axis}
        </h2>
        <p className="text-base text-muted-foreground sm:text-sm">{pair.question}</p>
      </div>
      <div className="relative grid md:grid-cols-2">
        <TokenSide worldview={first} />
        <div
          aria-hidden="true"
          className="absolute top-1/2 left-1/2 hidden size-11 -translate-1/2 place-items-center rounded-full bg-background font-display text-xs font-semibold text-muted-foreground ring-1 ring-border md:grid"
        >
          VS
        </div>
        <TokenSide worldview={second} className="border-t border-border md:border-t-0 md:border-l" />
      </div>
    </section>
  )
}

function TokenSide({ worldview, className }: { worldview: Worldview; className?: string }) {
  const history = backtest(worldview.symbol)
  return (
    <Link
      href={`/${worldview.symbol.toLowerCase()}`}
      className={cn("group flex flex-col gap-6 p-5 transition-colors hover:bg-white/2.5 sm:p-6", className)}
    >
      <div>
        <h3 className={cn("font-display text-4xl font-semibold tracking-tight uppercase sm:text-5xl", SIDE_TEXT[worldview.side])}>
          {worldview.name}
        </h3>
        <p className="mt-2 text-lg font-medium text-pretty">{worldview.thesis}</p>
        <p className="mt-1 text-base text-muted-foreground sm:text-sm">{worldview.legs.map(legLabel).join(" · ")}</p>
      </div>
      <dl className="mt-auto grid grid-cols-3 gap-4 text-sm">
        <div>
          <dt className="text-muted-foreground">24h</dt>
          <dd className="mt-1 text-base">
            <DayMove symbol={worldview.symbol} />
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Funding / yr</dt>
          <dd className="mt-1 text-base">
            <FundingRate symbol={worldview.symbol} />
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Since 2015</dt>
          <dd className="mt-1 flex items-center gap-2 text-base">
            <span className="font-mono tabular-nums">{formatChange(history.total, 0)}</span>
            <Sparkline values={history.points.map(([, value]) => value)} className={cn("h-5 w-12 shrink-0", SIDE_TEXT[worldview.side])} />
          </dd>
        </div>
      </dl>
    </Link>
  )
}
