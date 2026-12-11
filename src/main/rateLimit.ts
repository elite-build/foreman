// A sliding-window limit per key, for the routes a computer answers to anyone who can reach it (docs/connect.md,
// slice 9): signing in with a hub ticket, starting a pairing. Behind a tunnel every request comes from cloudflared on this
// computer, so the key is the client address Cloudflare passes on, not the socket's.
import type { IncomingMessage } from 'node:http'

/** Keys kept at most; the oldest go first, so a flood of made-up addresses can't grow memory or the cost of a check. */
const MAX_KEYS = 2000

export class RateLimiter {
  private hits = new Map<string, number[]>()
  private pruned = 0

  constructor(private max: number, private windowMs: number, private now: () => number = Date.now) {}

  /** Counts a try and says whether it may go ahead. A refused try is not counted, so waiting out the window is enough. */
  take(key: string): boolean {
    const now = this.now()
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs)
    if (recent.length >= this.max) {
      this.hits.set(key, recent)
      return false
    }
    recent.push(now)
    // Re-set so the key is the newest in the map's order.
    this.hits.delete(key)
    this.hits.set(key, recent)
    if (this.hits.size > MAX_KEYS) this.trim(now)
    return true
  }

  /** Over the cap: forget keys with nothing recent (at most once a window), then the oldest until it fits. */
  private trim(now: number): void {
    if (now - this.pruned >= this.windowMs) {
      this.pruned = now
      for (const [key, list] of this.hits) if (list.every((t) => now - t >= this.windowMs)) this.hits.delete(key)
    }
    for (const key of this.hits.keys()) {
      if (this.hits.size <= MAX_KEYS) break
      this.hits.delete(key)
    }
  }
}

/** Who is asking: the address Cloudflare saw, when the request came through the tunnel, else the connection's own. */
export function clientKey(req: IncomingMessage): string {
  const forwarded = req.headers['cf-connecting-ip']
  const value = Array.isArray(forwarded) ? forwarded[0] : forwarded
  return (value && value.trim().slice(0, 64)) || req.socket.remoteAddress || 'unknown'
}
