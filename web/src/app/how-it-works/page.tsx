import type { Metadata } from "next"
import Link from "next/link"
import { LAUNCH } from "@/lib/basket"
import { formatUsd } from "@/lib/format"
import { LEVERAGE } from "@/lib/worldviews"

export const metadata: Metadata = {
  title: "How it works",
  description: "How worldview tokens mint, redeem, hold leverage and pay funding, and where the numbers come from.",
}

export default function HowItWorks() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 sm:py-20">
      <p className="font-mono text-sm tracking-wide text-muted-foreground uppercase">How it works</p>
      <h1 className="mt-4 font-display text-4xl font-semibold tracking-tight text-balance uppercase sm:text-6xl">
        One token, one view.
      </h1>
      <p className="mt-6 max-w-[60ch] text-lg text-pretty text-muted-foreground">
        Each token is an SPL token backed by a fixed basket of Phoenix perps, held at {LEVERAGE}x by a Solana program.
        Tokens come in rival pairs that hold exactly opposite baskets, so you pick a side.
      </p>

      <div className="mt-12 divide-y divide-border border-t border-border text-base sm:mt-16">
        <Section title="Mint">
          <p>
            You pay USDC. In the same transaction, the program opens your share of every leg on Phoenix&apos;s order book
            and mints you tokens. Shares are priced at the value you add after your own trading fees, so the holders who
            are already in never pay for your trade.
          </p>
          <p>
            If a leg would fill more than {LAUNCH.maxSlippage * 100}% from its mark, the whole transaction fails and you
            keep your USDC. Each leg buys whole lots on Phoenix, so each pair has a minimum mint, from $10 to $80, that
            keeps every leg within about 10% of its weight. Deposits are capped at{" "}
            {formatUsd(LAUNCH.depositCap)} per token while the program is new.
          </p>
          <p>
            The very first mint of each token locks $1 of its shares in the token&apos;s own account for good. Supply
            then never drops to zero, which stops anyone from pushing the share price to an extreme and rounding later
            minters down.
          </p>
        </Section>

        <Section title="Redeem">
          <p>
            You burn tokens. The program closes your share of every leg and pays you USDC, minus your own closing fees.
            Nobody can pause redeems. A redeem still needs Phoenix to fill: if a market is closed or its book too thin
            to fill within the slippage limit, try again later. If Phoenix ever retired one of a basket&apos;s markets,
            exits would need a program upgrade.
          </p>
        </Section>

        <Section title="Leverage">
          <p>
            Each basket is held at {LEVERAGE}x. Each 1% the basket moves for the view earns the token about 2%; each 1%
            against it costs about 2%. When prices move, the weights drift. A keeper checks every 15 minutes and trades a leg back once it drifts
            more than 10%, when the order book lets it fill.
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
            One part does not flip. Phoenix&apos;s funding includes an interest charge that longs pay even when neither
            side is crowded: about 5.5% a year on stock and commodity perps, and about 11% on crypto perps. FX perps have
            none.
          </p>
          <p>
            Each token shows its funding openly, as its average a week over the last 7 days. Over months it can be as
            large as the move you bet on, so these tokens suit views held for days or weeks.
          </p>
        </Section>

        <Section title="Why rivals are not exact opposites">
          <p>
            Each day, rivals move by exactly opposite amounts. Over weeks, those daily moves compound, and compounding is
            not symmetric. If the basket rises 10% one day and falls 10% the next, both tokens end down 1%: 1.10 × 0.90 =
            0.99, and 0.90 × 1.10 = 0.99. A winner&apos;s gains compound on a growing balance and a loser&apos;s losses on a
            shrinking one, so the gap grows when markets swing hard. Every leveraged token that keeps its leverage steady
            works this way.
          </p>
        </Section>

        <Section title="Where the numbers come from">
          <ul role="list" className="flex flex-col gap-2">
            <li>24 hours and 7 days: Phoenix&apos;s mark prices, the prices the token&apos;s value is calculated from.</li>
            <li>
              30 days: daily closes of the reference prices the perps track. Phoenix&apos;s markets are too new to have 30
              days of their own history.
            </li>
            <li>Funding: Phoenix&apos;s hourly funding over the last 7 days.</li>
            <li>All moves are at {LEVERAGE}x and before funding and fees.</li>
          </ul>
        </Section>

        <Section title="Risks">
          <ul role="list" className="flex flex-col gap-2">
            <li>A token tracks a view. It does not promise to win, and it can lose most of its value.</li>
            <li>
              The program is not audited. It is new, so deposits are capped at {formatUsd(LAUNCH.depositCap)} per token,
              and its upgrade key is held by the team for now.
            </li>
            <li>Some markets close outside trading hours. While a leg&apos;s market is closed, mints and redeems wait.</li>
            <li>Some Phoenix markets are thin, which is one reason deposits are capped.</li>
          </ul>
        </Section>
      </div>

      <Link href="/" className="mt-12 inline-flex text-base text-foreground underline underline-offset-4 hover:no-underline sm:text-sm">
        Pick a side
      </Link>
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
