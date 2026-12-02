import {
  getAddressEncoder,
  getProgramDerivedAddress,
  getUtf8Encoder,
  type Address,
  type ReadonlyUint8Array,
} from "@solana/kit"
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  EMBER_PROGRAM_ID,
  PHOENIX_PROGRAM_ID,
  PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  UPGRADEABLE_LOADER_ID,
} from "./constants"

const text = (value: string) => getUtf8Encoder().encode(value)
const key = (value: Address) => getAddressEncoder().encode(value)

async function pda(programAddress: Address, seeds: ReadonlyUint8Array[]): Promise<Address> {
  const [derived] = await getProgramDerivedAddress({ programAddress, seeds })
  return derived
}

/** The worldview PDA, ["worldview", symbol]. It is also the Phoenix trader authority. */
export function worldviewAddress(symbol: string) {
  return pda(PROGRAM_ID, [text("worldview"), text(symbol)])
}

/** The share mint PDA, ["mint", worldview]. */
export function shareMintAddress(worldview: Address) {
  return pda(PROGRAM_ID, [text("mint"), key(worldview)])
}

export function associatedTokenAddress(owner: Address, mint: Address) {
  return pda(ASSOCIATED_TOKEN_PROGRAM_ID, [key(owner), key(TOKEN_PROGRAM_ID), key(mint)])
}

/** A Phoenix trader account PDA: ["trader", authority, [pda index 0, subaccount]]. */
export function traderAddress(authority: Address, subaccount: number) {
  return pda(PHOENIX_PROGRAM_ID, [text("trader"), key(authority), new Uint8Array([0, subaccount])])
}

/** Ember's state PDA, seeded by the Phoenix program. */
export function emberStateAddress() {
  return pda(EMBER_PROGRAM_ID, [key(PHOENIX_PROGRAM_ID), text("state")])
}

/** Ember's vault PDA, seeded by the Phoenix program. */
export function emberVaultAddress() {
  return pda(EMBER_PROGRAM_ID, [key(PHOENIX_PROGRAM_ID), text("vault")])
}

/** The program's ProgramData account, which records its upgrade authority. */
export function programDataAddress() {
  return pda(UPGRADEABLE_LOADER_ID, [key(PROGRAM_ID)])
}
