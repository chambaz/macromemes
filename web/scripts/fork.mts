/**
 * Mainnet fork test: runs the transactions `ops.ts` would send (initialize, mint, view_nav,
 * redeem) in LiteSVM, against accounts copied from mainnet just now and the deployed Phoenix,
 * Ember and Hawkeye binaries. It checks the client, live markets and compute before real money.
 *
 *   pnpm fork [SYMBOL] [USDC] [BASKET]     default: HAWK 100 (twice HAWK's minimum, so the half redeem is valid)
 *
 * The worldview's cross trader account must already exist on mainnet (onboarded). BASKET runs the
 * symbol's PDA with another worldview's legs, to measure baskets whose PDAs are not onboarded yet. The payer gets
 * a synthetic USDC balance and is made the program's upgrade authority, in the fork only.
 */
import { resolve } from "node:path"
import { getAddressLookupTableEncoder } from "@solana-program/address-lookup-table"
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget"
import {
  AccountState,
  getCreateAssociatedTokenIdempotentInstructionAsync,
  getTokenDecoder,
  getTokenEncoder,
  getTransferInstruction,
} from "@solana-program/token"
import {
  address,
  appendTransactionMessageInstructions,
  compressTransactionMessageUsingAddressLookupTables,
  createSolanaRpc,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  lamports,
  none,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit"
import { LiteSVM, FailedTransactionMetadata } from "litesvm"
import { LAUNCH } from "@/lib/basket"
import { associatedTokenAddress, programDataAddress } from "@/lib/program/addresses"
import { navCodec, worldviewCodec } from "@/lib/program/codecs"
import {
  ATOMS_PER_USDC,
  DEAD_SHARES,
  EMBER_PROGRAM_ID,
  HAWKEYE_PROGRAM_ID,
  PHOENIX_PROGRAM_ID,
  PROGRAM_ID,
  TOKEN_METADATA_PROGRAM_ID,
  UPGRADEABLE_LOADER_ID,
  USDC_MINT,
} from "@/lib/program/constants"
import { fetchExchange } from "@/lib/program/exchange"
import {
  initializeInstruction,
  lookupTableAddresses,
  createMetadataInstruction,
  mintInstruction,
  rebalanceInstruction,
  redeemInstruction,
  viewNavInstruction,
  worldviewAccounts,
} from "@/lib/program/instructions"
import { programLegs } from "@/lib/program/legs"
import { findWorldview, LEVERAGE } from "@/lib/worldviews"

const RPC_URL = process.env.RPC_URL ?? "https://api.mainnet-beta.solana.com"
const ROOT = resolve(import.meta.dirname, "../..")
const BINARIES = resolve(ROOT, "target/deploy/.cache")
const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")

const rpc = createSolanaRpc(RPC_URL)
const symbol = process.argv[2] ?? "HAWK"
const usdc = Number(process.argv[3] ?? 100)
const basket = findWorldview(process.argv[4] ?? symbol)
if (!basket) throw new Error(`Unknown worldview ${process.argv[4] ?? symbol}`)
const worldview = { ...basket, symbol }

const exchange = await fetchExchange()
const accounts = await worldviewAccounts(worldview.symbol, programLegs(worldview, exchange), exchange)
const payer: KeyPairSigner = await generateKeyPairSigner()
/** Any unused address works for the fork's lookup table. */
const LOOKUP_TABLE = (await generateKeyPairSigner()).address
const payerUsdc = await associatedTokenAddress(payer.address, USDC_MINT)
const payerShares = await associatedTokenAddress(payer.address, accounts.shareMint)

const svm = new LiteSVM()
svm.addProgramFromFile(PROGRAM_ID, resolve(ROOT, "target/deploy/macromemes.so"))
svm.addProgramFromFile(PHOENIX_PROGRAM_ID, resolve(BINARIES, "phoenix_eternal-mainnet.so"))
svm.addProgramFromFile(EMBER_PROGRAM_ID, resolve(BINARIES, "phoenix_ember_program-mainnet.so"))
svm.addProgramFromFile(HAWKEYE_PROGRAM_ID, resolve(BINARIES, "phoenix_hawkeye-mainnet.so"))
svm.addProgramFromFile(TOKEN_METADATA_PROGRAM_ID, resolve(ROOT, "programs/macromemes/tests/fixtures/mpl_token_metadata.so"))

// Copy every account the transactions touch from mainnet, at one slot.
const init = await initializeInstruction(exchange, payer, accounts, {
  keeper: payer.address,
  leverageBps: LEVERAGE * 10_000,
  maxSlippageBps: LAUNCH.maxSlippage * 10_000,
  depositCap: BigInt(LAUNCH.depositCap * ATOMS_PER_USDC),
  minMint: BigInt(worldview.minMint * ATOMS_PER_USDC),
})
const table = lookupTableAddresses(exchange, accounts)
const programs: Address[] = [PROGRAM_ID, PHOENIX_PROGRAM_ID, EMBER_PROGRAM_ID, HAWKEYE_PROGRAM_ID]
const wanted = [...new Set([...table, ...init.accounts!.map((meta) => meta.address), USDC_MINT])].filter(
  (key) => !programs.includes(key),
)
const { context, value } = await rpc.getMultipleAccounts(wanted, { encoding: "base64" }).send()
const blockTime = await rpc.getBlockTime(context.slot).send()
let copied = 0
value.forEach((account, i) => {
  if (!account || account.executable) return
  svm.setAccount({
    address: wanted[i],
    lamports: account.lamports,
    programAddress: account.owner,
    executable: false,
    data: getBase64Encoder().encode(account.data[0]),
    space: BigInt(getBase64Encoder().encode(account.data[0]).length),
  })
  copied++
})
console.log(`copied ${copied} of ${wanted.length} accounts at slot ${context.slot}`)
if (!value[wanted.indexOf(accounts.cross)]) throw new Error(`${symbol} is not onboarded on mainnet: its cross trader account is missing`)

// Phoenix checks prices against the clock, so run at mainnet's slot and time.
const epoch = await rpc.getEpochInfo().send()
const clock = svm.getClock()
clock.slot = context.slot
clock.unixTimestamp = blockTime ?? clock.unixTimestamp
clock.epoch = epoch.epoch
clock.leaderScheduleEpoch = epoch.epoch + 1n
svm.setClock(clock)
// Phoenix treats the exchange as active only if its acknowledged restart slot matches the
// cluster's last restart slot, so copy that sysvar too.
const restart = await rpc
  .getAccountInfo(address("SysvarLastRestartS1ot1111111111111111111111"), { encoding: "base64" })
  .send()
if (!restart.value) throw new Error("mainnet has no LastRestartSlot sysvar")
svm.setLastRestartSlot(new DataView(getBase64Encoder().encode(restart.value.data[0]).buffer).getBigUint64(0, true))

// Fork-only setup: payer SOL and USDC, the payer as upgrade authority, and the lookup table.
svm.airdrop(payer.address, lamports(10_000_000_000n))
svm.setAccount({
  address: payerUsdc,
  lamports: lamports(2_039_280n),
  programAddress: TOKEN_PROGRAM,
  executable: false,
  data: new Uint8Array(
    getTokenEncoder().encode({
      mint: USDC_MINT,
      owner: payer.address,
      amount: BigInt(10_000 * ATOMS_PER_USDC),
      delegate: none(),
      state: AccountState.Initialized,
      isNative: none(),
      delegatedAmount: 0n,
      closeAuthority: none(),
    }),
  ),
  space: 165n,
})
const programData = new Uint8Array(45)
programData.set([3, 0, 0, 0], 0) // UpgradeableLoaderState::ProgramData
programData[12] = 1 // Some(upgrade authority)
programData.set(getAddressEncoder().encode(payer.address), 13)
svm.setAccount({
  address: await programDataAddress(),
  lamports: lamports(1_000_000_000n),
  programAddress: UPGRADEABLE_LOADER_ID,
  executable: false,
  data: programData,
  space: 45n,
})
const tableData = new Uint8Array(
  getAddressLookupTableEncoder().encode({
    deactivationSlot: 0xffff_ffff_ffff_ffffn,
    lastExtendedSlot: context.slot - 10n,
    lastExtendedSlotStartIndex: 0,
    authority: payer.address,
    addresses: table,
  }),
)
svm.setAccount({
  address: LOOKUP_TABLE,
  lamports: lamports(1_000_000_000n),
  programAddress: address("AddressLookupTab1e1111111111111111111111111"),
  executable: false,
  data: tableData,
  space: BigInt(tableData.length),
})

async function send(label: string, instructions: Instruction[], useTable = true, feePayer: KeyPairSigner = payer) {
  svm.expireBlockhash()
  const message = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: svm.latestBlockhash(), lastValidBlockHeight: 0n }, m),
    (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units: 1_400_000 }), ...instructions], m),
    (m) => (useTable ? compressTransactionMessageUsingAddressLookupTables(m, { [LOOKUP_TABLE]: table }) : m),
  )
  const transaction = await signTransactionMessageWithSigners(message)
  const bytes = getBase64Encoder().encode(getBase64EncodedWireTransaction(transaction)).length
  const solBefore = svm.getBalance(payer.address) ?? 0n
  const result = svm.sendTransaction(transaction)
  if (result instanceof FailedTransactionMetadata) {
    console.log(result.meta().logs().join("\n"))
    throw new Error(`${label} failed: ${result.err()}`)
  }
  const spent = Number(solBefore - (svm.getBalance(payer.address) ?? 0n)) / 1e9
  console.log(`${label}: ok, ${result.computeUnitsConsumed().toLocaleString()} CU, ${bytes} bytes, ${spent.toFixed(5)} SOL`)
  return result
}

