/** USDC and shares both have 6 decimals. */
const DECIMALS = 6

export type ParsedAmount = { atoms: bigint } | { error: string }

/**
 * Parses an amount a person typed into atoms, exactly (no floating point). Accepts digits with an
 * optional dot and up to 6 decimals, such as "20", "20.5" or ".5". Anything else is refused with
 * a reason rather than guessed at: "20,50" could mean 20.50 or 2,050.
 */
export function parseAmount(text: string): ParsedAmount {
  const value = text.trim()
  if (value === "") return { error: "Enter an amount." }
  if (value.includes(",")) return { error: "Use a dot for decimals, for example 20.50." }
  const match = /^(\d*)(?:\.(\d*))?$/.exec(value)
  if (!match || (match[1] === "" && !match[2])) return { error: "Enter a number, for example 20.50." }
  const [, whole, fraction = ""] = match
  if (fraction.length > DECIMALS) return { error: `Use at most ${DECIMALS} decimal places.` }
  const atoms = BigInt(whole || "0") * 10n ** BigInt(DECIMALS) + BigInt(fraction.padEnd(DECIMALS, "0"))
  if (atoms === 0n) return { error: "Enter an amount above zero." }
  return { atoms }
}

/** Atoms as exact decimal text that `parseAmount` reads back, for example 1500000n as "1.5". */
export function atomsToText(atoms: bigint): string {
  const whole = atoms / 10n ** BigInt(DECIMALS)
  const fraction = (atoms % 10n ** BigInt(DECIMALS)).toString().padStart(DECIMALS, "0").replace(/0+$/, "")
  return fraction ? `${whole}.${fraction}` : `${whole}`
}

const cents = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/**
 * A signed minimum with its unit, rounded down to cents so it never shows more than is promised:
 * 99999999n as "99.99".
 */
export const minimumAmount = (atoms: bigint, unit: string) => `${cents.format(Number(atoms / 10n ** BigInt(DECIMALS - 2)) / 100)} ${unit}`

/** Atoms back to whole units, for comparisons and display. */
export const atomsToNumber = (atoms: bigint) => Number(atoms) / 10 ** DECIMALS
