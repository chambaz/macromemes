/**
 * Mainnet operations for the MacroMemes program. Every command builds and simulates its
 * transaction; add --send to send it.
 *
 *   pnpm ops plan                        what each worldview needs, and what is ready
 *   pnpm ops init <SYMBOL> [--send]      initialize a worldview (the payer must be the upgrade authority)
 *   pnpm ops table <SYMBOL> [--send]     create the worldview's address lookup table
 *   pnpm ops mint <SYMBOL> <USDC> [--send]
 *   pnpm ops redeem <SYMBOL> <SHARES|all> [--send]
 *   pnpm ops rebalance <SYMBOL> [--send] (the payer must be the keeper)
 *   pnpm ops nav <SYMBOL>
 *
 * Environment: RPC_URL (default: public mainnet), KEYPAIR (default: ../.local/keys/payer.json).
 */
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  fetchAddressLookupTable,
  findAddressLookupTablePda,
  getCreateLookupTableInstructionAsync,
  getExtendLookupTableInstruction,
} from "@solana-program/address-lookup-table"
import { getSetComputeUnitLimitInstruction, getSetComputeUnitPriceInstruction } from "@solana-program/compute-budget"
import { getCreateAssociatedTokenIdempotentInstructionAsync } from "@solana-program/token"
import {
  appendTransactionMessageInstructions,
  compressTransactionMessageUsingAddressLookupTables,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getSignatureFromTransaction,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit"
import { LAUNCH } from "@/lib/basket"
import { fetchMarketStats } from "@/lib/phoenix"
import { associatedTokenAddress, programDataAddress } from "@/lib/program/addresses"
import { navCodec, worldviewCodec } from "@/lib/program/codecs"
import { ATOMS_PER_USDC, PROGRAM_ID, USDC_MINT } from "@/lib/program/constants"
import { exchangeMarket, fetchExchange, type Exchange } from "@/lib/program/exchange"
import {
  initializeInstruction,
  lookupTableAddresses,
  mintInstruction,
  rebalanceInstruction,
  redeemInstruction,
  viewNavInstruction,
  worldviewAccounts,
  type WorldviewAccounts,
} from "@/lib/program/instructions"
import { programLegs } from "@/lib/program/legs"
import { findWorldview, LEVERAGE, MARKETS, WORLDVIEWS, type MarketSymbol, type Worldview } from "@/lib/worldviews"

const RPC_URL = process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com"
const KEYPAIR = process.env.KEYPAIR ?? resolve(import.meta.dirname, "../../.local/keys/payer.json")
const DEPLOYMENT = resolve(import.meta.dirname, "../src/lib/program/deployment.json")
/** Solana's packet limit for a serialized transaction. */
const MAX_TRANSACTION_BYTES = 1232
const PRIORITY_MICRO_LAMPORTS = 50_000n

const rpc = createSolanaRpc(RPC_URL)
const send = process.argv.includes("--send")
const [command, ...args] = process.argv.slice(2).filter((arg) => arg !== "--send")

type Deployment = { lookupTables: Record<string, Address> }
const readDeployment = (): Deployment => JSON.parse(readFileSync(DEPLOYMENT, "utf8"))

async function payer(): Promise<KeyPairSigner> {
  return createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(KEYPAIR, "utf8"))))
}

function worldviewArg(): Worldview {
  const worldview = args[0] && findWorldview(args[0])
  if (!worldview) throw new Error(`Unknown worldview "${args[0] ?? ""}". Use one of: ${WORLDVIEWS.map((w) => w.symbol).join(", ")}`)
  return worldview
}

async function context(worldview: Worldview) {
  const exchange = await fetchExchange()
  const accounts = await worldviewAccounts(worldview.symbol, programLegs(worldview, exchange), exchange)
  return { exchange, accounts }
}

async function lookupTables(symbol: string): Promise<Record<Address, Address[]>> {
  const table = readDeployment().lookupTables[symbol]
  if (!table) return {}
  const account = await fetchAddressLookupTable(rpc, table)
  return { [table]: [...account.data.addresses] }
}

