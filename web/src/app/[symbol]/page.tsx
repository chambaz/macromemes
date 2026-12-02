import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react"
import type { Metadata } from "next"
import Link from "next/link"
import { notFound } from "next/navigation"
import { BacktestChart } from "@/components/backtest-chart"
import { BasketTable } from "@/components/basket-table"
import { DayMove, FundingRate } from "@/components/live-stats"
import { TradePanel } from "@/components/trade-panel"
import { backtest, BACKTEST_NOTE } from "@/lib/backtests"
import { formatChange } from "@/lib/format"
import { SIDE_TEXT } from "@/lib/sides"
import { cn } from "@/lib/utils"
import { findPair, findWorldview, LEVERAGE, WORLDVIEWS } from "@/lib/worldviews"

// Every worldview is prerendered; any other path is a 404, so blocking costs nothing.
export const instant = false

export function generateStaticParams() {
  return WORLDVIEWS.map((worldview) => ({ symbol: worldview.symbol.toLowerCase() }))
}

export async function generateMetadata({ params }: PageProps<"/[symbol]">): Promise<Metadata> {
  const worldview = findWorldview((await params).symbol)
  return worldview ? { title: worldview.name, description: `${worldview.thesis} ${worldview.tracks}` } : {}
}

export default async function WorldviewPage({ params }: PageProps<"/[symbol]">) {
  const worldview = findWorldview((await params).symbol)
  const pair = worldview && findPair(worldview.symbol)
  const rival = worldview && findWorldview(worldview.rival)
  if (!worldview || !pair || !rival) notFound()

  const history = backtest(worldview.symbol)
  const series = (token: typeof worldview) => ({
    symbol: token.symbol,
    name: token.name,
    side: token.side,
    points: backtest(token.symbol).points,
  })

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
          <h1 className={cn("mt-3 font-display text-5xl font-semibold tracking-tight uppercase sm:text-7xl", SIDE_TEXT[worldview.side])}>
            {worldview.name}
          </h1>
          <p className="mt-3 text-xl font-medium text-pretty sm:text-2xl">{worldview.thesis}</p>
          <p className="mt-1 text-base text-muted-foreground">Tracks {worldview.tracks.charAt(0).toLowerCase() + worldview.tracks.slice(1)}</p>
        </div>
        <Link
          href={`/${rival.symbol.toLowerCase()}`}
          className="group inline-flex items-center gap-2 self-start text-sm text-muted-foreground hover:text-foreground sm:self-auto"
        >
          Rival:
          <span className={cn("font-display font-semibold uppercase", SIDE_TEXT[rival.side])}>{rival.name}</span>
          <ArrowRightIcon className="size-4 transition-transform group-hover:translate-x-0.5" />
        </Link>
      </div>

      <dl className="mt-10 grid grid-cols-2 gap-y-6 border-y border-border py-6 sm:grid-cols-4">
        <Stat label="24h" className="pr-4">
          <DayMove symbol={worldview.symbol} />
        </Stat>
        <Stat label="Funding / yr, now" className="pl-4 border-l border-border sm:px-4">
          <FundingRate symbol={worldview.symbol} />
        </Stat>
        <Stat label="Since 2015 (backtest)" className="pr-4 sm:border-l sm:border-border sm:px-4">
          <span className="font-mono tabular-nums">{formatChange(history.total, 0)}</span>
        </Stat>
        <Stat label="Worst drawdown" className="pl-4 border-l border-border">
          <span className="font-mono tabular-nums">{formatChange(history.maxDrawdown, 0)}</span>
        </Stat>
      </dl>

      <div className="mt-10 grid grid-cols-1 gap-12 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <aside className="lg:sticky lg:top-6 lg:col-start-2 lg:row-start-1 lg:self-start">
          <TradePanel symbol={worldview.symbol} />
        </aside>
        <div className="flex flex-col gap-12 lg:col-start-1 lg:row-start-1">
          <section aria-labelledby="backtest">
            <h2 id="backtest" className="text-lg font-semibold">$100 since 2015</h2>
            <p className="mt-1 max-w-prose text-base text-pretty text-muted-foreground sm:text-sm">{BACKTEST_NOTE}</p>
            <div className="mt-6">
              <BacktestChart token={series(worldview)} rival={series(rival)} />
            </div>
          </section>

          <section aria-labelledby="basket">
            <h2 id="basket" className="text-lg font-semibold">Basket</h2>
            <p className="mt-1 max-w-prose text-base text-pretty text-muted-foreground sm:text-sm">
              Fixed weights, held on Phoenix at {LEVERAGE}x by the program. Funding is what each leg earns or costs the
              token a year at the current rate.
            </p>
            <div className="mt-4">
              <BasketTable legs={worldview.legs} />
            </div>
          </section>

          <section aria-labelledby="how">
            <h2 id="how" className="text-lg font-semibold">How it works</h2>
            <dl className="mt-4 grid gap-x-8 gap-y-6 text-base sm:grid-cols-2 sm:text-sm">
              <Fact term="Mint">
                Your USDC opens your share of each leg on Phoenix&apos;s order book, in the same transaction. Shares are priced
                at the value you add, after your own fees, so other holders never pay for your trade.
              </Fact>
              <Fact term="Redeem">
                Closes your share of each leg and pays out USDC, minus your own closing fees. Redeem can never be paused.
              </Fact>
              <Fact term="Funding">
                Perps pay or charge funding every hour, and it can be as large as the move you bet on. The rate above is
                live; it changes with the market.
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
