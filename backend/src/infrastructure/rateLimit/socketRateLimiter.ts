import type { RateLimitRuleConfig } from '../../config/env.js';
import type { RateLimiter } from './rateLimit.types.js';

export interface SocketRateLimitConfig {
  handshakeIp: RateLimitRuleConfig;
  userEvent: RateLimitRuleConfig;
  connectionEvent: RateLimitRuleConfig;
}

export class SocketRateLimitError extends Error {
  public readonly code = 'RATE_LIMIT_EXCEEDED';
  public readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number, message = 'Too many real-time requests') {
    super(message);
    this.name = 'SocketRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class SocketRateLimiter {
  constructor(
    private readonly rateLimiter: RateLimiter,
    private readonly config: SocketRateLimitConfig,
  ) {}

  public async consumeHandshake(ip: string): Promise<void> {
    const key = `rl:socket:handshake:ip:${ip || 'unknown'}`;
    const result = await this.rateLimiter.consume(
      key,
      this.config.handshakeIp.max,
      this.config.handshakeIp.windowSeconds,
    );

    if (!result.allowed) {
      throw new SocketRateLimitError(
        result.retryAfterSeconds,
        'Too many WebSocket connection attempts. Please retry shortly.',
      );
    }
  }

  public async consumeEvent(userId: string, socketId: string): Promise<void> {
    const [userResult, socketResult] = await Promise.all([
      this.rateLimiter.consume(
        `rl:socket:user:${userId}`,
        this.config.userEvent.max,
        this.config.userEvent.windowSeconds,
      ),
      this.rateLimiter.consume(
        `rl:socket:conn:${socketId}`,
        this.config.connectionEvent.max,
        this.config.connectionEvent.windowSeconds,
      ),
    ]);

    if (!userResult.allowed || !socketResult.allowed) {
      const retryAfterSeconds = Math.max(
        !userResult.allowed ? userResult.retryAfterSeconds : 1,
        !socketResult.allowed ? socketResult.retryAfterSeconds : 1,
      );
      throw new SocketRateLimitError(retryAfterSeconds);
    }
  }
}
