import { createHash } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ERROR_CODES } from '../../common/constants/errorCodes.js';
import { TooManyRequestsError } from '../../common/errors/AppError.js';
import { normalizeEmail } from '../../common/utils/email.js';
import type { RateLimitRuleConfig } from '../../config/env.js';
import type { RateLimitConsumeResult, RateLimiter } from './rateLimit.types.js';

export type RateLimitKeyResolver = (req: Request, res: Response) => string | null;

export interface RateLimitBucketSpec {
  scope: string;
  rule: RateLimitRuleConfig;
  resolveKey: RateLimitKeyResolver;
}

export function hashRateLimitIdentifier(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32);
}

export function resolveClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

export function resolveNormalizedEmailKeyFromBody(req: Request): string | null {
  const body = req.body as Record<string, unknown> | undefined;
  if (!body || typeof body.email !== 'string') {
    return null;
  }
  const normalized = normalizeEmail(body.email);
  if (!normalized) {
    return null;
  }
  return hashRateLimitIdentifier(normalized);
}

export function createRateLimitMiddleware(
  rateLimiter: RateLimiter,
  buckets: ReadonlyArray<RateLimitBucketSpec>,
): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      let strictestResult: RateLimitConsumeResult | null = null;

      for (const bucket of buckets) {
        const identifier = bucket.resolveKey(req, res);
        if (!identifier) {
          continue;
        }

        const key = `rl:${bucket.scope}:${identifier}`;
        const result = await rateLimiter.consume(key, bucket.rule.max, bucket.rule.windowSeconds);

        if (!strictestResult || result.remaining < strictestResult.remaining) {
          strictestResult = result;
        }

        if (!result.allowed) {
          res.setHeader('RateLimit-Limit', String(result.limit));
          res.setHeader('RateLimit-Remaining', '0');
          res.setHeader('RateLimit-Reset', String(result.resetEpochSeconds));
          res.setHeader('Retry-After', String(result.retryAfterSeconds));

          next(
            new TooManyRequestsError(
              'Too many requests. Please try again later.',
              result.retryAfterSeconds,
              ERROR_CODES.RATE_LIMIT_EXCEEDED,
            ),
          );
          return;
        }
      }

      if (strictestResult) {
        res.setHeader('RateLimit-Limit', String(strictestResult.limit));
        res.setHeader('RateLimit-Remaining', String(strictestResult.remaining));
        res.setHeader('RateLimit-Reset', String(strictestResult.resetEpochSeconds));
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
