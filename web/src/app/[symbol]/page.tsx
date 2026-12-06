import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react"
import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"
import { BasketTable } from "@/components/basket-table"
import { DayMove, MarketActivity } from "@/components/live-stats"
import { PerformanceChart } from "@/components/performance-chart"
import { Signed } from "@/components/signed"
import { TimeAgo } from "@/components/time-ago"
import { TradePanel } from "@/components/trade-panel"
import { fundingPerWeek } from "@/lib/basket"
import { loadFunding } from "@/lib/funding"
import { loadHistories, type Histories } from "@/lib/history"
import { fundingOdds, TONE_TEXT } from "@/lib/labels"
import { loadOnchain, type WorldviewOnchain } from "@/lib/onchain"
import { change, type TokenHistory } from "@/lib/performance"
import { cn } from "@/lib/utils"
import { findPair, findWorldview, LEVERAGE, MARKETS, WORLDVIEWS, type Worldview } from "@/lib/worldviews"

// Every worldview is prerendered; any other path is a 404, so blocking costs nothing.
export const instant = false

export function generateStaticParams() {
  return WORLDVIEWS.map((worldview) => ({ symbol: worldview.symbol.toLowerCase() }))
}

export async function generateMetadata({ params }: PageProps<"/[symbol]">): Promise<Metadata> {
  const worldview = findWorldview((await params).symbol)
  return worldview ? { title: worldview.name, description: `${worldview.thesis} Tracks ${worldview.tracks}` } : {}
}

export default async function WorldviewPage({ params }: PageProps<"/[symbol]">) {
  const worldview = findWorldview((await params).symbol)
  const pair = worldview && findPair(worldview.symbol)
  const rival = worldview && findWorldview(worldview.rival)
  if (!worldview || !pair || !rival) notFound()

  const [histories, funding, onchain] = await Promise.all([loadHistories(), loadFunding(), loadOnchain()])
  const live = onchain?.[worldview.symbol]
  // On chain: live, not initialized yet, or unknown because Solana could not be read.
  const chain = !onchain ? "unknown" : live ? "live" : "new"
  const daily = histories.daily?.[worldview.symbol]
  const hourly = histories.hourly?.[worldview.symbol]

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-12">
      <Link href="/" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeftIcon className="size-4" />
        All worldviews
      </Link>

      <div className="mt-8 flex flex-col gap-x-6 gap-y-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="font-mono text-sm tracking-wide text-muted-foreground uppercase">
            {pair.axis} · {LEVERAGE}x
          </p>
          <h1 className={cn("mt-3 font-display text-5xl font-semibold tracking-tight uppercase sm:text-7xl", TONE_TEXT[worldview.tone])}>
            {worldview.name}
          </h1>
          <p className="mt-3 text-xl font-medium text-pretty sm:text-2xl">{worldview.thesis}</p>
          <p className="mt-1 text-base text-muted-foreground">Tracks {worldview.tracks}</p>
        </div>
        <Link
          href={`/${rival.symbol.toLowerCase()}`}
          className="group inline-flex items-center gap-2 self-start text-sm text-muted-foreground hover:text-foreground sm:self-auto"
        >
          Rival:
          <span className={cn("font-display font-semibold uppercase", TONE_TEXT[rival.tone])}>{rival.name}</span>
          <ArrowRightIcon className="size-4 transition-transform group-hover:translate-x-0.5" />
        </Link>
      </div>

      <dl className="mt-10 grid grid-cols-2 gap-6 border-y border-border py-6 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="24h">
          <DayMove legs={worldview.legs} />
        </Stat>
        <Stat label="7 days">
          <Signed value={hourly && change(hourly.points, 7)} />
        </Stat>
        <Stat label="30 days">
          <Signed value={daily && change(daily.points, 30)} />
        </Stat>
        <Stat label="Odds">
          <OddsStat funding={fundingPerWeek(worldview.legs, funding)} />
        </Stat>
        <Stat label="Perps open interest">
          <MarketActivity legs={worldview.legs} metric="openInterest" />
        </Stat>
        <Stat label="Perps volume 24h">
          <MarketActivity legs={worldview.legs} metric="dayVolume" />
        </Stat>
      </dl>

      <div className="mt-10 grid grid-cols-1 gap-12 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <aside className="lg:sticky lg:top-6 lg:col-start-2 lg:row-start-1 lg:self-start">
          <TradePanel symbol={worldview.symbol} navPerShare={live?.navPerShare} chain={chain} paused={live?.paused} />
        </aside>
        <div className="flex flex-col gap-12 lg:col-start-1 lg:row-start-1">
          <section aria-labelledby="performance">
            <h2 id="performance" className="text-lg font-semibold">Performance</h2>
            <p className="mt-1 max-w-prose text-base text-pretty text-muted-foreground sm:text-sm">
              At {LEVERAGE}x, before funding and fees. 24 hours and 7 days come from Phoenix&apos;s hourly marks; 30 days
              from the reference prices the perps track. <LateLegs worldview={worldview} history={daily} />
            </p>
            <div className="mt-6">
              <PerformanceChart
                token={series(worldview, histories)}
                rival={series(rival, histories)}
              />
            </div>
          </section>

          <section aria-labelledby="basket">
            <h2 id="basket" className="text-lg font-semibold">Basket</h2>
            <p className="mt-1 max-w-prose text-base text-pretty text-muted-foreground sm:text-sm">
              Fixed weights, held on Phoenix at {LEVERAGE}x by the program. Funding is what each leg earns or costs the
              token a week, at the 7-day average. It sets the odds: the side that pays is the favorite, backing what the
              crowd already holds; its rival is the underdog, paid to disagree.{" "}
              <Link href="/how-it-works" className="text-foreground underline underline-offset-4 hover:no-underline">
                How it works
              </Link>
            </p>
            <div className="mt-4">
              <BasketTable legs={worldview.legs} funding={funding} />
            </div>
            <Keeper live={live} />
          </section>

        </div>
      </div>
    </div>
  )
}

