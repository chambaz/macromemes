import { formatChange } from "@/lib/format"
import { cn } from "@/lib/utils"

/** A signed percentage, green when up and red when down, or a dash when unknown. */
export function Signed({ value, digits = 2, unknown = "–" }: { value: number | undefined; digits?: number; unknown?: string }) {
  if (value === undefined) return <span className="text-muted-foreground">{unknown}</span>
  return (
    <span className={cn("font-mono tabular-nums", value > 0 && "text-up", value < 0 && "text-down")}>
      {formatChange(value, digits)}
    </span>
  )
}
