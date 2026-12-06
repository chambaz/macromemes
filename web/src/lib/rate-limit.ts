/**
 * A sliding-window limit per client: at most `limit` hits in any `windowMs`. In memory, so it holds
 * per server instance (the app runs as one).
 */
export function createRateLimit(limit: number, windowMs: number) {
  const recent = new Map<string, number[]>()
  return function allow(client: string, now = Date.now()): boolean {
    const hits = (recent.get(client) ?? []).filter((time) => now - time < windowMs)
    const ok = hits.length < limit
    if (ok) hits.push(now)
    recent.set(client, hits)
    // Forget idle clients now and then, so the map cannot grow without bound.
    if (recent.size > 10_000) {
      for (const [key, times] of recent) if (times.every((time) => now - time >= windowMs)) recent.delete(key)
    }
    return ok
  }
}
