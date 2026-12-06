import { fundingOdds } from "@/lib/labels"
import { cn } from "@/lib/utils"

/**
 * Funding as odds: the favorite pays it, the underdog earns it, at the 7-day average. Neutral on
 * both sides: red and green on this site mean up and down, and neither side is good or bad.
 */
export function OddsBadge({ funding, className }: { funding: number | undefined; className?: string }) {
  if (funding === undefined) return null
  const odds = fundingOdds(funding)
  return (
    <span
      className={cn(
        "inline-block rounded-full bg-white/5 px-2.5 py-1 font-mono text-sm tabular-nums ring-1 ring-white/10 ring-inset sm:text-xs",
        className,
      )}
    >
      <span className="text-foreground">{odds.role}</span>
      <span className="text-muted-foreground"> · {odds.funding}</span>
    </span>
  )
}
