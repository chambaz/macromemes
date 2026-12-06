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
import { atomsToNumber, atomsToText, exactAmount, parseAmount } from "@/lib/amount"
import { LAUNCH, quoteMint, quoteRedeem, type Order } from "@/lib/basket"
import { PROGRAM_LIVE } from "@/lib/config"
import { formatAmount, formatUsd, shortAddress } from "@/lib/format"
import { browserRpc } from "@/lib/program/browser-rpc"
import { prepareMint, prepareRedeem, sendTrade, TradeFailedError, WalletRejectedError, type PreparedTrade } from "@/lib/program/trade"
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
  depositCap,
  tvl,
}: {
  symbol: string
  navPerShare?: number
  /** The worldview on chain: live, not initialized yet, or unknown (Solana could not be read). */
  chain?: "live" | "new" | "unknown"
  paused?: boolean
  /** The worldview's deposit cap on chain, in USDC: 0 until it opens. */
  depositCap?: number
  /** Its equity now, in USDC, if known. */
  tvl?: number
}) {
  const worldview = findWorldview(symbol)
  const { data } = useMarketStats()
  const [mode, setMode] = useState<Mode>("mint")
  const [amount, setAmount] = useState("100")
  const [demoMessage, setDemoMessage] = useState<string>()
  // A trade being signed or confirmed, and its receipt. Kept here, outside the order that resets on
  // edits, and the form is locked while it is in flight, so it can never be hidden or doubled.
  const [submission, setSubmission] = useState<Submission>()
  const locked = submission?.inFlight === true
  const { account } = useWallet()
  const live = PROGRAM_LIVE && chain === "live"
  const unavailable = PROGRAM_LIVE && chain === "unknown"
  const openingSoon = live && depositCap === 0
  // Room left under the cap, when both are known; the program enforces it either way.
  const room = live && depositCap !== undefined && tvl !== undefined ? Math.max(0, depositCap - tvl) : undefined
  const { data: holdings, mutate: refreshHoldings } = useHoldings(symbol, live ? account?.address : undefined)
  if (!worldview) return null

  const parsed = parseAmount(amount)
  const atoms = "atoms" in parsed ? parsed.atoms : undefined
  const value = atoms === undefined ? 0 : atomsToNumber(atoms)
  // Before launch a share is worth $1. Live, an unknown share price stays unknown.
  const price = live ? navPerShare : 1
  const closed = worldview.legs.filter((leg) => data?.[leg.market]?.active === false)
  const mint = mode === "mint" && atoms !== undefined ? quoteMint(value, worldview.legs, data, price ?? 1) : undefined
  // A redeem's estimate depends on the share price: none while it is unknown.
  const redeem = mode === "redeem" && atoms !== undefined && price !== undefined ? quoteRedeem(value, worldview.legs, data, price) : undefined

  let problem: string | undefined
  if (unavailable) problem = "The worldview cannot be read from Solana right now. Try again in a minute."
  else if ("error" in parsed) problem = parsed.error
  else if (mode === "mint" && openingSoon) problem = `${worldview.name} is opening soon. Minting starts once it is verified and opened.`
  else if (mode === "mint" && paused) problem = "Minting is paused for this worldview. Redeeming still works."
  else if (mode === "mint" && value < worldview.minMint) problem = `The minimum mint is ${formatUsd(worldview.minMint)}.`
  else if (mode === "mint" && room !== undefined && value > room) problem = `This worldview has room for ${formatUsd(room)} more under its ${formatUsd(depositCap ?? 0)} cap.`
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
          if (locked) return
          setMode(next)
          setDemoMessage(undefined)
        }}
      >
        <TabsList className="w-full">
          <TabsTrigger value="mint" disabled={locked}>
            Mint
          </TabsTrigger>
          <TabsTrigger value="redeem" disabled={locked}>
            Redeem
          </TabsTrigger>
        </TabsList>

        <div className="mt-4">
          <div className="flex items-baseline justify-between gap-4">
            <label htmlFor="amount" className="text-sm text-muted-foreground">
              {mode === "mint" ? "You pay (USDC)" : `You redeem (${worldview.symbol})`}
            </label>
            {holdings && <Balance mode={mode} holdings={holdings} symbol={symbol} navPerShare={price} onMax={locked ? undefined : setAmount} />}
          </div>
          <Input
            id="amount"
            inputMode="decimal"
            autoComplete="off"
            disabled={locked}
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
          locked={locked}
          onSubmission={setSubmission}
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
      {submission && (
        <p aria-live="polite" className="mt-3 text-sm text-pretty">
          {submission.receipt}
        </p>
      )}
    </div>
  )
}

