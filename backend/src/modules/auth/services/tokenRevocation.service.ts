import { ServiceUnavailableError } from '../../../common/errors/AppError.js';
import type { AppLogger } from '../../../infrastructure/logger/logger.js';
import type { TokenRevocationStore } from '../auth.types.js';

export interface RedisRevocationClient {
  isReady: boolean;
  set(key: string, value: string, options?: { EX?: number }): Promise<unknown>;
  mGet(keys: string[]): Promise<Array<string | null>>;
}

export class InMemoryTokenRevocationStore implements TokenRevocationStore {
  private readonly revokedJtis = new Map<string, number>();
  private readonly userRevokedBefore = new Map<string, { cutoffMs: number; expiresAtMs: number }>();

  public clear(): void {
    this.revokedJtis.clear();
    this.userRevokedBefore.clear();
  }

  public async revokeJti(jti: string, ttlSeconds: number): Promise<void> {
    if (ttlSeconds <= 0) {
      return;
    }
    this.revokedJtis.set(jti, Date.now() + ttlSeconds * 1000);
  }

  public async revokeUserTokensBefore(
    userId: string,
    revokedBeforeMs: number,
    ttlSeconds: number,
  ): Promise<void> {
    if (ttlSeconds <= 0) {
      return;
    }
    this.userRevokedBefore.set(userId, {
      cutoffMs: revokedBeforeMs,
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });
  }

  public async isTokenRevoked(jti: string, userId: string, issuedAtMs: number): Promise<boolean> {
    const now = Date.now();
    const jtiExp = this.revokedJtis.get(jti);
    if (jtiExp !== undefined) {
      if (jtiExp > now) {
        return true;
      }
      this.revokedJtis.delete(jti);
    }

    const userRecord = this.userRevokedBefore.get(userId);
    if (userRecord) {
      if (userRecord.expiresAtMs > now) {
        if (issuedAtMs <= userRecord.cutoffMs) {
          return true;
        }
      } else {
        this.userRevokedBefore.delete(userId);
      }
    }

    return false;
  }
}

export interface RedisTokenRevocationStoreOptions {
  redisClient: RedisRevocationClient | null;
  logger: AppLogger;
  failMode: 'closed' | 'memory_fallback';
  fallbackStore?: TokenRevocationStore;
}

export class RedisTokenRevocationStore implements TokenRevocationStore {
  private readonly redisClient: RedisRevocationClient | null;
  private readonly logger: AppLogger;
  private readonly failMode: 'closed' | 'memory_fallback';
  private readonly fallbackStore: TokenRevocationStore;

  constructor(options: RedisTokenRevocationStoreOptions) {
    this.redisClient = options.redisClient;
    this.logger = options.logger;
    this.failMode = options.failMode;
    this.fallbackStore = options.fallbackStore ?? new InMemoryTokenRevocationStore();
  }

  private handleRedisFailure(reason: string, error?: unknown): never {
    this.logger.error({ reason, err: error }, 'Redis token revocation operation failed');
    throw new ServiceUnavailableError('Authentication revocation store is temporarily unavailable');
  }

  public async revokeJti(jti: string, ttlSeconds: number): Promise<void> {
    if (ttlSeconds <= 0) {
      return;
    }

    if (!this.redisClient || !this.redisClient.isReady) {
      if (this.failMode === 'memory_fallback') {
        await this.fallbackStore.revokeJti(jti, ttlSeconds);
        return;
      }
      this.handleRedisFailure('redis_not_ready');
    }

    try {
      await this.redisClient.set(`auth:revoked:jti:${jti}`, '1', {
        EX: Math.max(1, Math.ceil(ttlSeconds)),
      });
    } catch (error) {
      if (this.failMode === 'memory_fallback') {
        this.logger.warn({ err: error }, 'Falling back to memory token revocation store');
        await this.fallbackStore.revokeJti(jti, ttlSeconds);
        return;
      }
      this.handleRedisFailure('redis_set_error', error);
    }
  }

  public async revokeUserTokensBefore(
    userId: string,
    revokedBeforeMs: number,
    ttlSeconds: number,
  ): Promise<void> {
    if (ttlSeconds <= 0) {
      return;
    }

    if (!this.redisClient || !this.redisClient.isReady) {
      if (this.failMode === 'memory_fallback') {
        await this.fallbackStore.revokeUserTokensBefore(userId, revokedBeforeMs, ttlSeconds);
        return;
      }
      this.handleRedisFailure('redis_not_ready');
    }

    try {
      await this.redisClient.set(`auth:revoked:user:${userId}`, String(revokedBeforeMs), {
        EX: Math.max(1, Math.ceil(ttlSeconds)),
      });
    } catch (error) {
      if (this.failMode === 'memory_fallback') {
        this.logger.warn({ err: error }, 'Falling back to memory token revocation store');
        await this.fallbackStore.revokeUserTokensBefore(userId, revokedBeforeMs, ttlSeconds);
        return;
      }
      this.handleRedisFailure('redis_set_error', error);
    }
  }

  public async isTokenRevoked(jti: string, userId: string, issuedAtMs: number): Promise<boolean> {
    if (!this.redisClient || !this.redisClient.isReady) {
      if (this.failMode === 'memory_fallback') {
        return this.fallbackStore.isTokenRevoked(jti, userId, issuedAtMs);
      }
      this.handleRedisFailure('redis_not_ready');
    }

    try {
      const [jtiFlag, userCutoffRaw] = await this.redisClient.mGet([
        `auth:revoked:jti:${jti}`,
        `auth:revoked:user:${userId}`,
      ]);

      if (jtiFlag !== null) {
        return true;
      }

      if (userCutoffRaw !== null) {
        const cutoffMs = Number(userCutoffRaw);
        if (Number.isFinite(cutoffMs) && issuedAtMs <= cutoffMs) {
          return true;
        }
      }

      return false;
    } catch (error) {
      if (this.failMode === 'memory_fallback') {
        this.logger.warn({ err: error }, 'Falling back to memory token revocation lookup');
        return this.fallbackStore.isTokenRevoked(jti, userId, issuedAtMs);
      }
      this.handleRedisFailure('redis_mget_error', error);
    }
  }
}
