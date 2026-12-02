import { formatCompactUsd } from "@/lib/format"

/** A dollar amount in short form, or a dash when there is none yet (before a worldview is live). */
export function Amount({ value }: { value: number | undefined }) {
  if (value === undefined) return <span className="text-muted-foreground">–</span>
  return <span className="font-mono tabular-nums">{formatCompactUsd(value)}</span>
}
