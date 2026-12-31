import type { RateLimitConsumeResult, RateLimiter } from './rateLimit.types.js';

interface MemoryBucket {
  count: number;
  expiresAtMs: number;
}

export class InMemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, MemoryBucket>();
  private readonly maxEntries: number;
  private readonly nowFn: () => number;

  constructor(options?: { maxEntries?: number; nowFn?: () => number }) {
    this.maxEntries = options?.maxEntries ?? 10000;
    this.nowFn = options?.nowFn ?? (() => Date.now());
  }

  public clear(): void {
    this.buckets.clear();
  }

  private pruneExpired(nowMs: number): void {
    for (const [key, bucket] of this.buckets.entries()) {
      if (bucket.expiresAtMs <= nowMs) {
        this.buckets.delete(key);
      }
    }
  }

  public async consume(
    key: string,
    max: number,
    windowSeconds: number,
  ): Promise<RateLimitConsumeResult> {
    const nowMs = this.nowFn();
    const windowMs = windowSeconds * 1000;
    const existing = this.buckets.get(key);

    if (!existing || existing.expiresAtMs <= nowMs) {
      if (this.buckets.size >= this.maxEntries) {
        this.pruneExpired(nowMs);
        if (this.buckets.size >= this.maxEntries) {
          const oldestKey = this.buckets.keys().next().value;
          if (oldestKey !== undefined) {
            this.buckets.delete(oldestKey);
          }
        }
      }

      const expiresAtMs = nowMs + windowMs;
      this.buckets.set(key, { count: 1, expiresAtMs });

      return {
        allowed: 1 <= max,
        limit: max,
        remaining: Math.max(0, max - 1),
        retryAfterSeconds: Math.max(1, Math.ceil(windowMs / 1000)),
        resetEpochSeconds: Math.ceil(expiresAtMs / 1000),
      };
    }

    existing.count += 1;
    const remainingMs = Math.max(1, existing.expiresAtMs - nowMs);

    return {
      allowed: existing.count <= max,
      limit: max,
      remaining: Math.max(0, max - existing.count),
      retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
      resetEpochSeconds: Math.ceil(existing.expiresAtMs / 1000),
    };
  }
}
