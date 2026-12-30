import { createInMemoryRateLimiter } from "./paper-plane-rate-limiter-memory";
import { describeRateLimiterContract } from "./paper-plane-rate-limiter.contract";

describeRateLimiterContract("In-memory", () => Promise.resolve(createInMemoryRateLimiter()));
