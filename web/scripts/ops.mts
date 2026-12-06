/**
 * Mainnet operations for the MacroMemes program. Every command builds and simulates its
 * transaction; add --send to send it.
 *
 *   pnpm ops plan                        what each worldview needs, and what is ready
 *   pnpm ops init <SYMBOL> [--send]      initialize a worldview (the payer must be the upgrade authority)
 *   pnpm ops table [--send]              create the shared address lookup table, or add missing addresses
 *   pnpm ops mint <SYMBOL> <USDC> [--send]
 *   pnpm ops redeem <SYMBOL> <SHARES|all> [--send]
 *   pnpm ops rebalance <SYMBOL> [--send] (signed by the keeper key)
 *   pnpm ops keeper [--send]             rebalance every worldview whose legs or collateral drifted
 *   pnpm ops nav <SYMBOL>
 *
 * Environment: RPC_URL (default: public mainnet), KEYPAIR (default: ../.local/keys/payer.json),
 * KEEPER_KEYPAIR (default: ../.local/keys/keeper.json), or KEEPER_SECRET (the keypair's JSON, for CI).
 *
 * The payer key becomes the worldview's admin; the keeper key its keeper. Mint and redeem send with a floor of 99%
 * of what their simulation delivered. One lookup table serves every worldview; `table` is safe to
 * rerun and only adds the addresses it is missing.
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
import { getCreateAssociatedTokenIdempotentInstructionAsync, getTokenDecoder } from "@solana-program/token"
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
import { ATOMS_PER_USDC, PHOENIX_PROGRAM_ID, PROGRAM_ID, USDC_MINT } from "@/lib/program/constants"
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
const KEEPER_KEYPAIR = process.env.KEEPER_KEYPAIR ?? resolve(import.meta.dirname, "../../.local/keys/keeper.json")
const DEPLOYMENT = resolve(import.meta.dirname, "../src/lib/program/deployment.json")
/** Solana's packet limit for a serialized transaction. */
const MAX_TRANSACTION_BYTES = 1232
const PRIORITY_MICRO_LAMPORTS = 50_000n

const rpc = createSolanaRpc(RPC_URL)
const send = process.argv.includes("--send")
const [command, ...args] = process.argv.slice(2).filter((arg) => arg !== "--send")

/** The shared lookup table that every worldview's transactions use. */
type Deployment = { lookupTable: Address | null }
const readDeployment = (): Deployment => JSON.parse(readFileSync(DEPLOYMENT, "utf8"))

async function payer(): Promise<KeyPairSigner> {
  return createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(readFileSync(KEYPAIR, "utf8"))))
}

/** Signs rebalances only. CI passes the key in KEEPER_SECRET rather than a file. */
async function keeper(): Promise<KeyPairSigner> {
  const secret = process.env.KEEPER_SECRET ?? readFileSync(KEEPER_KEYPAIR, "utf8")
  return createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(secret)))
}

function worldviewArg(): Worldview {
  const worldview = args[0] && findWorldview(args[0])
  if (!worldview) throw new Error(`Unknown worldview "${args[0] ?? ""}". Use one of: ${WORLDVIEWS.map((w) => w.symbol).join(", ")}`)
  return worldview
}

/** The worldview's accounts. Once it is initialized, its legs come from its account on chain, so a
 * change to `worldviews.ts` cannot desynchronize trading commands. */
async function context(worldview: Worldview) {
  const exchange = await fetchExchange()
  const configured = await worldviewAccounts(worldview.symbol, programLegs(worldview, exchange), exchange)
  const { value } = await rpc.getAccountInfo(configured.worldview, { encoding: "base64" }).send()
  if (!value) return { exchange, accounts: configured, initialized: false }
  const state = worldviewCodec.decode(getBase64Encoder().encode(value.data[0]))
  const legs = state.legs.slice(0, state.legCount)
  return { exchange, accounts: await worldviewAccounts(worldview.symbol, legs, exchange), initialized: true }
}

async function lookupTables(): Promise<Record<Address, Address[]>> {
  const table = readDeployment().lookupTable
  if (!table) return {}
  const account = await fetchAddressLookupTable(rpc, table)
  return { [table]: [...account.data.addresses] }
}

