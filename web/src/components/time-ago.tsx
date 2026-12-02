"use client"

import { useEffect, useState } from "react"

const relative = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" })
const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
]

function describe(seconds: number) {
  const elapsed = Math.max(0, Date.now() / 1000 - seconds)
  for (const [unit, size] of UNITS) {
    if (elapsed >= size) return relative.format(-Math.floor(elapsed / size), unit)
  }
  return "just now"
}

/** "2 hours ago", computed in the browser (the server's clock and cache would make it stale). */
export function TimeAgo({ seconds }: { seconds: number }) {
  const [text, setText] = useState<string>()
  useEffect(() => {
    const update = () => setText(describe(seconds))
    update()
    const timer = setInterval(update, 60_000)
    return () => clearInterval(timer)
  }, [seconds])
  const date = new Date(seconds * 1000)
  return (
    <time dateTime={date.toISOString()} title={date.toUTCString()}>
      {text ?? date.toISOString().slice(0, 16).replace("T", " ") + " UTC"}
    </time>
  )
}
