/** Fixed-window rate limits for Leaderboard writes, keyed by a Player ID or an IP. */

export interface Limit {
  /** Requests allowed per window. */
  max: number;
  windowSeconds: number;
}

export type Allowance = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export interface RateLimiter {
  /**
   * Counts one request against `key`, unless the key has already used up its
   * window, in which case the request is not counted and the result says how
   * long until the window ends.
   */
  take(key: string, limit: Limit, nowMs: number): Promise<Allowance>;
}

/** The window `nowMs` falls in, and how many whole seconds are left of it. */
export const windowOf = (limit: Limit, nowMs: number) => {
  const windowMs = limit.windowSeconds * 1000;
  const start = Math.floor(nowMs / windowMs) * windowMs;
  const end = start + windowMs;
  return { windowMs, start, end, secondsLeft: Math.ceil((end - nowMs) / 1000) };
};