/** Builds, signs and simulates a transaction; sends it with --send. `watch` is a token account whose
 * balance after the simulation is returned, so callers can set a floor from the quote. */
async function run(
  label: string,
  signer: KeyPairSigner,
  instructions: Instruction[],
  tables: Record<Address, Address[]> = {},
  options: {
    watch?: Address
    sendInstructions?: (simulated: bigint) => Instruction[]
    /** Decides from the simulation whether to send; by default, send whenever --send is given. */
    worthSending?: (logs: readonly string[]) => boolean
  } = {},
) {
  const build = async (units: number, body: Instruction[]) => {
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
            ...body,
          ],
          m,
        ),
      (m) => compressTransactionMessageUsingAddressLookupTables(m, tables),
    )
    return signTransactionMessageWithSigners(message)
  }

  let transaction = await build(1_400_000, instructions)
  const wire = getBase64EncodedWireTransaction(transaction)
  const bytes = getBase64Encoder().encode(wire).length
  console.log(`${label}: ${bytes} bytes${bytes > MAX_TRANSACTION_BYTES ? " (too large: create the lookup table first)" : ""}`)
  const { value: simulation } = await rpc
    .simulateTransaction(wire, {
      encoding: "base64",
      sigVerify: false,
      replaceRecentBlockhash: true,
      accounts: { addresses: options.watch ? [options.watch] : [], encoding: "base64" },
    })
    .send()
  if (simulation.err) {
    console.log(simulation.logs?.slice(-12).join("\n"))
    throw new Error(`${label} fails in simulation: ${JSON.stringify(simulation.err, (_, v) => (typeof v === "bigint" ? v.toString() : v))}`)
  }
  const units = Number(simulation.unitsConsumed ?? 1_400_000n)
  console.log(`${label}: simulation ok, ${units.toLocaleString()} compute units`)
  const watched = simulation.accounts[0]
  const simulatedBalance = watched ? getTokenDecoder().decode(getBase64Encoder().encode(watched.data[0])).amount : 0n
  if (!send || (options.worthSending && !options.worthSending(simulation.logs ?? []))) return { simulation, simulatedBalance, sent: false }
  const body = options.sendInstructions ? options.sendInstructions(simulatedBalance) : instructions
  transaction = await build(Math.min(1_400_000, Math.ceil(units * 1.15) + 1_000), body)
  const rpcSubscriptions = createSolanaRpcSubscriptions(RPC_URL.replace(/^http/, "ws"))
  await sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions })(transaction as Parameters<ReturnType<typeof sendAndConfirmTransactionFactory>>[0], {
    commitment: "confirmed",
  })
  console.log(`${label}: confirmed https://solscan.io/tx/${getSignatureFromTransaction(transaction)}`)
  return { simulation, simulatedBalance, sent: true }
}

/** Token balance of an account, or 0 if it does not exist yet. */
async function tokenBalance(account: Address) {
  return (await exists(account)) ? BigInt((await rpc.getTokenAccountBalance(account).send()).value.amount) : 0n
}

