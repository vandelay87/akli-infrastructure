import type { RateLimiter } from "./paper-plane-rate-limiter";
import { windowOf } from "./paper-plane-rate-limiter";

/** The rate limiter for tests: a count per key and window in a map. */
export const createInMemoryRateLimiter = (): RateLimiter => {
  const counts = new Map<string, number>();

  return {
    async take(key, limit, nowMs) {
      const window = windowOf(limit, nowMs);
      const counter = `${key}#${window.start}`;
      const count = counts.get(counter) ?? 0;
      if (count >= limit.max) return { allowed: false, retryAfterSeconds: window.secondsLeft };
      counts.set(counter, count + 1);
      return { allowed: true };
    },
  };
};
