import { ServiceUnavailableError } from '../../common/errors/AppError.js';
import type { AppLogger } from '../logger/logger.js';
import { InMemoryRateLimiter } from './inMemoryRateLimiter.js';
import type { RateLimitConsumeResult, RateLimiter } from './rateLimit.types.js';

const RATE_LIMIT_LUA_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
return { current, pttl }
`;

export interface RedisRateLimitClient {
  isReady: boolean;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}

export interface RedisRateLimiterOptions {
  redisClient: RedisRateLimitClient | null;
  logger: AppLogger;
  failMode: 'closed' | 'memory_fallback';
  fallbackLimiter?: RateLimiter;
  nowFn?: () => number;
}

function parseLuaReply(reply: unknown, fallbackWindowMs: number): [number, number] {
  if (!Array.isArray(reply) || reply.length < 2) {
    throw new Error('Unexpected Redis Lua rate-limit reply');
  }

  const count = Number(reply[0]);
  const rawPttl = Number(reply[1]);
  if (!Number.isFinite(count) || !Number.isFinite(rawPttl)) {
    throw new Error('Invalid numeric values in Redis Lua rate-limit reply');
  }

  const pttl = rawPttl > 0 ? rawPttl : fallbackWindowMs;
  return [count, pttl];
}

export class RedisRateLimiter implements RateLimiter {
  private readonly redisClient: RedisRateLimitClient | null;
  private readonly logger: AppLogger;
  private readonly failMode: 'closed' | 'memory_fallback';
  private readonly fallbackLimiter: RateLimiter;
  private readonly nowFn: () => number;

  constructor(options: RedisRateLimiterOptions) {
    this.redisClient = options.redisClient;
    this.logger = options.logger;
    this.failMode = options.failMode;
    this.fallbackLimiter = options.fallbackLimiter ?? new InMemoryRateLimiter();
    this.nowFn = options.nowFn ?? (() => Date.now());
  }

  private async handleFailure(
    reason: string,
    key: string,
    max: number,
    windowSeconds: number,
    error?: unknown,
  ): Promise<RateLimitConsumeResult> {
    this.logger.error(
      {
        reason,
        failMode: this.failMode,
        err: error,
      },
      'Redis rate-limiter check failed',
    );

    if (this.failMode === 'memory_fallback') {
      return this.fallbackLimiter.consume(key, max, windowSeconds);
    }

    throw new ServiceUnavailableError('Rate limiting service is temporarily unavailable');
  }

  public async consume(
    key: string,
    max: number,
    windowSeconds: number,
  ): Promise<RateLimitConsumeResult> {
    if (!this.redisClient || !this.redisClient.isReady) {
      return this.handleFailure('redis_not_ready', key, max, windowSeconds);
    }

    const windowMs = windowSeconds * 1000;

    try {
      const reply = await this.redisClient.eval(RATE_LIMIT_LUA_SCRIPT, {
        keys: [key],
        arguments: [String(windowMs)],
      });
      const [count, pttlMs] = parseLuaReply(reply, windowMs);
      const nowMs = this.nowFn();

      return {
        allowed: count <= max,
        limit: max,
        remaining: Math.max(0, max - count),
        retryAfterSeconds: Math.max(1, Math.ceil(pttlMs / 1000)),
        resetEpochSeconds: Math.ceil((nowMs + pttlMs) / 1000),
      };
    } catch (error) {
      return this.handleFailure('redis_eval_error', key, max, windowSeconds, error);
    }
  }
}
