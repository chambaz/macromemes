import type { Metadata } from "next"
import { LAUNCH } from "@/lib/basket"
import { KEEPER_INTERVAL_MINUTES } from "@/lib/config"
import { BPS, REBALANCE_BAND_BPS } from "@/lib/program/constants"
import { LEVERAGE, PAIRS } from "@/lib/worldviews"

export const metadata: Metadata = {
  title: "How it works",
  description: "How worldview tokens mint, redeem, hold leverage and pay funding, and where the numbers come from.",
}

/** The launch cap in whole dollars, for example "$5,000". */
const depositCap = `$${LAUNCH.depositCap.toLocaleString("en-US")}`
const minMints = PAIRS.map((pair) => pair.tokens[0].minMint)
const band = `${(REBALANCE_BAND_BPS / BPS) * 100}%`
/** Phoenix's funding rules, the source of its interest charges. */
const PHOENIX_FUNDING_DOCS = "https://docs.phoenix.trade/phoenix/margin-and-risk/funding-rate"

export default function HowItWorks() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 sm:py-20">
      <p className="font-mono text-sm tracking-wide text-muted-foreground uppercase">How it works</p>
      <h1 className="mt-4 font-display text-4xl font-semibold tracking-tight text-balance uppercase sm:text-6xl">
        One token, one view.
      </h1>
      <p className="mt-6 max-w-[60ch] text-lg text-pretty text-muted-foreground">
        Each token is backed by a fixed basket of Phoenix perps, held at {LEVERAGE}x by a Solana program. Tokens come in
        rival pairs that hold exactly opposite baskets, so you pick a side.
      </p>

      <div className="mt-12 divide-y divide-border border-t border-border text-base sm:mt-16">
        <Section title="Mint">
          <p>
            You pay USDC. In the same transaction, the program opens your share of every leg on Phoenix and mints you
            tokens. You pay your own trading fees, so holders who are already in never pay for your trade.
          </p>
          <p>
            If any leg would fill more than {LAUNCH.maxSlippage * 100}% from the market price, the trade is cancelled and
            you keep your USDC. Phoenix trades in whole lots, so each pair has a minimum mint, from ${Math.min(...minMints)} to ${Math.max(...minMints)}, that keeps
            every leg close to its weight. While the program is new, each token takes at most{" "}
            {depositCap}.
          </p>
          <p>
            The first mint of each token locks $1 of shares inside the token, where nobody can redeem them. This blocks a
            known attack on new tokens that would round later minters&apos; shares down.
          </p>
        </Section>

        <Section title="Redeem">
          <p>
            You burn tokens. The program closes your share of every leg and pays you USDC, minus your own closing fees.
            A partial redeem must pay out at least the pair&apos;s minimum mint; you can always redeem everything you
            hold.
          </p>
          <p>
            Nobody can pause redeems, but Phoenix still has to fill them. If a market is closed, or its order book is too
            thin to fill within {LAUNCH.maxSlippage * 100}%, try again later. If Phoenix ever retired one of a
            basket&apos;s markets, exits would need a program upgrade.
          </p>
        </Section>

        <Section title="Leverage">
          <p>
            Each basket is held at {LEVERAGE}x. When the basket moves 1% in the token&apos;s favor, the token gains about{" "}
            {LEVERAGE}%; when it moves 1% against, the token loses about {LEVERAGE}%. As prices move, the legs drift from
            their weights. A keeper checks every {KEEPER_INTERVAL_MINUTES} minutes and trades a leg back once it is more
            than {band} off.
          </p>
        </Section>

        <Section title="Funding sets the odds">
          <p>
            Perps pay or charge funding every hour, to keep their price close to the market they track. When most traders
            hold one side, that side pays the other.
          </p>
          <p>
            So in each pair, the token that pays funding is the <strong className="text-foreground">favorite</strong>: it backs
            the view the crowd already holds, and it gains only if the world moves further than the crowd expects. Its
            rival is the <strong className="text-foreground">underdog</strong>: it earns about the same rate, so it is paid to
            wait, and it wins outright if the crowd is wrong. When the crowd changes its mind, funding flips, and so do
            the odds.
          </p>
          <p>
            Part of Phoenix&apos;s funding is an interest charge that longs pay even when neither side is crowded. This
            part does not flip. At{" "}
            <a href={PHOENIX_FUNDING_DOCS} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4 hover:no-underline">
              Phoenix&apos;s current settings
            </a>
            , it is about 11% a year on Bitcoin, 5.5% on stocks and commodities, and 1.4% on Anthropic. FX has none.
          </p>
          <p>
            Each token shows its funding as a weekly average over the last 7 days. Over months, funding can add up to as
            much as the move you bet on, so these tokens suit views held for days or weeks.
          </p>
        </Section>

        <Section title="Why rivals are not exact opposites">
          <p>
            Over a small move, rivals move by opposite amounts. Over weeks, the moves compound, and compounding is not
            symmetric. Say a token rises 10% one day and falls 10% the next. It ends down 1%, because 1.10 × 0.90 = 0.99.
            Its rival falls 10%, then rises 10%, and also ends down 1%. The bigger the swings, the bigger this gap. All
            leveraged tokens work this way.
          </p>
        </Section>

        <Section title="Where the numbers come from">
          <ul role="list" className="flex flex-col gap-2">
            <li>24 hours and 7 days: Phoenix&apos;s mark prices, the prices the token&apos;s value is calculated from.</li>
            <li>
              30 days: daily closes of the reference prices the perps track, so every leg has the full 30 days, even
              one that Phoenix listed recently.</li>
            <li>Funding: Phoenix&apos;s hourly funding over the last 7 days.</li>
            <li>All moves are at {LEVERAGE}x and before funding and fees.</li>
          </ul>
        </Section>

        <Section title="Risks">
          <ul role="list" className="flex flex-col gap-2">
            <li>A token tracks a view. It does not promise to win, and it can lose most of its value.</li>
            <li>
              The program is not audited. It is new, so each token takes at most {depositCap}. For now,
              the team holds its upgrade key and can pause new mints.
            </li>
            <li>Some markets close outside trading hours. While a leg&apos;s market is closed, mints and redeems cannot go through.</li>
            <li>Some Phoenix markets are thin, which is one reason deposits are capped.</li>
          </ul>
        </Section>
      </div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    // Title on the left, text on the right: the page spans the container, and lines stay readable.
    <section className="grid gap-3 py-8 lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-12 lg:py-10">
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      <div className="flex max-w-[75ch] flex-col gap-3 text-pretty text-muted-foreground">{children}</div>
    </section>
  )
}
