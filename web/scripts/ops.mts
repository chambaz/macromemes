/**
 * Mainnet operations for the MacroMemes program. Every command builds and simulates its
 * transaction; add --send to send it.
 *
 *   pnpm ops plan                        what each worldview needs, and what is ready
 *   pnpm ops init <SYMBOL> [--send]      initialize a worldview closed to deposits (cap 0), then verify it;
 *                                        the payer must be the upgrade authority
 *   pnpm ops verify <SYMBOL>             check a worldview's stored config, keys, mints and legs, and each leg's
 *                                        market identity as decoded on chain
 *   pnpm ops enable <SYMBOL> [--send]    verify, then open deposits up to the launch cap
 *   pnpm ops close <SYMBOL> [--send]     close deposits again (cap 0); redeems keep working
 *   pnpm ops metadata <SYMBOL> [--send]  give its share token a name and image in wallets (Metaplex)
 *   pnpm ops table [--send]              create the shared address lookup table, or add missing addresses
 *   pnpm ops mint <SYMBOL> <USDC> [--send]
 *   pnpm ops redeem <SYMBOL> <SHARES|all> [--send]
 *   pnpm ops rebalance <SYMBOL> [--send] (signed by the keeper key)
 *   pnpm ops keeper [--send]             rebalance every worldview whose legs or collateral drifted; fails if
 *                                        Phoenix turns on its deposit cooldown (then one mint blocks all redeems)
 *   pnpm ops nav <SYMBOL>
 *
 * Environment: RPC_URL (default: public mainnet), KEYPAIR (default: ../.local/keys/payer.json),
 * KEEPER_KEYPAIR (default: ../.local/keys/keeper.json), or KEEPER_SECRET (the keypair's JSON; the Railway
 * `keeper` service sets it and runs `pnpm ops keeper --send` every 15 minutes).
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
import { getCreateAssociatedTokenIdempotentInstructionAsync } from "@solana-program/token"
import {
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  getAddressDecoder,
  getBase64Encoder,
  none,
  some,
  getSignatureFromTransaction,
  sendAndConfirmTransactionFactory,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit"
import { LAUNCH } from "@/lib/basket"
import { fetchMarketStats } from "@/lib/phoenix"
import { associatedTokenAddress, programDataAddress } from "@/lib/program/addresses"
import { navCodec, worldviewCodec } from "@/lib/program/codecs"
import { SITE_URL } from "@/lib/config"
import { ATOMS_PER_USDC, PHOENIX_GLOBAL_CONFIG, PHOENIX_PROGRAM_ID, PROGRAM_ID, USDC_MINT } from "@/lib/program/constants"
import { exchangeMarket, fetchExchange, type Exchange } from "@/lib/program/exchange"
import {
  createMetadataInstruction,
  initializeInstruction,
  lookupTableAddresses,
  mintInstruction,
  rebalanceInstruction,
  redeemInstruction,
  updateConfigInstruction,
  viewNavInstruction,
  worldviewAccounts,
  type WorldviewAccounts,
} from "@/lib/program/instructions"
import { programLegs } from "@/lib/program/legs"
import {
  buildMessage,
  floor,
  liveAccounts,
  returnedAmount,
  lookupTables,
  MAX_COMPUTE_UNITS,
  sendUnits,
  simulate,
  SimulationError,
} from "@/lib/program/transaction"
import { findWorldview, LEVERAGE, MARKETS, WORLDVIEWS, type MarketSymbol, type Worldview } from "@/lib/worldviews"

const RPC_URL = process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com"
const KEYPAIR = process.env.KEYPAIR ?? resolve(import.meta.dirname, "../../.local/keys/payer.json")
const KEEPER_KEYPAIR = process.env.KEEPER_KEYPAIR ?? resolve(import.meta.dirname, "../../.local/keys/keeper.json")
const DEPLOYMENT = resolve(import.meta.dirname, "../src/lib/program/deployment.json")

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

/** The worldview's accounts. Once it is initialized, its legs come from chain (see liveAccounts). */
async function context(worldview: Worldview) {
  const exchange = await fetchExchange()
  return { exchange, ...(await liveAccounts(rpc, worldview, exchange)) }
}

/** Builds and simulates a transaction (unsigned); signs and sends it with --send. `sendInstructions`
 * balance after the simulation is returned, so callers can set a floor from the quote. */
