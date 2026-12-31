import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { ServiceUnavailableError } from '../../src/common/errors/AppError.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import {
  RedisTokenRevocationStore,
  type RedisRevocationClient,
} from '../../src/modules/auth/services/tokenRevocation.service.js';

function createMockRedisRevocationClient(): RedisRevocationClient {
  const store = new Map<string, string>();
  return {
    isReady: true,
    async set(key, value) {
      store.set(key, value);
      return 'OK';
    },
    async mGet(keys) {
      return keys.map((k) => store.get(k) ?? null);
    },
  };
}

describe('RedisTokenRevocationStore', () => {
  it('stores and detects revoked jti and user cutoff timestamps in Redis', async () => {
    const logger = createLogger({ appName: 'test', level: 'silent' });
    const store = new RedisTokenRevocationStore({
      redisClient: createMockRedisRevocationClient(),
      logger,
      failMode: 'closed',
    });

    await store.revokeJti('jti-1', 600);
    await expect(store.isTokenRevoked('jti-1', 'u1', 1000)).resolves.toBe(true);
    await expect(store.isTokenRevoked('jti-2', 'u1', 1000)).resolves.toBe(false);

    await store.revokeUserTokensBefore('u2', 5000, 600);
    await expect(store.isTokenRevoked('jti-a', 'u2', 4999)).resolves.toBe(true);
    await expect(store.isTokenRevoked('jti-b', 'u2', 5000)).resolves.toBe(true);
    await expect(store.isTokenRevoked('jti-c', 'u2', 5001)).resolves.toBe(false);
  });

  it('fails closed with 503 when Redis is unready or throws in closed mode', async () => {
    const logger = createLogger({ appName: 'test', level: 'silent' });
    const unreadyStore = new RedisTokenRevocationStore({
      redisClient: { isReady: false, set: vi.fn(), mGet: vi.fn() },
      logger,
      failMode: 'closed',
    });

    await expect(unreadyStore.revokeJti('jti-1', 60)).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
    });
    await expect(unreadyStore.isTokenRevoked('jti-1', 'u1', 1000)).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );

    const errorStore = new RedisTokenRevocationStore({
      redisClient: {
        isReady: true,
        set: vi.fn().mockRejectedValue(new Error('Redis write timeout')),
        mGet: vi.fn().mockRejectedValue(new Error('Redis read timeout')),
      },
      logger,
      failMode: 'closed',
    });

    await expect(errorStore.revokeUserTokensBefore('u1', 1000, 60)).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
    await expect(errorStore.isTokenRevoked('jti-1', 'u1', 1000)).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
  });
});
