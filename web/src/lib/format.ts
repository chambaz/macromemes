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
  const percent = (fraction * 100).toFixed(digits)
  return fraction > 0 ? `+${percent}%` : `${percent}%`
}

/** Short form of a wallet address, for example "5yxq…og7gN". */
export function shortAddress(address: string) {
  return `${address.slice(0, 4)}…${address.slice(-4)}`
}
