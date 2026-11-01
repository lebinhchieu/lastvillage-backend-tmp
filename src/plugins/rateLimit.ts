import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from '../domain/errors.ts';
import type { LimitRule } from '../platform/config.ts';

/** Registers the plugin without a global limit; routes opt in through `makeLimiter`. */
export async function registerRateLimit(app: FastifyInstance): Promise<void> {
  await app.register(rateLimit, { global: false });
}

export type LimitKey = (request: FastifyRequest) => string;

/** Default key: the client IP. Behind a proxy `request.ip` follows `TRUST_PROXY_HOPS` only. */
export const byIp: LimitKey = (request) => request.ip;

/**
 * Builds one route hook that applies every rule to one key (for example 10 per minute and 300 per
 * hour). The plugin allows only one limiter per route through `config`, so rules with two windows,
 * and a bucket shared by two routes (R6 and R7), use this hook instead. Build it once and give the
 * same hook to every route that shares the bucket. Add it as `onRequest` (per IP) or as
 * `preValidation` (per account, after auth). An exceeded rule throws `rate_limited` (429).
 */
export function makeLimiter(app: FastifyInstance, rules: LimitRule[], key: LimitKey = byIp) {
  const checks = rules.map((rule) =>
    app.createRateLimit({ max: rule.max, timeWindow: rule.windowMs, keyGenerator: key }),
  );
  return async (request: FastifyRequest): Promise<void> => {
    for (const check of checks) {
      const result = await check(request);
      if (!result.isAllowed && result.isExceeded) {
        const retryAfterSec = Math.max(1, result.ttlInSeconds);
        throw new AppError('rate_limited', 429, 'Too many requests', { retryAfterSec });
      }
    }
  };
}
