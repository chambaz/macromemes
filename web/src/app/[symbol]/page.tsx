import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react"
import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"
import { BasketTable } from "@/components/basket-table"
import { DayMove } from "@/components/live-stats"
import { PerformanceChart } from "@/components/performance-chart"
import { Signed } from "@/components/signed"
import { TradePanel } from "@/components/trade-panel"
import { fundingPerWeek } from "@/lib/basket"
import { loadFunding } from "@/lib/funding"
import { loadTokenHistories } from "@/lib/history"
import { TONE_TEXT } from "@/lib/labels"
import { change, thin, type TokenHistory } from "@/lib/performance"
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

  const [histories, funding] = await Promise.all([loadTokenHistories(), loadFunding()])
  const history = histories?.[worldview.symbol]
  const rivalHistory = histories?.[rival.symbol]

  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-12">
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

      <dl className="mt-10 grid grid-cols-2 gap-y-6 border-y border-border py-6 sm:grid-cols-4">
        <Stat label="24h" className="pr-4">
          <DayMove legs={worldview.legs} />
        </Stat>
        <Stat label="1 week" className="border-l border-border pl-4 sm:px-4">
          <Signed value={history && change(history.points, 7)} />
        </Stat>
        <Stat label="1 month" className="pr-4 sm:border-l sm:border-border sm:px-4">
          <Signed value={history && change(history.points, 30)} />
        </Stat>
        <Stat label="Funding / week" className="border-l border-border pl-4">
          <Signed value={fundingPerWeek(worldview.legs, funding)} />
        </Stat>
      </dl>

      <div className="mt-10 grid grid-cols-1 gap-12 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <aside className="lg:sticky lg:top-6 lg:col-start-2 lg:row-start-1 lg:self-start">
          <TradePanel symbol={worldview.symbol} />
        </aside>
        <div className="flex flex-col gap-12 lg:col-start-1 lg:row-start-1">
          <section aria-labelledby="performance">
            <h2 id="performance" className="text-lg font-semibold">Performance</h2>
            <p className="mt-1 max-w-prose text-base text-pretty text-muted-foreground sm:text-sm">
              From the reference prices the perps track (daily closes), at {LEVERAGE}x and rebalanced daily, before funding
              and fees. Daily moves compound, so over weeks the rivals&apos; results are not exact opposites.{" "}
              <LateLegs worldview={worldview} history={history} />
            </p>
            <div className="mt-6">
              {history && rivalHistory ? (
                <PerformanceChart token={series(worldview, history)} rival={series(rival, rivalHistory)} />
              ) : (
                <p className="text-muted-foreground">Price history is unavailable right now.</p>
              )}
            </div>
          </section>

          <section aria-labelledby="basket">
            <h2 id="basket" className="text-lg font-semibold">Basket</h2>
            <p className="mt-1 max-w-prose text-base text-pretty text-muted-foreground sm:text-sm">
              Fixed weights, held on Phoenix at {LEVERAGE}x by the program. Funding is what each leg earns or costs the
              token a week, at the 7-day average.
            </p>
            <div className="mt-4">
              <BasketTable legs={worldview.legs} funding={funding} />
            </div>
          </section>

          <section aria-labelledby="how">
            <h2 id="how" className="text-lg font-semibold">How it works</h2>
            <dl className="mt-4 grid gap-x-8 gap-y-6 text-base sm:grid-cols-2 sm:text-sm">
              <Fact term="Mint">
                Your USDC opens your share of every leg on Phoenix&apos;s order book, in the same transaction. Shares are
                priced at the value you add, after your own fees, so other holders never pay for your trade.
              </Fact>
              <Fact term="Redeem">
                Closes your share of every leg and pays out USDC, minus your own closing fees. Redeem can never be paused.
              </Fact>
              <Fact term="Funding">
                Perps pay or charge funding every hour. Over a few months it can be as large as the move you bet on, so
                it is shown above as the average a week over the last 7 days. It changes with the market.
              </Fact>
              <Fact term="Risks">
                At {LEVERAGE}x, each 1% the basket moves against the view costs the token about 2%. A keeper rebalances
                back to {LEVERAGE}x when the weights drift. The program is not audited.
              </Fact>
            </dl>
          </section>
        </div>
      </div>
    </div>
  )
}

function series(worldview: Worldview, history: TokenHistory) {
  return { symbol: worldview.symbol, name: worldview.name, tone: worldview.tone, points: thin(history.points) }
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

function Stat({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={className}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-2xl">{children}</dd>
    </div>
  )
}

function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="font-medium">{term}</dt>
      <dd className="mt-1 text-pretty text-muted-foreground">{children}</dd>
    </div>
  )
}
