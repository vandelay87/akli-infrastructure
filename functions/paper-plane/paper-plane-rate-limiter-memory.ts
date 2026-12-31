import type { RateLimiter } from "./paper-plane-rate-limiter";
import { windowOf } from "./paper-plane-rate-limiter";

/** The rate limiter for tests: a count per key and window in a map. */
export const createInMemoryRateLimiter = (): RateLimiter => {
  const counts = new Map<string, number>();

  return {
    take(key, limit, nowMs) {
      const window = windowOf(limit, nowMs);
      const counter = `${key}#${window.start}`;
      const count = counts.get(counter) ?? 0;
      if (count >= limit.max)
        return Promise.resolve({ allowed: false, retryAfterSeconds: window.secondsLeft });
      counts.set(counter, count + 1);
      return Promise.resolve({ allowed: true });
    },
  };
};
