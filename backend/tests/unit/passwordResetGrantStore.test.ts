import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { ServiceUnavailableError } from '../../src/common/errors/AppError.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import {
  buildPasswordResetGrantKey,
  generatePasswordResetToken,
  hashPasswordResetToken,
  InMemoryPasswordResetGrantStore,
  RedisPasswordResetGrantStore,
} from '../../src/modules/auth/services/passwordResetGrantStore.js';

describe('PasswordResetGrantStore Unit Tests', () => {
  it('generates 32-byte opaque reset tokens, hashes with SHA-256, and uses namespaced keys', () => {
    const token = generatePasswordResetToken();
    const hash1 = hashPasswordResetToken(token);
    const hash2 = hashPasswordResetToken(token);

    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(hash1).toMatch(/^[a-f0-9]{64}$/);
    expect(hash1).toBe(hash2);
    expect(hash1).not.toBe(token);
    expect(buildPasswordResetGrantKey('user-42')).toBe('voxora:auth:password-reset:grant:user-42');
  });

  it('enforces single active grant per user, single-use consumption, invalid rejection, and expiration', async () => {
    let nowMs = 1_700_000_000_000;
    const store = new InMemoryPasswordResetGrantStore({ nowFn: () => nowMs });

    const token1 = generatePasswordResetToken();
    const token2 = generatePasswordResetToken();
    const hash1 = hashPasswordResetToken(token1);
    const hash2 = hashPasswordResetToken(token2);

    await store.issueGrant({ userId: 'u1', tokenHash: hash1, ttlSeconds: 300, nowMs });
    // Issuing a new grant invalidates token1
    await store.issueGrant({ userId: 'u1', tokenHash: hash2, ttlSeconds: 300, nowMs });

    await expect(
      store.consumeGrant({ userId: 'u1', candidateTokenHash: hash1, nowMs }),
    ).resolves.toEqual({ status: 'invalid' });

    // Valid token2 consumes once and deletes immediately
    await expect(
      store.consumeGrant({ userId: 'u1', candidateTokenHash: hash2, nowMs }),
    ).resolves.toEqual({ status: 'consumed' });
    expect(store.getSnapshot('u1')).toBeNull();

    await expect(
      store.consumeGrant({ userId: 'u1', candidateTokenHash: hash2, nowMs }),
    ).resolves.toEqual({ status: 'not_found' });

    // Expiry rejects and clears grant
    const token3 = generatePasswordResetToken();
    const hash3 = hashPasswordResetToken(token3);
    await store.issueGrant({ userId: 'u1', tokenHash: hash3, ttlSeconds: 300, nowMs });
    nowMs += 301_000;
    await expect(
      store.consumeGrant({ userId: 'u1', candidateTokenHash: hash3, nowMs }),
    ).resolves.toEqual({ status: 'expired' });
    expect(store.getSnapshot('u1')).toBeNull();
  });

  it('fails closed with 503 in RedisPasswordResetGrantStore when Redis is unready or errors', async () => {
    const logger = createLogger({ appName: 'voxora-grant-unit', level: 'silent' });
    const errorSpy = vi.spyOn(logger, 'error');

    const unreadyStore = new RedisPasswordResetGrantStore({
      redisClient: { isReady: false, eval: vi.fn(), del: vi.fn() },
      logger,
      failMode: 'closed',
    });

    await expect(
      unreadyStore.issueGrant({ userId: 'u1', tokenHash: 'hash', ttlSeconds: 300 }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
    });

    const failingStore = new RedisPasswordResetGrantStore({
      redisClient: {
        isReady: true,
        eval: vi.fn().mockRejectedValue(new Error('Redis ECONNRESET')),
        del: vi.fn().mockRejectedValue(new Error('Redis ECONNRESET')),
      },
      logger,
      failMode: 'closed',
    });

    const secretHash = 'sensitive-sha256-reset-grant-hash';
    await expect(
      failingStore.consumeGrant({ userId: 'u1', candidateTokenHash: secretHash }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(failingStore.invalidateGrant('u1')).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );

    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(secretHash);
  });

  it('delegates to memory fallback only when memory_fallback is explicitly configured', async () => {
    const logger = createLogger({ appName: 'voxora-grant-unit', level: 'silent' });
    const store = new RedisPasswordResetGrantStore({
      redisClient: null,
      logger,
      failMode: 'memory_fallback',
    });

    const hash = hashPasswordResetToken(generatePasswordResetToken());
    await store.issueGrant({ userId: 'u-fb', tokenHash: hash, ttlSeconds: 300 });
    await expect(store.consumeGrant({ userId: 'u-fb', candidateTokenHash: hash })).resolves.toEqual(
      { status: 'consumed' },
    );
  });
});
