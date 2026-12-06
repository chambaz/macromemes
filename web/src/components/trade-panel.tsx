"use client"

import { useWalletAccountTransactionSendingSigner } from "@solana/react"
import type { UiWalletAccount } from "@wallet-standard/react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useWallet } from "@/components/wallet/wallet-provider"
import { useHoldings, type Holdings } from "@/hooks/use-holdings"
import { useMarketStats } from "@/hooks/use-market-stats"
import { LAUNCH, quoteMint, quoteRedeem, type Order } from "@/lib/basket"
import { PROGRAM_LIVE } from "@/lib/config"
import { formatAmount, formatUsd, shortAddress } from "@/lib/format"
import { browserRpc } from "@/lib/program/browser-rpc"
import { ATOMS_PER_USDC } from "@/lib/program/constants"
import { prepareMint, prepareRedeem, sendTrade } from "@/lib/program/trade"
import { SimulationError } from "@/lib/program/transaction"
import { findWorldview, MARKETS, type Worldview } from "@/lib/worldviews"

type Mode = "mint" | "redeem"

/** SOL a wallet needs for fees and, on a first mint, the share account's rent. */
const MIN_SOL = 0.005

export function TradePanel({
  symbol,
  navPerShare,
  initialized = false,
  paused = false,
}: {
  symbol: string
  navPerShare?: number
  initialized?: boolean
  paused?: boolean
}) {
  const worldview = findWorldview(symbol)
  const { data } = useMarketStats()
  const [mode, setMode] = useState<Mode>("mint")
  const [amount, setAmount] = useState("100")
  const [message, setMessage] = useState<React.ReactNode>()
  const { account } = useWallet()
  const live = PROGRAM_LIVE && initialized
  // Before launch a share is worth $1; the floor of a live trade always comes from its simulation.
  const price = navPerShare ?? 1
  const { data: holdings, mutate: refreshHoldings } = useHoldings(symbol, live ? account?.address : undefined)
  if (!worldview) return null

  const value = Number(amount)
  const closed = worldview.legs.filter((leg) => data?.[leg.market]?.active === false)
  const mint = mode === "mint" ? quoteMint(value, worldview.legs, data, price) : undefined
  const redeem = mode === "redeem" ? quoteRedeem(value, worldview.legs, data, price) : undefined

  let problem: string | undefined
  if (!Number.isFinite(value) || value <= 0) problem = "Enter an amount."
  else if (mode === "mint" && paused) problem = "Minting is paused for this worldview. Redeeming still works."
  else if (mode === "mint" && value < worldview.minMint) problem = `The minimum mint is ${formatUsd(worldview.minMint)}.`
  else if (mode === "mint" && value > LAUNCH.depositCap) problem = `Deposits are capped at ${formatUsd(LAUNCH.depositCap)} per worldview.`
  else if (closed.length > 0) problem = `${closed.map((leg) => MARKETS[leg.market].name).join(" and ")} is closed now. Try again when it opens.`
  else if (!data) problem = "Waiting for Phoenix prices."
  else if (holdings && mode === "mint" && value > holdings.usdc) problem = `You have ${formatUsd(holdings.usdc)} USDC.`
  else if (holdings && mode === "redeem" && value > holdings.shares) problem = `You hold ${formatAmount(holdings.shares)} ${symbol}.`
  else if (holdings && holdings.sol < MIN_SOL) problem = `You need about ${MIN_SOL} SOL for network fees.`

  function demo() {
    const to = account ? shortAddress(account.address) : "your wallet"
    if (mint) {
      setMessage(
        `Demo mode: nothing was sent. On mainnet this is one transaction: it deposits ${formatUsd(value)} USDC, opens every leg on Phoenix, and mints at least ${formatAmount(mint.minShares)} ${symbol} to ${to}.`,
      )
    } else if (redeem) {
      setMessage(
        `Demo mode: nothing was sent. On mainnet this is one transaction: it closes your share of every leg on Phoenix, burns ${formatAmount(value)} ${symbol}, and pays at least ${formatUsd(redeem.minUsdc)} to ${to}.`,
      )
    }
  }

  const label = mode === "mint" ? `Mint ${worldview.symbol}` : `Redeem ${worldview.symbol}`
  return (
    <div className="rounded-2xl bg-card p-5 inset-ring inset-ring-white/5 sm:p-6">
      <Tabs
        value={mode}
        onValueChange={(next: Mode) => {
          setMode(next)
          setMessage(undefined)
        }}
      >
        <TabsList className="w-full">
          <TabsTrigger value="mint">Mint</TabsTrigger>
          <TabsTrigger value="redeem">Redeem</TabsTrigger>
        </TabsList>

        <div className="mt-4">
          <div className="flex items-baseline justify-between gap-4">
            <label htmlFor="amount" className="text-sm text-muted-foreground">
              {mode === "mint" ? "You pay (USDC)" : `You redeem (${worldview.symbol})`}
            </label>
            {holdings && <Balance mode={mode} holdings={holdings} symbol={symbol} navPerShare={price} onMax={setAmount} />}
          </div>
          <Input
            id="amount"
            inputMode="decimal"
            value={amount}
            onChange={(event) => {
              setAmount(event.target.value.replace(/[^0-9.]/g, ""))
              setMessage(undefined)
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

      {live && account ? (
        <LiveSubmit
          account={account}
          worldview={worldview}
          mode={mode}
          value={value}
          label={label}
          disabled={problem !== undefined}
          onMessage={setMessage}
          onDone={() => refreshHoldings()}
        />
      ) : (
        <Button size="lg" className="mt-5 h-11 w-full text-base" disabled={problem !== undefined || (live && !account)} onClick={demo}>
          {label}
        </Button>
      )}
      <p aria-live="polite" className="mt-3 text-sm text-pretty text-muted-foreground">
        {message ??
          problem ??
          (live && !account ? "Connect a wallet to trade." : `${priceNote(live, navPerShare)} Orders fail rather than fill more than ${LAUNCH.maxSlippage * 100}% from the mark.`)}
      </p>
    </div>
  )
}

function priceNote(live: boolean, navPerShare: number | undefined) {
  if (!live) return `One share is worth ${formatUsd(1)} at launch.`
  if (navPerShare === undefined) return "The share price is unavailable just now; each trade is checked against mainnet before you sign."
  return `One share is worth ${formatUsd(navPerShare)} now.`
}

function Balance({
  mode,
  holdings,
  symbol,
  navPerShare,
  onMax,
}: {
  mode: Mode
  holdings: Holdings
  symbol: string
  navPerShare: number
  onMax: (amount: string) => void
}) {
  if (mode === "mint") return <span className="font-mono text-sm text-muted-foreground tabular-nums">{formatUsd(holdings.usdc)} USDC</span>
  return (
    <span className="flex items-baseline gap-2 font-mono text-sm text-muted-foreground tabular-nums">
      {formatAmount(holdings.shares)} {symbol} · {formatUsd(holdings.shares * navPerShare)}
      {holdings.shares > 0 && (
        <button type="button" className="font-sans text-foreground underline underline-offset-4 hover:no-underline" onClick={() => onMax(String(holdings.shares))}>
          Max
        </button>
      )}
    </span>
  )
}

type Step = "idle" | "simulating" | "signing" | "confirming"

/** Simulates against mainnet, then sends with a 99% floor through the connected wallet. */
function LiveSubmit({
  account,
  worldview,
  mode,
  value,
  label,
  disabled,
  onMessage,
  onDone,
}: {
  account: UiWalletAccount
  worldview: Worldview
  mode: Mode
  value: number
  label: string
  disabled: boolean
  onMessage: (message: React.ReactNode) => void
  onDone: () => void
}) {
  const signer = useWalletAccountTransactionSendingSigner(account, "solana:mainnet")
  const [step, setStep] = useState<Step>("idle")

  async function submit() {
    const rpc = browserRpc()
    const atoms = BigInt(Math.round(value * ATOMS_PER_USDC))
    onMessage(undefined)
    try {
      setStep("simulating")
      const trade = mode === "mint" ? await prepareMint(rpc, worldview, signer, atoms) : await prepareRedeem(rpc, worldview, signer, atoms)
      const out = Number(trade.out) / ATOMS_PER_USDC
      onMessage(
        mode === "mint"
          ? `Simulated: about ${formatAmount(out)} ${worldview.symbol}. Confirm in your wallet.`
          : `Simulated: about ${formatUsd(out)}. Confirm in your wallet.`,
      )
      setStep("signing")
      const signature = await sendTrade(rpc, trade, () => setStep("confirming"))
      onMessage(
        <>
          {mode === "mint" ? `Minted about ${formatAmount(out)} ${worldview.symbol}.` : `Redeemed for about ${formatUsd(out)}.`}{" "}
          <a href={`https://solscan.io/tx/${signature}`} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">
            View transaction
          </a>
        </>,
      )
      onDone()
    } catch (error) {
      if (error instanceof SimulationError) console.error(error.logs.join("\n"))
      onMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setStep("idle")
    }
  }

  const busy = step !== "idle"
  const text = { idle: label, simulating: "Checking the trade…", signing: "Confirm in your wallet…", confirming: "Confirming…" }[step]
  return (
    <Button size="lg" className="mt-5 h-11 w-full text-base" disabled={disabled || busy} onClick={submit}>
      {text}
    </Button>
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
