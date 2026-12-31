export interface RateLimitConsumeResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  resetEpochSeconds: number;
}

export interface RateLimiter {
  consume(key: string, max: number, windowSeconds: number): Promise<RateLimitConsumeResult>;
}