/** Builds, signs and simulates a transaction; sends it with --send. */
async function run(label: string, signer: KeyPairSigner, instructions: Instruction[], tables: Record<Address, Address[]> = {}) {
  const build = async (units: number) => {
    const { value: blockhash } = await rpc.getLatestBlockhash().send()
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(signer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) =>
        appendTransactionMessageInstructions(
          [
            getSetComputeUnitLimitInstruction({ units }),
            getSetComputeUnitPriceInstruction({ microLamports: PRIORITY_MICRO_LAMPORTS }),
            ...instructions,
          ],
          m,
        ),
      (m) => compressTransactionMessageUsingAddressLookupTables(m, tables),
    )
    return signTransactionMessageWithSigners(message)
  }

  let transaction = await build(1_400_000)
  const wire = getBase64EncodedWireTransaction(transaction)
  const bytes = getBase64Encoder().encode(wire).length
  console.log(`${label}: ${bytes} bytes${bytes > MAX_TRANSACTION_BYTES ? " (too large: create the lookup table first)" : ""}`)
  const { value: simulation } = await rpc
    .simulateTransaction(wire, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true })
    .send()
  if (simulation.err) {
    console.log(simulation.logs?.slice(-12).join("\n"))
    throw new Error(`${label} fails in simulation: ${JSON.stringify(simulation.err, (_, v) => (typeof v === "bigint" ? v.toString() : v))}`)
  }
  const units = Number(simulation.unitsConsumed ?? 1_400_000n)
  console.log(`${label}: simulation ok, ${units.toLocaleString()} compute units`)
  if (!send) return simulation
  transaction = await build(Math.min(1_400_000, Math.ceil(units * 1.15) + 1_000))
  const rpcSubscriptions = createSolanaRpcSubscriptions(RPC_URL.replace(/^http/, "ws"))
  await sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions })(transaction as Parameters<ReturnType<typeof sendAndConfirmTransactionFactory>>[0], {
    commitment: "confirmed",
  })
  console.log(`${label}: confirmed https://solscan.io/tx/${getSignatureFromTransaction(transaction)}`)
  return simulation
}

async function exists(address: Address) {
  const { value } = await rpc.getAccountInfo(address, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }).send()
  return value !== null
}

const usd = (atoms: bigint | number) => `$${(Number(atoms) / ATOMS_PER_USDC).toFixed(2)}`

/** For a mint of `usdc`, the base lots each leg's order would buy (orders round down). */
function lotsPerLeg(worldview: Worldview, exchange: Exchange, marks: Map<MarketSymbol, number>, usdc: number) {
  return worldview.legs.map((leg) => {
    const market = exchangeMarket(exchange, leg.market)
    const lotValue = (marks.get(leg.market) ?? NaN) * 10 ** -market.baseLotsDecimals
    return { leg, lotValue, lots: Math.floor((usdc * LEVERAGE * Math.abs(leg.weight)) / lotValue) }
  })
}

