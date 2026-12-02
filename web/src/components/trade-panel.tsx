"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useWallet } from "@/components/wallet/wallet-provider"
import { useMarketStats } from "@/hooks/use-market-stats"
import { LAUNCH, quoteMint, quoteRedeem, type Order } from "@/lib/basket"
import { formatAmount, formatUsd, shortAddress } from "@/lib/format"
import { findWorldview, MARKETS } from "@/lib/worldviews"

/** Net asset value of one share. The program is not deployed, so this is the launch value. */
const NAV_PER_SHARE = 1

type Mode = "mint" | "redeem"

export function TradePanel({ symbol }: { symbol: string }) {
  const worldview = findWorldview(symbol)
  const { data } = useMarketStats()
  const [mode, setMode] = useState<Mode>("mint")
  const [amount, setAmount] = useState("100")
  const [submitted, setSubmitted] = useState<string>()
  const { account } = useWallet()
  if (!worldview) return null

  const value = Number(amount)
  const closed = worldview.legs.filter((leg) => data?.[leg.market]?.active === false)
  const mint = mode === "mint" ? quoteMint(value, worldview.legs, data, NAV_PER_SHARE) : undefined
  const redeem = mode === "redeem" ? quoteRedeem(value, worldview.legs, data, NAV_PER_SHARE) : undefined

  let problem: string | undefined
  if (!Number.isFinite(value) || value <= 0) problem = "Enter an amount."
  else if (mode === "mint" && value < LAUNCH.minMint) problem = `The minimum mint is ${formatUsd(LAUNCH.minMint)}.`
  else if (mode === "mint" && value > LAUNCH.depositCap) problem = `Deposits are capped at ${formatUsd(LAUNCH.depositCap)} per worldview.`
  else if (closed.length > 0) problem = `${closed.map((leg) => MARKETS[leg.market].name).join(" and ")} is closed now. Try again when it opens.`
  else if (!data) problem = "Waiting for Phoenix prices."

  function submit() {
    const to = account ? shortAddress(account.address) : "your wallet"
    if (mint) {
      setSubmitted(
        `Demo mode: nothing was sent. On mainnet this is one transaction: it deposits ${formatUsd(value)} USDC, opens both legs on Phoenix, and mints at least ${formatAmount(mint.minShares)} ${symbol} to ${to}.`,
      )
    } else if (redeem) {
      setSubmitted(
        `Demo mode: nothing was sent. On mainnet this is one transaction: it closes your share of both legs on Phoenix, burns ${formatAmount(value)} ${symbol}, and pays at least ${formatUsd(redeem.minUsdc)} to ${to}.`,
      )
    }
  }

  return (
    <div className="rounded-2xl bg-card p-5 inset-ring inset-ring-white/5 sm:p-6">
      <Tabs
        value={mode}
        onValueChange={(next: Mode) => {
          setMode(next)
          setSubmitted(undefined)
        }}
      >
        <TabsList className="w-full">
          <TabsTrigger value="mint">Mint</TabsTrigger>
          <TabsTrigger value="redeem">Redeem</TabsTrigger>
        </TabsList>

        <div className="mt-4">
          <label htmlFor="amount" className="text-sm text-muted-foreground">
            {mode === "mint" ? "You pay (USDC)" : `You redeem (${worldview.symbol})`}
          </label>
          <Input
            id="amount"
            inputMode="decimal"
            value={amount}
            onChange={(event) => {
              setAmount(event.target.value.replace(/[^0-9.]/g, ""))
              setSubmitted(undefined)
            }}
            className="mt-2 h-12 font-mono text-xl tabular-nums md:text-xl"
          />
        </div>

        <TabsContent value="mint">
          {mint && <Quote orders={mint.orders} fees={mint.fees} receive={`${formatAmount(mint.shares)} ${worldview.symbol}`} minimum={`${formatAmount(mint.minShares)} ${worldview.symbol}`} />}
        </TabsContent>
        <TabsContent value="redeem">
          {redeem && <Quote orders={redeem.orders} fees={redeem.fees} receive={formatUsd(redeem.usdc)} minimum={formatUsd(redeem.minUsdc)} />}
        </TabsContent>
      </Tabs>

      <Button size="lg" className="mt-5 h-11 w-full text-base" disabled={problem !== undefined} onClick={submit}>
        {mode === "mint" ? `Mint ${worldview.symbol}` : `Redeem ${worldview.symbol}`}
      </Button>
      <p aria-live="polite" className="mt-3 text-sm text-pretty text-muted-foreground">
        {submitted ?? problem ?? `One share is worth ${formatUsd(NAV_PER_SHARE)} at launch. Orders fail rather than fill more than ${LAUNCH.maxSlippage * 100}% from the mark.`}
      </p>
    </div>
  )
}

function Quote({ orders, fees, receive, minimum }: { orders: Order[]; fees: number; receive: string; minimum: string }) {
  return (
    <dl className="mt-4 divide-y divide-border text-sm">
      {orders.map((order) => (
        <div key={order.market} className="flex justify-between gap-4 py-2">
          <dt className="text-muted-foreground">
            {order.side === "buy" ? "Buy" : "Sell"} {MARKETS[order.market].name}
          </dt>
          <dd className="font-mono tabular-nums">
            {formatAmount(order.size)} · {formatUsd(order.notional)}
          </dd>
        </div>
      ))}
      <div className="flex justify-between gap-4 py-2">
        <dt className="text-muted-foreground">Phoenix fees</dt>
        <dd className="font-mono tabular-nums">{formatUsd(fees)}</dd>
      </div>
      <div className="flex justify-between gap-4 py-2">
        <dt className="font-medium">You get about</dt>
        <dd className="font-mono font-medium tabular-nums">{receive}</dd>
      </div>
      <div className="flex justify-between gap-4 pt-2">
        <dt className="text-muted-foreground">Or at least</dt>
        <dd className="font-mono tabular-nums">{minimum}</dd>
      </div>
    </dl>
  )
}