async function run(
  label: string,
  signer: KeyPairSigner,
  instructions: Instruction[],
  tables: Record<Address, Address[]> = {},
  options: {
    /** The instructions to send, built from the simulation (for example with a floor from it). */
    sendInstructions?: (simulation: Awaited<ReturnType<typeof simulate>>) => Instruction[]
    /** Decides from the simulation whether to send; by default, send whenever --send is given. */
    worthSending?: (logs: readonly string[]) => boolean
  } = {},
) {
  const build = async (units: number, body: Instruction[]) => buildMessage(rpc, signer, body, tables, units)
  let simulation
  try {
    simulation = await simulate(rpc, await build(MAX_COMPUTE_UNITS, instructions))
  } catch (error) {
    if (error instanceof SimulationError) console.log(error.logs.slice(-12).join("\n"))
    throw new Error(`${label} fails in simulation: ${error instanceof Error ? error.message : error}`)
  }
  console.log(`${label}: simulation ok, ${simulation.units.toLocaleString()} compute units, ${simulation.bytes} bytes`)
  if (!send || (options.worthSending && !options.worthSending(simulation.logs))) return { simulation, sent: false }
  const body = options.sendInstructions ? options.sendInstructions(simulation) : instructions
  const transaction = await signTransactionMessageWithSigners(await build(sendUnits(simulation.units), body))
  const rpcSubscriptions = createSolanaRpcSubscriptions(RPC_URL.replace(/^http/, "ws"))
  await sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions })(transaction as Parameters<ReturnType<typeof sendAndConfirmTransactionFactory>>[0], {
    commitment: "confirmed",
  })
  console.log(`${label}: confirmed https://solscan.io/tx/${getSignatureFromTransaction(transaction)}`)
  return { simulation, sent: true }
}

