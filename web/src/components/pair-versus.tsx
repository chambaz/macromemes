import Link from "next/link"
import { DayMove } from "@/components/live-stats"
import { Signed } from "@/components/signed"
import { Sparkline } from "@/components/sparkline"
import { fundingPerWeek } from "@/lib/basket"
import { basketSummary, TONE_TEXT } from "@/lib/labels"
import { formatPercent } from "@/lib/format"
import type { Histories } from "@/lib/history"
import { change, lastDays, type TokenHistory } from "@/lib/performance"
import type { FundingMap } from "@/lib/phoenix"
import { cn } from "@/lib/utils"
import type { Pair, Worldview } from "@/lib/worldviews"

export function PairVersus({ pair, histories, funding }: { pair: Pair; histories: Histories; funding?: FundingMap }) {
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
        <TokenSide worldview={first} daily={histories.daily?.[first.symbol]} hourly={histories.hourly?.[first.symbol]} funding={funding} />
        <div
          aria-hidden="true"
          className="absolute top-1/2 left-1/2 hidden size-11 -translate-1/2 place-items-center rounded-full bg-background font-display text-xs font-semibold text-muted-foreground ring-1 ring-border md:grid"
        >
          VS
        </div>
        <TokenSide
          worldview={second}
          daily={histories.daily?.[second.symbol]}
          hourly={histories.hourly?.[second.symbol]}
          funding={funding}
          className="border-t border-border md:border-t-0 md:border-l"
        />
      </div>
    </section>
  )
}

function TokenSide({
  worldview,
  daily,
  hourly,
  funding,
  className,
}: {
  worldview: Worldview
  daily?: TokenHistory
  hourly?: TokenHistory
  funding?: FundingMap
  className?: string
}) {
  const recent = daily && lastDays(daily.points, 30)
  return (
    <Link
      href={`/${worldview.symbol.toLowerCase()}`}
      className={cn("group flex flex-col gap-6 p-5 transition-colors hover:bg-white/2.5 sm:p-6", className)}
    >
      <div>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <h3 className={cn("font-display text-4xl font-semibold tracking-tight uppercase sm:text-5xl", TONE_TEXT[worldview.tone])}>
            {worldview.name}
          </h3>
          <FundingBadge value={fundingPerWeek(worldview.legs, funding)} />
        </div>
        <p className="mt-2 text-lg font-medium text-pretty">{worldview.thesis}</p>
        <p className="mt-1 text-base text-muted-foreground sm:text-sm">{basketSummary(worldview.legs).join(" · ")}</p>
      </div>
      <div className="mt-auto flex items-end gap-6">
        <dl className="grid flex-1 grid-cols-3 gap-4 text-sm">
          <div>
            <dt className="text-muted-foreground">24h</dt>
            <dd className="mt-1 text-base">
              <DayMove legs={worldview.legs} />
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">7 days</dt>
            <dd className="mt-1 text-base">
              <Signed value={hourly && change(hourly.points, 7)} />
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">30 days</dt>
            <dd className="mt-1 text-base">
              <Signed value={daily && change(daily.points, 30)} />
            </dd>
          </div>
        </dl>
        {recent && recent.length > 1 && (
          <Sparkline
            values={recent.map(([, value]) => value)}
            className={cn("h-10 w-16 shrink-0 sm:w-28", TONE_TEXT[worldview.tone])}
          />
        )}
      </div>
    </Link>
  )
}

/** What the token earns or pays in funding a week, at the 7-day average. */
function FundingBadge({ value }: { value: number | undefined }) {
  if (value === undefined) return null
  const earns = value >= 0
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-2.5 py-1 font-mono text-sm tabular-nums ring-1 ring-inset sm:text-xs",
        earns ? "bg-up/10 text-up ring-up/20" : "bg-down/10 text-down ring-down/20",
      )}
    >
      {earns ? "Earns" : "Pays"} {formatPercent(Math.abs(value))} / week
    </span>
  )
}