/** Accept at most 1% less than the simulation delivered. */
const FLOOR_BPS = 9_900n
const floor = (amount: bigint) => (amount * FLOOR_BPS) / 10_000n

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
  const { lookupTable } = readDeployment()
  const { value: sol } = await rpc.getBalance(signer.address).send()
  const usdcAccount = await associatedTokenAddress(signer.address, USDC_MINT)
  const usdcBalance = (await exists(usdcAccount))
    ? (await rpc.getTokenAccountBalance(usdcAccount).send()).value.amount
    : "0"
  console.log(`payer ${signer.address}: ${(Number(sol) / 1e9).toFixed(4)} SOL, ${usd(BigInt(usdcBalance))} USDC`)
  console.log(`program ${PROGRAM_ID}: ${(await exists(await programDataAddress())) ? "deployed" : "not deployed"}`)
  console.log(`lookup table: ${lookupTable ?? "none"}`)
  console.log(`launch: ${LEVERAGE}x, slippage ${LAUNCH.maxSlippage * 100}%, cap $${LAUNCH.depositCap}, min mint $${LAUNCH.minMint}\n`)

  for (const worldview of WORLDVIEWS) {
    const legs = programLegs(worldview, exchange)
    const accounts = await worldviewAccounts(worldview.symbol, legs, exchange)
    const [onboarded, initialized] = await Promise.all([exists(accounts.cross), exists(accounts.worldview)])
    console.log(
      `${worldview.symbol} ${accounts.worldview}: ${onboarded ? "onboarded" : "NOT onboarded"}, ${initialized ? "initialized" : "not initialized"}`,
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

/** Phoenix's collateral mint on mainnet. Initialize creates the vaults for these mints for good. */
const PHOENIX_COLLATERAL_MINT = "PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A"

async function init(worldview: Worldview) {
  const { exchange, accounts, initialized } = await context(worldview)
  if (initialized) throw new Error(`${worldview.symbol} is already initialized`)
  if (exchange.collateralMint !== PHOENIX_COLLATERAL_MINT) {
    throw new Error(`Phoenix reports collateral mint ${exchange.collateralMint}, not ${PHOENIX_COLLATERAL_MINT}: stopping`)
  }
  const signer = await payer()
  const ix = await initializeInstruction(exchange, signer, accounts, {
    keeper: (await keeper()).address,
    leverageBps: LEVERAGE * 10_000,
    maxSlippageBps: LAUNCH.maxSlippage * 10_000,
    depositCap: BigInt(LAUNCH.depositCap * ATOMS_PER_USDC),
    minMint: BigInt(LAUNCH.minMint * ATOMS_PER_USDC),
  })
  await run(`initialize ${worldview.symbol}`, signer, [ix])
}

/** Every address any worldview's transactions use, without duplicates: rivals share their markets. */
async function allTableAddresses(): Promise<Address[]> {
  const addresses = new Set<Address>()
  for (const worldview of WORLDVIEWS) {
    const { exchange, accounts } = await context(worldview)
    for (const address of lookupTableAddresses(exchange, accounts)) addresses.add(address)
  }
  return [...addresses]
}

/** Creates the shared lookup table, or adds the addresses it is missing. A table holds 256. */
async function table() {
  const signer = await payer()
  const wanted = await allTableAddresses()
  let { lookupTable } = readDeployment()
  const present = new Set(lookupTable ? (await fetchAddressLookupTable(rpc, lookupTable)).data.addresses : [])
  const missing = wanted.filter((address) => !present.has(address))
  if (present.size + missing.length > 256) throw new Error(`The table would hold ${present.size + missing.length} addresses; the limit is 256`)
  // Each transaction stays under the packet limit with up to 20 new addresses.
  const chunks = Array.from({ length: Math.ceil(missing.length / 20) }, (_, i) => missing.slice(i * 20, i * 20 + 20))
  console.log(`lookup table ${lookupTable ?? "(new)"}: ${present.size} addresses, ${missing.length} to add`)
  if (!send) {
    console.log(`would send ${lookupTable ? 0 : 1} create and ${chunks.length} extend transactions`)
    return
  }
  if (!lookupTable) {
    const recentSlot = await rpc.getSlot({ commitment: "finalized" }).send()
    ;[lookupTable] = await findAddressLookupTablePda({ authority: signer.address, recentSlot })
    await run("create table", signer, [await getCreateLookupTableInstructionAsync({ authority: signer, payer: signer, recentSlot })])
    writeFileSync(DEPLOYMENT, `${JSON.stringify({ lookupTable }, null, 2)}\n`)
    console.log(`saved ${lookupTable} to ${DEPLOYMENT}`)
  }
  for (const [i, chunk] of chunks.entries()) {
    const extend = getExtendLookupTableInstruction({ address: lookupTable, authority: signer, payer: signer, addresses: chunk })
    await run(`extend table ${i + 1}/${chunks.length}`, signer, [extend])
  }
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
  const held = await tokenBalance(user.shares)
  const ix = (minShares: bigint) => mintInstruction(exchange, accounts, signer, user.usdc, user.shares, usdcIn, minShares)
  const { simulatedBalance } = await run(`mint ${usd(usdcIn)} of ${worldview.symbol}`, signer, [user.createShares, ix(1n)], await lookupTables(), {
    watch: user.shares,
    // Send with a floor of 99% of the shares the simulation minted.
    sendInstructions: (balance) => [user.createShares, ix(floor(balance - held))],
  })
  console.log(`quote: ${usd(simulatedBalance - held)} shares; sends with a floor of ${usd(floor(simulatedBalance - held))}`)
}

async function redeem(worldview: Worldview, amount: string) {
  const { exchange, accounts } = await context(worldview)
  const signer = await payer()
  const user = await userAccounts(signer, accounts)
  const balance = await tokenBalance(user.shares)
  const shares = amount === "all" ? balance : BigInt(Math.round(Number(amount) * ATOMS_PER_USDC))
  if (shares === 0n || shares > balance) throw new Error(`hold ${balance} share atoms; cannot redeem ${shares}`)
  const usdcBefore = await tokenBalance(user.usdc)
  const ix = (minUsdc: bigint) => redeemInstruction(exchange, accounts, signer, user.shares, user.usdc, shares, minUsdc)
  const { simulatedBalance } = await run(`redeem ${usd(shares)} shares of ${worldview.symbol}`, signer, [ix(1n)], await lookupTables(), {
    watch: user.usdc,
    // Send with a floor of 99% of the USDC the simulation paid.
    sendInstructions: (balance) => [ix(floor(balance - usdcBefore))],
  })
  console.log(`quote: ${usd(simulatedBalance - usdcBefore)} USDC; sends with a floor of ${usd(floor(simulatedBalance - usdcBefore))}`)
}

/** A rebalance does work only if it calls Phoenix (to trade or move collateral); Hawkeye reads are free. */
const callsPhoenix = (logs: readonly string[]) => logs.some((line) => line === `Program ${PHOENIX_PROGRAM_ID} invoke [2]`)

async function rebalance(worldview: Worldview) {
  const { exchange, accounts } = await context(worldview)
  const signer = await keeper()
  await run(`rebalance ${worldview.symbol}`, signer, [rebalanceInstruction(exchange, accounts, signer)], await lookupTables())
}

/** Checks every initialized worldview and rebalances those that drifted. Exits 1 if any check fails. */
async function keeperRun() {
  const signer = await keeper()
  let failed = 0
  for (const worldview of WORLDVIEWS) {
    try {
      const { exchange, accounts, initialized } = await context(worldview)
      if (!initialized) continue
      const ix = rebalanceInstruction(exchange, accounts, signer)
      const { sent } = await run(`rebalance ${worldview.symbol}`, signer, [ix], await lookupTables(), {
        worthSending: callsPhoenix,
      })
      if (!sent) console.log(`${worldview.symbol}: within band, nothing sent`)
    } catch (error) {
      failed++
      console.error(`${worldview.symbol}: ${error instanceof Error ? error.message : error}`)
    }
  }
  if (failed > 0) throw new Error(`${failed} worldview(s) failed`)
}

async function nav(worldview: Worldview) {
  const { exchange, accounts } = await context(worldview)
  const { value } = await rpc.getAccountInfo(accounts.worldview, { encoding: "base64" }).send()
  if (!value) throw new Error(`${worldview.symbol} is not initialized`)
  const state = worldviewCodec.decode(getBase64Encoder().encode(value.data[0]))
  console.log(`${worldview.symbol}: paused ${state.paused}, cap ${usd(state.depositCap)}, min mint ${usd(state.minMint)}, ${state.legCount} legs`)
  const { simulation } = await run(`view_nav ${worldview.symbol}`, await payer(), [viewNavInstruction(exchange, accounts)], await lookupTables())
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
  table,
  mint: () => mint(worldviewArg(), Number(args[1])),
  redeem: () => redeem(worldviewArg(), args[1] ?? "all"),
  rebalance: () => rebalance(worldviewArg()),
  keeper: keeperRun,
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

