import { cn } from "@/lib/utils"

/** A small line chart of a series, drawn as one SVG path in the current text color. */
export function Sparkline({ values, className }: { values: number[]; className?: string }) {
  const width = 120
  const height = 32
  const logs = values.map(Math.log)
  const min = Math.min(...logs)
  const range = Math.max(...logs) - min || 1
  const path = logs
    .map((value, i) => {
      const x = (i / (logs.length - 1)) * width
      const y = height - ((value - min) / range) * height
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join("")

  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true" className={cn("overflow-visible", className)}>
      <path d={path} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  )
}