const balance = (key: Address) => {
  const account = svm.getAccount(key)
  return account.exists ? getTokenDecoder().decode(account.data).amount : 0n
}
const usd = (atoms: bigint) => `$${(Number(atoms) / ATOMS_PER_USDC).toFixed(4)}`

async function nav() {
  const result = await send("view_nav", [viewNavInstruction(exchange, accounts)])
  const view = navCodec.decode(result.returnData().data())
  console.log(`  equity ${usd(view.equity)}, supply ${usd(view.supply)} shares`)
  worldview!.legs.forEach((leg, i) => console.log(`  ${leg.market.padEnd(7)} ${view.legs[i].baseLots} lots, value ${usd(view.legs[i].value)}`))
}

await send(`initialize ${symbol}`, [init], false)
await send("create_metadata", [await createMetadataInstruction(payer, accounts, { name: symbol, symbol, uri: `https://example.com/tokens/${symbol}.json` })], false)
const createShares = await getCreateAssociatedTokenIdempotentInstructionAsync({ payer, owner: payer.address, mint: accounts.shareMint })
const usdcIn = BigInt(usdc * ATOMS_PER_USDC)
await send(`mint ${usd(usdcIn)}`, [createShares, mintInstruction(exchange, accounts, payer, payerUsdc, payerShares, usdcIn, ((usdcIn - DEAD_SHARES) * 97n) / 100n)])
const shares = balance(payerShares)
console.log(`  minted ${usd(shares)} shares; ${usd(balance(accounts.deadShares))} locked as dead shares`)
await nav()
// Straight after a mint nothing has drifted: the keeper's check should find no Phoenix call.
const rebalanced = await send("rebalance", [rebalanceInstruction(exchange, accounts, payer)])
const phoenixCalls = rebalanced.logs().filter((line) => line === `Program ${PHOENIX_PROGRAM_ID} invoke [2]`).length
const worldviewAccount = svm.getAccount(accounts.worldview)
if (!worldviewAccount.exists) throw new Error("the worldview account is missing after initialize")
const state = worldviewCodec.decode(worldviewAccount.data)
console.log(`  Phoenix calls: ${phoenixCalls} (keeper would ${phoenixCalls ? "send" : "skip"}); last rebalanced at ${state.lastRebalancedAt}`)
// Half the shares go, by a plain SPL transfer, to a wallet with SOL but no USDC account: its redeem
// must create the account for the payout.
const recipient = await generateKeyPairSigner()
svm.airdrop(recipient.address, lamports(1_000_000_000n))
const recipientShares = await associatedTokenAddress(recipient.address, accounts.shareMint)
const recipientUsdc = await associatedTokenAddress(recipient.address, USDC_MINT)
await send("transfer half the shares", [
  await getCreateAssociatedTokenIdempotentInstructionAsync({ payer, owner: recipient.address, mint: accounts.shareMint }),
  getTransferInstruction({ source: payerShares, destination: recipientShares, authority: payer, amount: shares / 2n }),
], false)
const createRecipientUsdc = await getCreateAssociatedTokenIdempotentInstructionAsync({ payer: recipient, owner: recipient.address, mint: USDC_MINT })
const redeemedHalf = await send(
  "redeem half (new wallet, no USDC account)",
  [createRecipientUsdc, redeemInstruction(exchange, accounts, recipient, recipientShares, recipientUsdc, shares / 2n, 1n)],
  true,
  recipient,
)
const returned = new DataView(redeemedHalf.returnData().data().buffer).getBigUint64(0, true)
if (returned !== balance(recipientUsdc)) throw new Error(`redeem returned ${returned}, paid ${balance(recipientUsdc)}`)
console.log(`  the new wallet received ${usd(balance(recipientUsdc))} (matches the returned amount)`)
const before = balance(payerUsdc)
await send("redeem the rest", [redeemInstruction(exchange, accounts, payer, payerShares, payerUsdc, balance(payerShares), 1n)])
console.log(`  received ${usd(balance(payerUsdc) - before + balance(recipientUsdc))} in all for ${usd(usdcIn)} deposited`)
await nav()