async function plan() {
  const exchange = await fetchExchange()
  const stats = await fetchMarketStats(Object.keys(MARKETS) as MarketSymbol[])
  const marks = new Map(Object.entries(stats).map(([symbol, stat]) => [symbol as MarketSymbol, stat.markPrice]))
  const signer = await payer()
  const deployment = readDeployment()
  const { value: sol } = await rpc.getBalance(signer.address).send()
  const usdcAccount = await associatedTokenAddress(signer.address, USDC_MINT)
  const usdcBalance = (await exists(usdcAccount))
    ? (await rpc.getTokenAccountBalance(usdcAccount).send()).value.amount
    : "0"
  console.log(`payer ${signer.address}: ${(Number(sol) / 1e9).toFixed(4)} SOL, ${usd(BigInt(usdcBalance))} USDC`)
  console.log(`program ${PROGRAM_ID}: ${(await exists(await programDataAddress())) ? "deployed" : "not deployed"}`)
  console.log(`launch: ${LEVERAGE}x, slippage ${LAUNCH.maxSlippage * 100}%, cap $${LAUNCH.depositCap}, min mint $${LAUNCH.minMint}\n`)

  for (const worldview of WORLDVIEWS) {
    const legs = programLegs(worldview, exchange)
    const accounts = await worldviewAccounts(worldview.symbol, legs, exchange)
    const [onboarded, initialized] = await Promise.all([exists(accounts.cross), exists(accounts.worldview)])
    const table = deployment.lookupTables[worldview.symbol]
    console.log(
      `${worldview.symbol} ${accounts.worldview}: ${onboarded ? "onboarded" : "NOT onboarded"}, ${initialized ? "initialized" : "not initialized"}, ${table ? `table ${table}` : "no lookup table"}`,
    )
    for (const { leg, lotValue, lots } of lotsPerLeg(worldview, exchange, marks, LAUNCH.minMint)) {
      const market = exchangeMarket(exchange, leg.market)
      const programLeg = legs[worldview.legs.indexOf(leg)]
      console.log(
        `  ${leg.market.padEnd(7)} ${String(programLeg.weightBps).padStart(6)} bps  sub ${programLeg.subaccount}  ${market.active ? "active  " : "INACTIVE"}  lot $${lotValue.toFixed(2).padStart(8)}  ${lots} lots at min mint${lots === 0 ? "  <- min mint too small" : ""}`,
      )
    }
  }
}

async function init(worldview: Worldview) {
  const { exchange, accounts } = await context(worldview)
  const signer = await payer()
  const ix = await initializeInstruction(exchange, signer, accounts, {
    keeper: signer.address,
    leverageBps: LEVERAGE * 10_000,
    maxSlippageBps: LAUNCH.maxSlippage * 10_000,
    depositCap: BigInt(LAUNCH.depositCap * ATOMS_PER_USDC),
    minMint: BigInt(LAUNCH.minMint * ATOMS_PER_USDC),
  })
  await run(`initialize ${worldview.symbol}`, signer, [ix])
}

async function table(worldview: Worldview) {
  const { exchange, accounts } = await context(worldview)
  const signer = await payer()
  const addresses = lookupTableAddresses(exchange, accounts)
  const recentSlot = await rpc.getSlot({ commitment: "finalized" }).send()
  const [tableAddress] = await findAddressLookupTablePda({ authority: signer.address, recentSlot })
  console.log(`${worldview.symbol}: lookup table ${tableAddress} with ${addresses.length} addresses`)
  const create = await getCreateLookupTableInstructionAsync({ authority: signer, payer: signer, recentSlot })
  const extend = (chunk: Address[]) =>
    getExtendLookupTableInstruction({ address: tableAddress, authority: signer, payer: signer, addresses: chunk })
  // Each transaction stays under the packet limit with up to 20 new addresses.
  const chunks = Array.from({ length: Math.ceil(addresses.length / 20) }, (_, i) => addresses.slice(i * 20, i * 20 + 20))
  if (!send) {
    console.log(`would send 1 create and ${chunks.length} extend transactions`)
    return
  }
  await run("create table", signer, [create])
  for (const [i, chunk] of chunks.entries()) await run(`extend table ${i + 1}/${chunks.length}`, signer, [extend(chunk)])
  const deployment = readDeployment()
  deployment.lookupTables[worldview.symbol] = tableAddress
  writeFileSync(DEPLOYMENT, `${JSON.stringify(deployment, null, 2)}\n`)
  console.log(`saved to ${DEPLOYMENT}`)
}

async function userAccounts(signer: KeyPairSigner, accounts: WorldviewAccounts) {
  return {
    usdc: await associatedTokenAddress(signer.address, USDC_MINT),
    shares: await associatedTokenAddress(signer.address, accounts.shareMint),
    createShares: await getCreateAssociatedTokenIdempotentInstructionAsync({
      payer: signer,
      owner: signer.address,
      mint: accounts.shareMint,
    }),
  }
}

