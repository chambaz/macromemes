import Link from "next/link"
import { DayMove } from "@/components/live-stats"
import { OddsBadge } from "@/components/odds-badge"
import { Signed } from "@/components/signed"
import { Sparkline } from "@/components/sparkline"
import { fundingPerWeek } from "@/lib/basket"
import { formatPercent } from "@/lib/format"
import type { Histories } from "@/lib/history"
import { basketSummary, TONE_BG, TONE_TEXT } from "@/lib/labels"
import type { WorldviewOnchain } from "@/lib/onchain"
import { change, lastDays, type TokenHistory } from "@/lib/performance"
import type { FundingMap } from "@/lib/phoenix"
import { cn } from "@/lib/utils"
import type { Pair, Worldview } from "@/lib/worldviews"

type Data = { histories: Histories; funding?: FundingMap; onchain: Record<string, WorldviewOnchain> | undefined }

export function PairVersus({ pair, histories, funding, onchain }: { pair: Pair } & Data) {
  const [first, second] = pair.tokens
  const side = (worldview: Worldview) => ({
    worldview,
    daily: histories.daily?.[worldview.symbol],
    hourly: histories.hourly?.[worldview.symbol],
    funding,
    openingSoon: onchain?.[worldview.symbol]?.depositCap === 0,
  })
  return (
    <section aria-labelledby={`pair-${first.symbol}`} className="rounded-2xl bg-card inset-ring inset-ring-white/5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-border px-5 py-4 sm:px-6">
        <h2 id={`pair-${first.symbol}`} className="font-mono text-sm tracking-wide text-muted-foreground uppercase">
          {pair.axis}
        </h2>
        <p className="text-base text-muted-foreground sm:text-sm">{pair.question}</p>
      </div>
      <MoneySplit first={first} second={second} onchain={onchain} />
      <div className="relative grid md:grid-cols-2">
        <TokenSide {...side(first)} />
        <div
          aria-hidden="true"
          className="absolute top-1/2 left-1/2 hidden size-11 -translate-1/2 place-items-center rounded-full bg-background font-display text-xs font-semibold text-muted-foreground ring-1 ring-border md:grid"
        >
          VS
        </div>
        <TokenSide {...side(second)} className="border-t border-border md:border-t-0 md:border-l" />
      </div>
    </section>
  )
}

/** How holders' money in a pair splits between its two sides: a live poll on the question. */
function MoneySplit({ first, second, onchain }: { first: Worldview; second: Worldview; onchain: Data["onchain"] }) {
  // Holders' money only: the dead shares locked by each first mint are no one's vote.
  const a = onchain?.[first.symbol]?.heldValue
  const b = onchain?.[second.symbol]?.heldValue
  // An unknown value is not zero: show the split only when both sides are known.
  if (a === undefined || b === undefined || a + b <= 0) return null
  const share = a / (a + b)
  return (
    <div className="border-b border-border px-5 py-3 sm:px-6">
      <div className="flex justify-between font-mono text-sm tabular-nums">
        <span className={TONE_TEXT[first.tone]}>
          {first.name} {formatPercent(share, 0)}
        </span>
        <span className="text-muted-foreground">of the money</span>
        <span className={TONE_TEXT[second.tone]}>
          {formatPercent(1 - share, 0)} {second.name}
        </span>
      </div>
      <div className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div className={TONE_BG[first.tone]} style={{ width: `${share * 100}%` }} />
        <div className={cn("flex-1", TONE_BG[second.tone])} />
      </div>
    </div>
  )
}

function TokenSide({
  worldview,
  daily,
  hourly,
  funding,
  openingSoon,
  className,
}: {
  worldview: Worldview
  daily?: TokenHistory
  hourly?: TokenHistory
  funding?: FundingMap
  /** Initialized on chain but not open to deposits yet. */
  openingSoon: boolean
  className?: string
}) {
  // The last 7 days, as the 7-day figure beside it: every 4th hourly mark (and the latest), which
  // keeps the shape without drawing 168 points in a small space.
  const week = hourly && lastDays(hourly.points, 7)
  const recent = week?.filter((_, i) => i % 4 === 0 || i === week.length - 1)
  return (
    <Link
      href={`/${worldview.symbol.toLowerCase()}`}
      className={cn("group flex flex-col gap-6 p-5 transition-colors hover:bg-white/2.5 sm:p-6", className)}
    >
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <OddsBadge funding={fundingPerWeek(worldview.legs, funding)} />
          {openingSoon && <span className="font-mono text-sm text-muted-foreground sm:text-xs">Opening soon</span>}
        </div>
        <h3 className={cn("mt-3 font-display text-4xl font-semibold tracking-tight uppercase sm:text-5xl", TONE_TEXT[worldview.tone])}>
          {worldview.name}
        </h3>
        <p className="mt-2 text-lg font-medium text-pretty">{worldview.thesis}</p>
        <p className="mt-1 text-base text-muted-foreground sm:text-sm">{basketSummary(worldview.legs).join(" · ")}</p>
      </div>
      <div className="mt-auto flex items-end gap-6">
        <dl className="grid flex-1 grid-cols-3 gap-4 text-sm">
          <Stat label="24h">
            <DayMove legs={worldview.legs} />
          </Stat>
          <Stat label="7 days">
            <Signed value={hourly && change(hourly.points, 7)} />
          </Stat>
          <Stat label="30 days">
            <Signed value={daily && change(daily.points, 30)} />
          </Stat>
        </dl>
        {recent && recent.length > 1 && (
          <Sparkline
            values={recent.map(([, value]) => value)}
            className={cn("hidden h-10 w-24 shrink-0 sm:block", TONE_TEXT[worldview.tone])}
          />
        )}
      </div>
    </Link>
  )
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="whitespace-nowrap text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-base">{children}</dd>
    </div>
  )
}