/** Token balance of an account, or 0 if it does not exist yet. */
async function tokenBalance(account: Address) {
  return (await exists(account)) ? BigInt((await rpc.getTokenAccountBalance(account).send()).value.amount) : 0n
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
  const { lookupTable } = readDeployment()
  const { value: sol } = await rpc.getBalance(signer.address).send()
  const usdcAccount = await associatedTokenAddress(signer.address, USDC_MINT)
  const usdcBalance = (await exists(usdcAccount))
    ? (await rpc.getTokenAccountBalance(usdcAccount).send()).value.amount
    : "0"
  console.log(`payer ${signer.address}: ${(Number(sol) / 1e9).toFixed(4)} SOL, ${usd(BigInt(usdcBalance))} USDC`)
  console.log(`program ${PROGRAM_ID}: ${(await exists(await programDataAddress())) ? "deployed" : "not deployed"}`)
  console.log(`lookup table: ${lookupTable ?? "none"}`)
  console.log(`launch: ${LEVERAGE}x, slippage ${LAUNCH.maxSlippage * 100}%, cap $${LAUNCH.depositCap}, min mint per pair\n`)

  for (const worldview of WORLDVIEWS) {
    const legs = programLegs(worldview, exchange)
    const accounts = await worldviewAccounts(worldview.symbol, legs, exchange)
    const [onboarded, initialized] = await Promise.all([exists(accounts.cross), exists(accounts.worldview)])
    console.log(
      `${worldview.symbol} ${accounts.worldview}: ${onboarded ? "onboarded" : "NOT onboarded"}, ${initialized ? "initialized" : "not initialized"}`,
    )
    for (const { leg, lotValue, lots } of lotsPerLeg(worldview, exchange, marks, worldview.minMint)) {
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
  // Initialize stores the legs for good: check each against its market on chain before signing.
  const identity = await marketIdentityProblems(worldview, accounts.legs)
  if (identity.length > 0) throw new Error(`${worldview.symbol} legs do not match their markets on chain:\n  ${identity.join("\n  ")}`)
  console.log(`${worldview.symbol}: ${accounts.legs.length} legs match their markets on chain`)
  const signer = await payer()
  const ix = await initializeInstruction(exchange, signer, accounts, {
    keeper: (await keeper()).address,
    leverageBps: LEVERAGE * 10_000,
    maxSlippageBps: LAUNCH.maxSlippage * 10_000,
    // Closed to deposits until `verify` passes and `enable` opens it.
    depositCap: 0n,
    minMint: BigInt(worldview.minMint * ATOMS_PER_USDC),
  })
  const { sent } = await run(`initialize ${worldview.symbol}`, signer, [ix])
  if (sent) await verify(worldview)
}

/**
 * Checks a worldview's stored state against what the app intends: config, keys, mints and each leg
 * (asset, order book, spline, weight, subaccount), and that each order book is a live Phoenix
 * account. Initialize stores these for good, so run this before seeding any money.
 */
async function verify(worldview: Worldview) {
  const exchange = await fetchExchange()
  const live = await liveAccounts(rpc, worldview, exchange)
  if (!live.initialized || !live.state) throw new Error(`${worldview.symbol} is not initialized`)
  const { state } = live
  const expected = await worldviewAccounts(worldview.symbol, programLegs(worldview, exchange), exchange)
  const problems: string[] = []
  const check = (what: string, actual: unknown, wanted: unknown) => {
    if (String(actual) !== String(wanted)) problems.push(`${what}: stored ${actual}, expected ${wanted}`)
  }
  check("admin", state.admin, (await payer()).address)
  check("keeper", state.keeper, (await keeper()).address)
  check("share mint", state.shareMint, expected.shareMint)
  check("USDC vault", state.vaultUsdc, expected.vaultUsdc)
  check("collateral vault", state.vaultCollateral, expected.vaultCollateral)
  check("collateral mint", exchange.collateralMint, PHOENIX_COLLATERAL_MINT)
  check("leverage", state.leverageBps, LEVERAGE * 10_000)
  check("max slippage", state.maxSlippageBps, LAUNCH.maxSlippage * 10_000)
  const launchCap = BigInt(LAUNCH.depositCap * ATOMS_PER_USDC)
  if (state.depositCap !== 0n && state.depositCap !== launchCap) problems.push(`deposit cap: stored ${state.depositCap}, expected 0 or ${launchCap}`)
  check("min mint", state.minMint, BigInt(worldview.minMint * ATOMS_PER_USDC))
  check("leg count", state.legCount, expected.legs.length)
  expected.legs.forEach((leg, i) => {
    const stored = state.legs[i]
    for (const field of ["assetId", "orderbook", "spline", "weightBps", "subaccount"] as const) {
      check(`leg ${i} (${worldview.legs[i].market}) ${field}`, stored[field], leg[field])
    }
  })
  problems.push(...(await marketIdentityProblems(worldview, state.legs.slice(0, state.legCount))))
  if (problems.length > 0) throw new Error(`${worldview.symbol} does not match:\n  ${problems.join("\n  ")}`)
  console.log(`${worldview.symbol}: verified config, keys, mints and ${expected.legs.length} legs; deposits ${state.depositCap === 0n ? "closed" : "open"}`)
}

/**
 * Checks each stored leg against its market as Phoenix stores it on chain, independently of
 * Phoenix's HTTP API (which initialize took the legs from): the order book's symbol and asset ID,
 * and the spline's link back to that order book. Layouts (phoenix-rise OrderbookHeader and
 * SplineCollectionHeaderLayout) were checked against mainnet GOLD:
 *   order book: asset_id u32 at byte 32, asset_symbol [u8; 16] at byte 40
 *   spline:     market [u8; 32] at byte 8, asset_symbol [u8; 16] at byte 40
 */
async function marketIdentityProblems(worldview: Worldview, legs: { assetId: number; orderbook: Address; spline: Address }[]) {
  const problems: string[] = []
  const read = async (keys: Address[]) =>
    (await rpc.getMultipleAccounts(keys, { encoding: "base64", dataSlice: { offset: 0, length: 56 } }).send()).value
  const [books, splines] = await Promise.all([read(legs.map((leg) => leg.orderbook)), read(legs.map((leg) => leg.spline))])
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).replace(/\0+$/, "")
  legs.forEach((leg, i) => {
    const market = worldview.legs[i].market
    const book = books[i]
    const spline = splines[i]
    if (book?.owner !== PHOENIX_PROGRAM_ID || spline?.owner !== PHOENIX_PROGRAM_ID) {
      problems.push(`leg ${i} (${market}): order book or spline is not a Phoenix account`)
      return
    }
    const bookBytes = getBase64Encoder().encode(book.data[0])
    const splineBytes = getBase64Encoder().encode(spline.data[0])
    const assetId = new DataView(bookBytes.buffer, bookBytes.byteOffset).getUint32(32, true)
    if (text(bookBytes.slice(40, 56)) !== market) problems.push(`leg ${i}: order book is ${text(bookBytes.slice(40, 56))} on chain, expected ${market}`)
    if (assetId !== leg.assetId) problems.push(`leg ${i} (${market}): order book asset ${assetId} on chain, stored ${leg.assetId}`)
    if (getAddressDecoder().decode(splineBytes.slice(8, 40)) !== leg.orderbook) problems.push(`leg ${i} (${market}): spline belongs to another order book`)
    if (text(splineBytes.slice(40, 56)) !== market) problems.push(`leg ${i}: spline is ${text(splineBytes.slice(40, 56))} on chain, expected ${market}`)
  })
  return problems
}

/** Verifies the worldview, then opens it to deposits up to the launch cap. */
async function enable(worldview: Worldview) {
  await verify(worldview)
  const { accounts } = await context(worldview)
  const signer = await payer()
  const cap = BigInt(LAUNCH.depositCap * ATOMS_PER_USDC)
  const ix = updateConfigInstruction(accounts, signer, { paused: none(), admin: none(), keeper: none(), depositCap: some(cap), minMint: none(), maxSlippageBps: none() })
  await run(`enable ${worldview.symbol} (cap ${usd(cap)})`, signer, [ix])
}

/** Closes deposits (cap 0), as before `enable`. Holders can still redeem. */
async function close(worldview: Worldview) {
  const { accounts, initialized } = await context(worldview)
  if (!initialized) throw new Error(`${worldview.symbol} is not initialized`)
  const signer = await payer()
  const ix = updateConfigInstruction(accounts, signer, { paused: none(), admin: none(), keeper: none(), depositCap: some(0n), minMint: none(), maxSlippageBps: none() })
  await run(`close ${worldview.symbol} (cap 0)`, signer, [ix])
}

/** Wallets show the share token with this name, ticker and the image in its metadata JSON. */
async function metadata(worldview: Worldview) {
  const { accounts, initialized } = await context(worldview)
  if (!initialized) throw new Error(`${worldview.symbol} is not initialized`)
  const signer = await payer()
  const uri = `${SITE_URL}/tokens/${worldview.symbol.toLowerCase()}/metadata.json`
  const response = await fetch(uri)
  if (!response.ok) throw new Error(`${uri} answers ${response.status}: deploy the site first`)
  const ix = await createMetadataInstruction(signer, accounts, { name: worldview.name, symbol: worldview.ticker, uri })
  await run(`metadata ${worldview.symbol} (${worldview.name}, ${worldview.ticker}, ${uri})`, signer, [ix])
}

/** Phoenix's global config field `deposit_cooldown_period_in_slots`, at byte 512 (checked against quote_decimals at 505). */
async function depositCooldownSlots(): Promise<bigint> {
  const { value } = await rpc.getAccountInfo(PHOENIX_GLOBAL_CONFIG, { encoding: "base64", dataSlice: { offset: 505, length: 15 } }).send()
  if (!value) throw new Error("Phoenix global config not found")
  const bytes = getBase64Encoder().encode(value.data[0])
  if (bytes[0] !== 6) throw new Error("Phoenix global config layout changed: quote_decimals is not at byte 505")
  return new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(7, true)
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
    // The table's address comes from a recent slot, which must be in the node's SlotHashes. Behind a
    // load-balanced RPC the newest finalized slot may not have reached the node that runs the
    // transaction yet; any slot from the last ~512 works, so use one a little older.
    const recentSlot = (await rpc.getSlot({ commitment: "finalized" }).send()) - 20n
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
  const create = (mint: Address) => getCreateAssociatedTokenIdempotentInstructionAsync({ payer: signer, owner: signer.address, mint })
  return {
    usdc: await associatedTokenAddress(signer.address, USDC_MINT),
    shares: await associatedTokenAddress(signer.address, accounts.shareMint),
    createShares: await create(accounts.shareMint),
    createUsdc: await create(USDC_MINT),
  }
}

async function mint(worldview: Worldview, usdc: number) {
  const { exchange, accounts } = await context(worldview)
  const signer = await payer()
  const user = await userAccounts(signer, accounts)
  const usdcIn = BigInt(Math.round(usdc * ATOMS_PER_USDC))
  const ix = (minShares: bigint) => mintInstruction(exchange, accounts, signer, user.usdc, user.shares, usdcIn, minShares)
  const { simulation } = await run(`mint ${usd(usdcIn)} of ${worldview.symbol}`, signer, [user.createShares, ix(1n)], await lookupTables(rpc), {
    // Send with a floor of 99% of the shares the simulation minted.
    sendInstructions: (simulated) => [user.createShares, ix(floor(returnedAmount(simulated)))],
  })
  const shares = returnedAmount(simulation)
  console.log(`quote: ${usd(shares)} shares; sends with a floor of ${usd(floor(shares))}`)
}

async function redeem(worldview: Worldview, amount: string) {
  const { exchange, accounts } = await context(worldview)
  const signer = await payer()
  const user = await userAccounts(signer, accounts)
  const balance = await tokenBalance(user.shares)
  const shares = amount === "all" ? balance : BigInt(Math.round(Number(amount) * ATOMS_PER_USDC))
  if (shares === 0n || shares > balance) throw new Error(`hold ${balance} share atoms; cannot redeem ${shares}`)
  const ix = (minUsdc: bigint) => redeemInstruction(exchange, accounts, signer, user.shares, user.usdc, shares, minUsdc)
  // The payout needs a USDC account: create it if this wallet has none.
  const { simulation } = await run(`redeem ${usd(shares)} shares of ${worldview.symbol}`, signer, [user.createUsdc, ix(1n)], await lookupTables(rpc), {
    // Send with a floor of 99% of the USDC the simulation paid.
    sendInstructions: (simulated) => [user.createUsdc, ix(floor(returnedAmount(simulated)))],
  })
  const usdcOut = returnedAmount(simulation)
  console.log(`quote: ${usd(usdcOut)} USDC; sends with a floor of ${usd(floor(usdcOut))}`)
}

/** A rebalance does work only if it calls Phoenix (to trade or move collateral); Hawkeye reads are free. */
const callsPhoenix = (logs: readonly string[]) => logs.some((line) => line === `Program ${PHOENIX_PROGRAM_ID} invoke [2]`)

async function rebalance(worldview: Worldview) {
  const { exchange, accounts } = await context(worldview)
  const signer = await keeper()
  await run(`rebalance ${worldview.symbol}`, signer, [rebalanceInstruction(exchange, accounts, signer)], await lookupTables(rpc))
}

/** Checks every initialized worldview and rebalances those that drifted. Exits 1 if any check fails. */
async function keeperRun() {
  const signer = await keeper()
  let failed = 0
  for (const worldview of WORLDVIEWS) {
    try {
      const { exchange, accounts, initialized } = await context(worldview)
      if (!initialized) continue
      // Before its first mint a worldview holds nothing, and rebalance rightly refuses it.
      const { value: supply } = await rpc.getTokenSupply(accounts.shareMint).send()
      if (supply.amount === "0") {
        console.log(`${worldview.symbol}: no shares yet, skipped`)
        continue
      }
      const ix = rebalanceInstruction(exchange, accounts, signer)
      const { sent } = await run(`rebalance ${worldview.symbol}`, signer, [ix], await lookupTables(rpc), {
        worthSending: callsPhoenix,
      })
      if (!sent) console.log(`${worldview.symbol}: within band, nothing sent`)
    } catch (error) {
      failed++
      console.error(`${worldview.symbol}: ${error instanceof Error ? error.message : error}`)
    }
  }
  // A deposit cooldown makes any mint block every withdrawal from the shared trader accounts, so
  // one minter could hold up all redeems. Phoenix mainnet has none today; fail loudly if it starts.
  const cooldown = await depositCooldownSlots()
  if (cooldown > 0n) throw new Error(`Phoenix deposit cooldown is ${cooldown} slots: pause mints (update_config) until it is 0`)
  if (failed > 0) throw new Error(`${failed} worldview(s) failed`)
}

async function nav(worldview: Worldview) {
  const { exchange, accounts } = await context(worldview)
  const { value } = await rpc.getAccountInfo(accounts.worldview, { encoding: "base64" }).send()
  if (!value) throw new Error(`${worldview.symbol} is not initialized`)
  const state = worldviewCodec.decode(getBase64Encoder().encode(value.data[0]))
  console.log(`${worldview.symbol}: paused ${state.paused}, cap ${usd(state.depositCap)}, min mint ${usd(state.minMint)}, ${state.legCount} legs`)
  const { simulation } = await run(`view_nav ${worldview.symbol}`, await payer(), [viewNavInstruction(exchange, accounts)], await lookupTables(rpc))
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
  verify: () => verify(worldviewArg()),
  enable: () => enable(worldviewArg()),
  close: () => close(worldviewArg()),
  metadata: () => metadata(worldviewArg()),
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