function series(worldview: Worldview, histories: Histories) {
  return {
    symbol: worldview.symbol,
    name: worldview.name,
    tone: worldview.tone,
    hourly: histories.hourly?.[worldview.symbol]?.points,
    daily: histories.daily?.[worldview.symbol]?.points,
  }
}

/** Says when the history uses another leg's moves because a leg had not listed yet. */
function LateLegs({ worldview, history }: { worldview: Worldview; history?: TokenHistory }) {
  if (!history?.lateLegs.length) return null
  return history.lateLegs.map(({ market, from }) => {
    const leg = worldview.legs.find((candidate) => candidate.market === market)
    const side = leg && leg.weight > 0 ? "long" : "short"
    const date = new Date(from).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    return (
      <span key={market}>
        {MARKETS[market].name} listed on {date}; before that, its weight is spread over the other {side} legs.{" "}
      </span>
    )
  })
}

/** Favorite or underdog, from the funding the token pays or earns. */
function OddsStat({ funding }: { funding: number | undefined }) {
  if (funding === undefined) return <span className="text-muted-foreground">–</span>
  const odds = fundingOdds(funding)
  return (
    <>
      <span className={cn(odds.tone === "down" && "text-down", odds.tone === "up" && "text-up")}>{odds.role}</span>
      <span className="mt-0.5 block font-mono text-sm text-muted-foreground tabular-nums">{odds.funding}</span>
    </>
  )
}

/** When the keeper last traded the basket back to its weights. */
function Keeper({ live }: { live?: WorldviewOnchain }) {
  return (
    <p className="mt-4 max-w-prose text-base text-pretty text-muted-foreground sm:text-sm">
      A keeper checks the basket every 15 minutes and, when a leg drifts more than 10%, trades it back to its weights (when the order book lets it fill).{" "}
      <span className="text-foreground">
        {!live ? (
          "Not live yet."
        ) : live.lastRebalancedAt ? (
          <>
            Last rebalance: <TimeAgo seconds={live.lastRebalancedAt} />.
          </>
        ) : (
          "No rebalance yet: nothing has drifted that far."
        )}
      </span>
    </p>
  )
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-2xl">{children}</dd>
    </div>
  )
}
