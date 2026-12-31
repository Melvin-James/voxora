import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { ServiceUnavailableError } from '../../src/common/errors/AppError.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import { InMemoryRateLimiter } from '../../src/infrastructure/rateLimit/inMemoryRateLimiter.js';
import {
  RedisRateLimiter,
  type RedisRateLimitClient,
} from '../../src/infrastructure/rateLimit/redisRateLimiter.js';

function createAtomicMockRedisClient(nowFn: () => number): RedisRateLimitClient {
  const store = new Map<string, { count: number; expiresAtMs: number }>();

  return {
    isReady: true,
    async eval(_script, { keys, arguments: args }) {
      const key = keys[0]!;
      const windowMs = Number(args[0]!);
      const now = nowFn();
      const existing = store.get(key);

      if (!existing || existing.expiresAtMs <= now) {
        const entry = { count: 1, expiresAtMs: now + windowMs };
        store.set(key, entry);
        return [1, windowMs];
      }

      existing.count += 1;
      return [existing.count, Math.max(1, existing.expiresAtMs - now)];
    },
  };
}

describe('RedisRateLimiter and InMemoryRateLimiter', () => {
  it('enforces limits, tracks remaining/retryAfter, handles concurrent bursts, and resets after TTL expiration', async () => {
    let nowMs = 1_000_000;
    const logger = createLogger({ appName: 'voxora-rl-test', level: 'silent' });
    const mockRedis = createAtomicMockRedisClient(() => nowMs);

    const limiter = new RedisRateLimiter({
      redisClient: mockRedis,
      logger,
      failMode: 'closed',
      nowFn: () => nowMs,
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, () => limiter.consume('rl:test:ip:1.2.3.4', 3, 60)),
    );

    const allowedCount = results.filter((r) => r.allowed).length;
    const blockedCount = results.filter((r) => !r.allowed).length;
    expect(allowedCount).toBe(3);
    expect(blockedCount).toBe(2);
    expect(results[4]?.retryAfterSeconds).toBe(60);

    // Advance past window expiry
    nowMs += 61_000;
    const afterExpiry = await limiter.consume('rl:test:ip:1.2.3.4', 3, 60);
    expect(afterExpiry.allowed).toBe(true);
    expect(afterExpiry.remaining).toBe(2);
  });

  it('fails closed with 503 ServiceUnavailableError when Redis is unready or throws in closed mode', async () => {
    const logger = createLogger({ appName: 'voxora-rl-test', level: 'silent' });

    const unreadyLimiter = new RedisRateLimiter({
      redisClient: { isReady: false, eval: vi.fn() },
      logger,
      failMode: 'closed',
    });

    await expect(unreadyLimiter.consume('rl:key', 5, 60)).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
    await expect(unreadyLimiter.consume('rl:key', 5, 60)).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
    });

    const failingLimiter = new RedisRateLimiter({
      redisClient: {
        isReady: true,
        eval: vi.fn().mockRejectedValue(new Error('Upstash ECONNRESET')),
      },
      logger,
      failMode: 'closed',
    });

    await expect(failingLimiter.consume('rl:key', 5, 60)).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
  });

  it('falls back to bounded InMemoryRateLimiter only when memory_fallback is explicitly configured', async () => {
    const logger = createLogger({ appName: 'voxora-rl-test', level: 'silent' });
    let nowMs = 50_000;
    const fallback = new InMemoryRateLimiter({ maxEntries: 2, nowFn: () => nowMs });

    const limiter = new RedisRateLimiter({
      redisClient: {
        isReady: true,
        eval: vi.fn().mockRejectedValue(new Error('Redis timeout')),
      },
      logger,
      failMode: 'memory_fallback',
      fallbackLimiter: fallback,
      nowFn: () => nowMs,
    });

    expect((await limiter.consume('k1', 2, 30)).allowed).toBe(true);
    expect((await limiter.consume('k1', 2, 30)).allowed).toBe(true);
    expect((await limiter.consume('k1', 2, 30)).allowed).toBe(false);

    nowMs += 31_000;
    expect((await limiter.consume('k1', 2, 30)).allowed).toBe(true);
  });
});