async function mint(worldview: Worldview, usdc: number) {
  const { exchange, accounts } = await context(worldview)
  const signer = await payer()
  const user = await userAccounts(signer, accounts)
  const usdcIn = BigInt(Math.round(usdc * ATOMS_PER_USDC))
  // Fails rather than mint less than 97% of the deposit's value at launch prices: two legs' worth
  // of 1% slippage plus fees. The program also caps each order at max slippage from the index.
  const minShares = (usdcIn * 97n) / 100n
  const ix = mintInstruction(exchange, accounts, signer, user.usdc, user.shares, usdcIn, minShares)
  await run(`mint ${usd(usdcIn)} of ${worldview.symbol}`, signer, [user.createShares, ix], await lookupTables(worldview.symbol))
}

async function redeem(worldview: Worldview, amount: string) {
  const { exchange, accounts } = await context(worldview)
  const signer = await payer()
  const user = await userAccounts(signer, accounts)
  const balance = BigInt((await rpc.getTokenAccountBalance(user.shares).send()).value.amount)
  const shares = amount === "all" ? balance : BigInt(Math.round(Number(amount) * ATOMS_PER_USDC))
  if (shares === 0n || shares > balance) throw new Error(`hold ${balance} share atoms; cannot redeem ${shares}`)
  const ix = redeemInstruction(exchange, accounts, signer, user.shares, user.usdc, shares, 1n)
  await run(`redeem ${shares} share atoms of ${worldview.symbol}`, signer, [ix], await lookupTables(worldview.symbol))
}

async function rebalance(worldview: Worldview) {
  const { exchange, accounts } = await context(worldview)
  const signer = await payer()
  await run(`rebalance ${worldview.symbol}`, signer, [rebalanceInstruction(exchange, accounts, signer)], await lookupTables(worldview.symbol))
}

async function nav(worldview: Worldview) {
  const { exchange, accounts } = await context(worldview)
  const { value } = await rpc.getAccountInfo(accounts.worldview, { encoding: "base64" }).send()
  if (!value) throw new Error(`${worldview.symbol} is not initialized`)
  const state = worldviewCodec.decode(getBase64Encoder().encode(value.data[0]))
  console.log(`${worldview.symbol}: paused ${state.paused}, cap ${usd(state.depositCap)}, min mint ${usd(state.minMint)}, ${state.legCount} legs`)
  const simulation = await run(`view_nav ${worldview.symbol}`, await payer(), [viewNavInstruction(exchange, accounts)], await lookupTables(worldview.symbol))
  const data = simulation.returnData?.data[0]
  if (!data) throw new Error("view_nav returned no data")
  const view = navCodec.decode(getBase64Encoder().encode(data))
  const perShare = view.supply > 0n ? Number(view.equity) / Number(view.supply) : 1
  console.log(`equity ${usd(view.equity)}, supply ${Number(view.supply) / ATOMS_PER_USDC} shares, ${perShare.toFixed(4)} USDC a share`)
  worldview.legs.forEach((leg, i) => console.log(`  ${leg.market.padEnd(7)} ${view.legs[i].baseLots} lots, value ${usd(view.legs[i].value)}`))
}

const commands: Record<string, () => Promise<unknown>> = {
  plan,
  init: () => init(worldviewArg()),
  table: () => table(worldviewArg()),
  mint: () => mint(worldviewArg(), Number(args[1])),
  redeem: () => redeem(worldviewArg(), args[1] ?? "all"),
  rebalance: () => rebalance(worldviewArg()),
  nav: () => nav(worldviewArg()),
}

const handler = commands[command ?? ""]
if (!handler) {
  console.log(readFileSync(import.meta.filename, "utf8").split("*/")[0])
  process.exit(1)
}
handler().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})

