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
import { atomsToNumber, atomsToText, parseAmount } from "@/lib/amount"
import { LAUNCH, quoteMint, quoteRedeem, type Order } from "@/lib/basket"
import { PROGRAM_LIVE } from "@/lib/config"
import { formatAmount, formatUsd, shortAddress } from "@/lib/format"
import { browserRpc } from "@/lib/program/browser-rpc"
import { prepareMint, prepareRedeem, sendTrade, TradeFailedError, type PreparedTrade } from "@/lib/program/trade"
import { SimulationError } from "@/lib/program/transaction"
import { findWorldview, MARKETS, type Worldview } from "@/lib/worldviews"

type Mode = "mint" | "redeem"

/** SOL a wallet needs for fees and, on a first mint, the share account's rent. */
const MIN_SOL = 0.005

export function TradePanel({
  symbol,
  navPerShare,
  chain = "new",
  paused = false,
}: {
  symbol: string
  navPerShare?: number
  /** The worldview on chain: live, not initialized yet, or unknown (Solana could not be read). */
  chain?: "live" | "new" | "unknown"
  paused?: boolean
}) {
  const worldview = findWorldview(symbol)
  const { data } = useMarketStats()
  const [mode, setMode] = useState<Mode>("mint")
  const [amount, setAmount] = useState("100")
  const [demoMessage, setDemoMessage] = useState<string>()
  const { account } = useWallet()
  const live = PROGRAM_LIVE && chain === "live"
  const unavailable = PROGRAM_LIVE && chain === "unknown"
  const { data: holdings, mutate: refreshHoldings } = useHoldings(symbol, live ? account?.address : undefined)
  if (!worldview) return null

  const parsed = parseAmount(amount)
  const atoms = "atoms" in parsed ? parsed.atoms : undefined
  const value = atoms === undefined ? 0 : atomsToNumber(atoms)
  // Before launch a share is worth $1. Live, an unknown share price stays unknown.
  const price = live ? navPerShare : 1
  const closed = worldview.legs.filter((leg) => data?.[leg.market]?.active === false)
  const mint = mode === "mint" && atoms !== undefined ? quoteMint(value, worldview.legs, data, price ?? 1) : undefined
  const redeem = mode === "redeem" && atoms !== undefined ? quoteRedeem(value, worldview.legs, data, price ?? 1) : undefined

  let problem: string | undefined
  if (unavailable) problem = "The worldview cannot be read from Solana right now. Try again in a minute."
  else if ("error" in parsed) problem = parsed.error
  else if (mode === "mint" && paused) problem = "Minting is paused for this worldview. Redeeming still works."
  else if (mode === "mint" && value < worldview.minMint) problem = `The minimum mint is ${formatUsd(worldview.minMint)}.`
  else if (mode === "mint" && value > LAUNCH.depositCap) problem = `Deposits are capped at ${formatUsd(LAUNCH.depositCap)} per worldview.`
  // A closed market blocks opening positions. Redeem skips legs with nothing to close, so its
  // simulation decides.
  else if (mode === "mint" && closed.length > 0) problem = `${closed.map((leg) => MARKETS[leg.market].name).join(" and ")} is closed now. Try again when it opens.`
  else if (mode === "mint" && !data) problem = "Waiting for Phoenix prices."
  else if (holdings && mode === "mint" && value > holdings.usdc) problem = `You have ${formatUsd(holdings.usdc)} USDC.`
  else if (holdings && mode === "redeem" && atoms !== undefined && atoms > holdings.sharesAtoms) problem = `You hold ${formatAmount(holdings.shares)} ${symbol}.`
  else if (holdings && holdings.sol < MIN_SOL) problem = `You need about ${MIN_SOL} SOL for network fees.`

  function demo() {
    const to = account ? shortAddress(account.address) : "your wallet"
    if (mint) {
      setDemoMessage(
        `Demo mode: nothing was sent. On mainnet this is one transaction: it deposits ${formatUsd(value)} USDC, opens every leg on Phoenix, and mints at least ${formatAmount(mint.minShares)} ${symbol} to ${to}.`,
      )
    } else if (redeem) {
      setDemoMessage(
        `Demo mode: nothing was sent. On mainnet this is one transaction: it closes your share of every leg on Phoenix, burns ${formatAmount(value)} ${symbol}, and pays at least ${formatUsd(redeem.minUsdc)} to ${to}.`,
      )
    }
  }

  const verb = mode === "mint" ? "Mint" : "Redeem"
  return (
    <div className="rounded-2xl bg-card p-5 inset-ring inset-ring-white/5 sm:p-6">
      <Tabs
        value={mode}
        onValueChange={(next: Mode) => {
          setMode(next)
          setDemoMessage(undefined)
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
            autoComplete="off"
            value={amount}
            onChange={(event) => {
              setAmount(event.target.value)
              setDemoMessage(undefined)
            }}
            className="mt-2 h-12 font-mono text-xl tabular-nums md:text-xl"
          />
        </div>

        <TabsContent value="mint">
          {mint && (
            <Estimate orders={mint.orders} fees={mint.fees} receive={price === undefined ? undefined : `${formatAmount(mint.shares)} ${worldview.symbol}`} />
          )}
        </TabsContent>
        <TabsContent value="redeem">
          {redeem && <Estimate orders={redeem.orders} fees={redeem.fees} receive={price === undefined ? undefined : formatUsd(redeem.usdc)} />}
        </TabsContent>
      </Tabs>

      {live && account && atoms !== undefined ? (
        // Keyed on the order: a new amount, mode or wallet starts a fresh review.
        <LiveTrade
          key={`${mode}:${atoms}:${account.address}`}
          account={account}
          worldview={worldview}
          mode={mode}
          atoms={atoms}
          problem={problem}
          onDone={() => refreshHoldings()}
        />
      ) : (
        <>
          <Button size="lg" className="mt-5 h-11 w-full text-base" disabled={problem !== undefined || live} onClick={demo}>
            {`${verb} ${worldview.symbol}`}
          </Button>
          <p aria-live="polite" className="mt-3 text-sm text-pretty text-muted-foreground">
            {demoMessage ??
              problem ??
              (live
                ? "Connect a wallet to trade."
                : `One share is worth ${formatUsd(1)} at launch. Orders fail rather than fill more than ${LAUNCH.maxSlippage * 100}% from the mark.`)}
          </p>
        </>
      )}
    </div>
  )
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
  navPerShare: number | undefined
  onMax: (amount: string) => void
}) {
  if (mode === "mint") return <span className="font-mono text-sm text-muted-foreground tabular-nums">{formatUsd(holdings.usdc)} USDC</span>
  return (
    <span className="flex items-baseline gap-2 font-mono text-sm text-muted-foreground tabular-nums">
      {formatAmount(holdings.shares)} {symbol}
      {navPerShare !== undefined && ` · ${formatUsd(holdings.shares * navPerShare)}`}
      {holdings.shares > 0 && (
        <button type="button" className="font-sans text-foreground underline underline-offset-4 hover:no-underline" onClick={() => onMax(atomsToText(holdings.sharesAtoms))}>
          Max
        </button>
      )}
    </span>
  )
}

/** A review stays valid this long; after that, Confirm checks the trade again first. */
const REVIEW_TTL_MS = 60_000

type Reviewed = { trade: PreparedTrade; at: number }
type Phase = "idle" | "reviewing" | "signing" | "confirming" | "done"

/**
 * Review, then confirm. Review simulates against mainnet and shows the exact amount and the exact
 * floor; Confirm signs a transaction with that same floor.
 */
function LiveTrade({
  account,
  worldview,
  mode,
  atoms,
  problem,
  onDone,
}: {
  account: UiWalletAccount
  worldview: Worldview
  mode: Mode
  atoms: bigint
  problem: string | undefined
  onDone: () => void
}) {
  const signer = useWalletAccountTransactionSendingSigner(account, "solana:mainnet")
  const [reviewed, setReviewed] = useState<Reviewed>()
  const [phase, setPhase] = useState<Phase>("idle")
  const [message, setMessage] = useState<React.ReactNode>()
  const unit = (amount: bigint) => (mode === "mint" ? `${formatAmount(atomsToNumber(amount))} ${worldview.symbol}` : formatUsd(atomsToNumber(amount)))

  async function review() {
    setPhase("reviewing")
    setMessage(undefined)
    try {
      const rpc = browserRpc()
      const trade = mode === "mint" ? await prepareMint(rpc, worldview, signer, atoms) : await prepareRedeem(rpc, worldview, signer, atoms)
      setReviewed({ trade, at: Date.now() })
    } catch (error) {
      if (error instanceof SimulationError) console.error(error.logs.join("\n"))
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setPhase("idle")
    }
  }

  async function confirm(current: Reviewed) {
    if (Date.now() - current.at > REVIEW_TTL_MS) return review()
    setPhase("signing")
    setMessage(undefined)
    let sent: string | undefined
    try {
      const outcome = await sendTrade(browserRpc(), current.trade, (signature) => {
        sent = signature
        setPhase("confirming")
        setMessage(<>Submitted. <TxLink signature={signature} /></>)
      })
      setPhase("done")
      setMessage(
        outcome.status === "confirmed" ? (
          <>
            {mode === "mint" ? `Minted about ${unit(current.trade.out)}.` : `Redeemed for about ${unit(current.trade.out)}.`} <TxLink signature={outcome.signature} />
          </>
        ) : (
          <>
            Submitted, but its status could not be read yet. Check the transaction before trying again. <TxLink signature={outcome.signature} />
          </>
        ),
      )
      onDone()
    } catch (error) {
      if (error instanceof TradeFailedError) {
        setPhase("idle")
        setReviewed(undefined)
        setMessage(<>{error.message} <TxLink signature={error.signature} /></>)
      } else if (sent) {
        setPhase("done")
        setMessage(<>Submitted, but its status could not be read. Check the transaction before trying again. <TxLink signature={sent} /></>)
      } else {
        // The wallet never sent it (for example, the user declined).
        setPhase("idle")
        setMessage(error instanceof Error ? error.message : String(error))
      }
    }
  }

  const verb = mode === "mint" ? "mint" : "redeem"
  const busy = phase === "reviewing" || phase === "signing" || phase === "confirming"
  const label =
    phase === "reviewing"
      ? "Checking against mainnet…"
      : phase === "signing"
        ? "Confirm in your wallet…"
        : phase === "confirming"
          ? "Confirming…"
          : reviewed
            ? `Confirm ${verb}`
            : `Review ${verb}`
  return (
    <>
      {reviewed && (
        <dl className="mt-4 divide-y divide-border rounded-lg bg-white/2.5 px-3 text-sm">
          <div className="flex justify-between gap-4 py-2">
            <dt className="font-medium">You get about</dt>
            <dd className="font-mono font-medium tabular-nums">{unit(reviewed.trade.out)}</dd>
          </div>
          <div className="flex justify-between gap-4 py-2">
            <dt className="text-muted-foreground">Or at least (signed)</dt>
            <dd className="font-mono tabular-nums">{unit(reviewed.trade.minOut)}</dd>
          </div>
        </dl>
      )}
      <Button
        size="lg"
        className="mt-5 h-11 w-full text-base"
        disabled={problem !== undefined || busy || phase === "done"}
        onClick={() => (reviewed ? confirm(reviewed) : review())}
      >
        {label}
      </Button>
      <p aria-live="polite" className="mt-3 text-sm text-pretty text-muted-foreground">
        {message ??
          problem ??
          (reviewed
            ? `Checked against mainnet just now. The transaction refuses less than the minimum above.`
            : `Review checks the trade against mainnet before you sign. Orders fail rather than fill more than ${LAUNCH.maxSlippage * 100}% from the mark.`)}
      </p>
    </>
  )
}

function TxLink({ signature }: { signature: string }) {
  return (
    <a href={`https://solscan.io/tx/${signature}`} target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-4">
      View transaction
    </a>
  )
}

/** The orders and fees a trade of this size would place, from Phoenix's marks. An estimate. */
function Estimate({ orders, fees, receive }: { orders: Order[]; fees: number; receive: string | undefined }) {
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
      {receive && (
        <div className="flex justify-between gap-4 pt-2">
          <dt className="text-muted-foreground">Estimated</dt>
          <dd className="font-mono tabular-nums">{receive}</dd>
        </div>
      )}
    </dl>
  )
}
