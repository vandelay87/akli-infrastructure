/**
 * Fixed-window rate limits for Leaderboard writes. Each key (a Player ID or
 * an IP) gets a counter per window, so a new window starts from zero.
 */

export interface Limit {
  /** Requests allowed per window. */
  max: number
  windowSeconds: number
}

export type Allowance = { allowed: true } | { allowed: false; retryAfterSeconds: number }

export interface RateLimiter {
  /**
   * Counts one request against `key`, unless the key has already used up its
   * window, in which case the request is not counted and the result says how
   * long until the window ends.
   */
  take(key: string, limit: Limit, nowMs: number): Promise<Allowance>
}

/** The window `nowMs` falls in, and what to answer when it is used up. */
export function windowOf(limit: Limit, nowMs: number) {
  const windowMs = limit.windowSeconds * 1000
  const start = Math.floor(nowMs / windowMs) * windowMs
  const end = start + windowMs
  const refused: Allowance = { allowed: false, retryAfterSeconds: Math.ceil((end - nowMs) / 1000) }
  return { windowMs, start, end, refused }
}
