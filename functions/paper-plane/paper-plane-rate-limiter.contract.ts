import { describe, expect, it } from "@jest/globals";

import type { Limit, RateLimiter } from "./paper-plane-rate-limiter";

export type RateLimiterSetup = () => Promise<RateLimiter>;

const LIMIT: Limit = { max: 3, windowSeconds: 60 };
/** 2026-01-01T00:00:00Z, the start of a 60-second window. */
const WINDOW_START = Date.UTC(2026, 0, 1);

export const describeRateLimiterContract = (name: string, setup: RateLimiterSetup): void => {
  describe(`${name} rate limiter contract`, () => {
    it("allows requests up to the limit within a window", async () => {
      const limiter = await setup();

      const allowances = [];
      for (let i = 0; i < LIMIT.max; i++)
        allowances.push(await limiter.take("player#a", LIMIT, WINDOW_START + i * 1000));

      expect(allowances).toEqual([{ allowed: true }, { allowed: true }, { allowed: true }]);
    });

    it("refuses a request over the limit, saying how many whole seconds until the window ends", async () => {
      const limiter = await setup();
      for (let i = 0; i < LIMIT.max; i++) await limiter.take("player#a", LIMIT, WINDOW_START);

      expect(await limiter.take("player#a", LIMIT, WINDOW_START + 15_500)).toEqual({
        allowed: false,
        retryAfterSeconds: 45,
      });
      expect(await limiter.take("player#a", LIMIT, WINDOW_START + 59_999)).toEqual({
        allowed: false,
        retryAfterSeconds: 1,
      });
    });

    it("starts counting again in the next window", async () => {
      const limiter = await setup();
      for (let i = 0; i <= LIMIT.max; i++) await limiter.take("player#a", LIMIT, WINDOW_START);

      expect(await limiter.take("player#a", LIMIT, WINDOW_START + 60_000)).toEqual({
        allowed: true,
      });
    });

    it("counts each key separately", async () => {
      const limiter = await setup();
      for (let i = 0; i < LIMIT.max; i++) await limiter.take("player#a", LIMIT, WINDOW_START);

      expect(await limiter.take("player#b", LIMIT, WINDOW_START)).toEqual({ allowed: true });
      expect(await limiter.take("ip#203.0.113.7", LIMIT, WINDOW_START)).toEqual({ allowed: true });
      expect(await limiter.take("player#a", LIMIT, WINDOW_START)).toMatchObject({ allowed: false });
    });
  });
};
