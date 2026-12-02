const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })
const price = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 5 })
const amount = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 })

export function formatUsd(value: number) {
  return usd.format(value)
}

export function formatPrice(value: number) {
  return price.format(value)
}

export function formatAmount(value: number) {
  return amount.format(value)
}

/** A signed percentage, for example "+1.24%". */
export function formatChange(fraction: number, digits = 2) {
  // Rounding first turns a tiny negative into -0, which prints as "0.00", not "-0.00".
  const rounded = Number((fraction * 100).toFixed(digits))
  return rounded > 0 ? `+${rounded.toFixed(digits)}%` : `${rounded.toFixed(digits)}%`
}

/** Short form of a wallet address, for example "5yxq…og7gN". */
export function shortAddress(address: string) {
  return `${address.slice(0, 4)}…${address.slice(-4)}`
}

/** An unsigned percentage, for example "0.26%". */
export function formatPercent(fraction: number, digits = 2) {
  return `${(fraction * 100).toFixed(digits)}%`
}

const compactUsd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 1,
})

/** A dollar amount in short form, for example "$1.2K". */
export function formatCompactUsd(value: number) {
  return compactUsd.format(value)
}
