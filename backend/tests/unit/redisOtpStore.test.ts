import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { ServiceUnavailableError } from '../../src/common/errors/AppError.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import {
  buildOtpChallengeKey,
  buildOtpMetaKey,
  InMemoryOtpStore,
} from '../../src/modules/auth/services/inMemoryOtpStore.js';
import {
  RedisOtpStore,
  type RedisOtpClient,
} from '../../src/modules/auth/services/redisOtpStore.js';

describe('RedisOtpStore Unit Tests', () => {
  it('builds namespaced Redis keys using voxora:auth:otp:<userId>', () => {
    expect(buildOtpChallengeKey('user-123', 'registration')).toBe('voxora:auth:otp:user-123');
    expect(buildOtpMetaKey('user-123', 'registration')).toBe('voxora:auth:otp:meta:user-123');
  });

  it('fails closed with 503 ServiceUnavailableError across all operations when Redis is unavailable', async () => {
    const logger = createLogger({ appName: 'voxora-otp-unit', level: 'silent' });
    const unreadyClient: RedisOtpClient = {
      isReady: false,
      eval: vi.fn(),
      del: vi.fn(),
      hGetAll: vi.fn(),
    };

    const store = new RedisOtpStore({
      redisClient: unreadyClient,
      logger,
      failMode: 'closed',
    });

    await expect(
      store.issueInitialChallenge({
        userId: 'u1',
        purpose: 'registration',
        otpHash: 'hash1',
        ttlSeconds: 600,
        maxAttempts: 5,
        maxResends: 5,
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
    });

    await expect(
      store.assertResendEligible({
        userId: 'u1',
        purpose: 'registration',
        cooldownSeconds: 60,
        maxResends: 5,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);

    await expect(
      store.replaceChallengeForResend({
        userId: 'u1',
        purpose: 'registration',
        otpHash: 'hash2',
        ttlSeconds: 600,
        maxAttempts: 5,
        cooldownSeconds: 60,
        maxResends: 5,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);

    await expect(
      store.verifyAndConsume({
        userId: 'u1',
        purpose: 'registration',
        candidateOtpHash: 'hash1',
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);

    await expect(store.invalidateChallenge('u1', 'registration')).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
    await expect(store.clearResendState('u1')).rejects.toBeInstanceOf(ServiceUnavailableError);
    await expect(store.invalidateForUser('u1')).rejects.toBeInstanceOf(ServiceUnavailableError);
  });

  it('fails closed on Redis command errors without logging OTP hashes and cleans up partial meta on issue failure', async () => {
    const logger = createLogger({ appName: 'voxora-otp-unit', level: 'silent' });
    const errorSpy = vi.spyOn(logger, 'error');
    const delMock = vi.fn().mockResolvedValue(1);
    const evalMock = vi
      .fn()
      .mockResolvedValueOnce(1) // meta key set succeeds
      .mockRejectedValueOnce(new Error('ECONNRESET')); // challenge key set fails

    const store = new RedisOtpStore({
      redisClient: {
        isReady: true,
        eval: evalMock,
        del: delMock,
        hGetAll: vi.fn(),
      },
      logger,
      failMode: 'closed',
    });

    const sensitiveHash = 'secret-otp-hmac-digest-never-log';
    await expect(
      store.issueInitialChallenge({
        userId: 'u-partial',
        purpose: 'registration',
        otpHash: sensitiveHash,
        ttlSeconds: 600,
        maxAttempts: 5,
        maxResends: 5,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);

    expect(delMock).toHaveBeenCalledWith('voxora:auth:otp:meta:u-partial');
    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(sensitiveHash);
  });

  it('delegates to fallbackStore only when failMode is explicitly memory_fallback', async () => {
    const logger = createLogger({ appName: 'voxora-otp-unit', level: 'silent' });
    const nowMs = 1_000_000;
    const fallbackStore = new InMemoryOtpStore({ nowFn: () => nowMs });

    const store = new RedisOtpStore({
      redisClient: {
        isReady: true,
        eval: vi.fn().mockRejectedValue(new Error('Simulated Redis timeout')),
        del: vi.fn().mockRejectedValue(new Error('Simulated Redis timeout')),
        hGetAll: vi.fn().mockRejectedValue(new Error('Simulated Redis timeout')),
      },
      logger,
      failMode: 'memory_fallback',
      fallbackStore,
      nowFn: () => nowMs,
    });

    await store.issueInitialChallenge({
      userId: 'u-fb',
      purpose: 'registration',
      otpHash: 'hmac-value',
      ttlSeconds: 600,
      maxAttempts: 5,
      maxResends: 5,
    });

    const result = await store.verifyAndConsume({
      userId: 'u-fb',
      purpose: 'registration',
      candidateOtpHash: 'hmac-value',
    });
    expect(result.status).toBe('verified');
  });
});