/** A submitted trade's receipt; `inFlight` while the wallet signs or the cluster confirms. */
type Submission = { inFlight: boolean; receipt: React.ReactNode }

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
  /** Absent while a trade is in flight. */
  onMax?: (amount: string) => void
}) {
  if (mode === "mint") return <span className="font-mono text-sm text-muted-foreground tabular-nums">{formatUsd(holdings.usdc)} USDC</span>
  return (
    <span className="flex items-baseline gap-2 font-mono text-sm text-muted-foreground tabular-nums">
      {formatAmount(holdings.shares)} {symbol}
      {navPerShare !== undefined && ` · ${formatUsd(holdings.shares * navPerShare)}`}
      {holdings.shares > 0 && onMax && (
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

/**
 * Review, then confirm. Review simulates against mainnet and shows the exact amount and the exact
 * floor; Confirm signs a transaction with that same floor. The submission and its receipt live in
 * the parent, which locks the form while it is in flight.
 */
function LiveTrade({
  account,
  worldview,
  mode,
  atoms,
  problem,
  locked,
  onSubmission,
  onDone,
}: {
  account: UiWalletAccount
  worldview: Worldview
  mode: Mode
  atoms: bigint
  problem: string | undefined
  /** Another trade is in flight (for example, sent before the wallet switched accounts). */
  locked: boolean
  onSubmission: (submission: Submission | undefined) => void
  onDone: () => void
}) {
  const signer = useWalletAccountTransactionSendingSigner(account, "solana:mainnet")
  const [reviewed, setReviewed] = useState<Reviewed>()
  const [phase, setPhase] = useState<"idle" | "reviewing" | "signing" | "confirming">("idle")
  const [message, setMessage] = useState<string>()
  const unit = mode === "mint" ? worldview.symbol : "USDC"
  const estimate = (amount: bigint) => (mode === "mint" ? `${formatAmount(atomsToNumber(amount))} ${unit}` : formatUsd(atomsToNumber(amount)))

  async function review() {
    setPhase("reviewing")
    setMessage(undefined)
    onSubmission(undefined)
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
    onSubmission({ inFlight: true, receipt: "Confirm in your wallet." })
    let sent: string | undefined
    try {
      const outcome = await sendTrade(browserRpc(), current.trade, (signature) => {
        sent = signature
        setPhase("confirming")
        onSubmission({ inFlight: true, receipt: <>Submitted. Waiting for confirmation. <TxLink signature={signature} /></> })
      })
      onSubmission({
        inFlight: false,
        receipt:
          outcome.status === "confirmed" ? (
            <>
              {mode === "mint" ? `Minted about ${estimate(current.trade.out)}.` : `Redeemed for about ${estimate(current.trade.out)}.`} <TxLink signature={outcome.signature} />
            </>
          ) : (
            <>
              Submitted, but its status could not be read yet. Check the transaction before trading again. <TxLink signature={outcome.signature} />
            </>
          ),
      })
      onDone()
    } catch (error) {
      if (error instanceof WalletRejectedError) {
        // Nothing was sent: the same review can be confirmed again.
        onSubmission(undefined)
        setMessage(error.message)
      } else if (error instanceof TradeFailedError) {
        onSubmission({ inFlight: false, receipt: <>{error.message} <TxLink signature={error.signature} /></> })
      } else if (sent) {
        onSubmission({ inFlight: false, receipt: <>Submitted, but its status could not be read. Check the transaction before trading again. <TxLink signature={sent} /></> })
      } else {
        // The wallet may have sent it (SubmissionUnknownError), or building it failed.
        onSubmission({ inFlight: false, receipt: error instanceof Error ? error.message : String(error) })
      }
      if (!(error instanceof WalletRejectedError)) onDone()
    } finally {
      setPhase("idle")
      // Anything but a decline needs a fresh review before another trade.
      setReviewed((previous) => (previous === current ? undefined : previous))
    }
  }

  const verb = mode === "mint" ? "mint" : "redeem"
  const busy = phase !== "idle"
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
            <dd className="font-mono font-medium tabular-nums">{estimate(reviewed.trade.out)}</dd>
          </div>
          <div className="flex justify-between gap-4 py-2">
            <dt className="text-muted-foreground">Or at least (signed)</dt>
            <dd className="font-mono tabular-nums">{exactAmount(reviewed.trade.minOut, unit)}</dd>
          </div>
        </dl>
      )}
      <Button size="lg" className="mt-5 h-11 w-full text-base" disabled={problem !== undefined || busy || (locked && phase === "idle")} onClick={() => (reviewed ? confirm(reviewed) : review())}>
        {label}
      </Button>
      <p aria-live="polite" className="mt-3 text-sm text-pretty text-muted-foreground">
        {message ??
          problem ??
          (reviewed
            ? "Checked against mainnet just now. The transaction refuses less than the minimum above."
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
