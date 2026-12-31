import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import {
  createRedisClient,
  disconnectRedis,
  type VoxoraRedisClient,
} from '../../src/database/redis/redisClient.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import { OtpService } from '../../src/modules/auth/services/otp.service.js';
import {
  buildOtpChallengeKey,
  buildOtpMetaKey,
} from '../../src/modules/auth/services/inMemoryOtpStore.js';
import {
  buildPasswordResetGrantKey,
  generatePasswordResetToken,
  hashPasswordResetToken,
  RedisPasswordResetGrantStore,
} from '../../src/modules/auth/services/passwordResetGrantStore.js';
import { RedisOtpStore } from '../../src/modules/auth/services/redisOtpStore.js';

const REDIS_TEST_URL = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379';

describe('RedisOtpStore Real Redis Integration Tests', () => {
  const logger = createLogger({ appName: 'voxora-redis-otp-int', level: 'silent' });
  const otpService = new OtpService('integration-test-otp-hmac-secret-at-least-32-chars');
  let client: VoxoraRedisClient;
  const trackedUserIds = new Set<string>();

  function newUserId(): string {
    const id = `test-user-${randomUUID()}`;
    trackedUserIds.add(id);
    return id;
  }

  beforeAll(async () => {
    client = createRedisClient(REDIS_TEST_URL, logger);
    try {
      await client.connect();
    } catch (error) {
      throw new Error(
        `Real Redis integration tests require a running Redis server at ${REDIS_TEST_URL} (set TEST_REDIS_URL or start redis:7-alpine on 127.0.0.1:6379). Cause: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  });

  afterEach(async () => {
    if (client?.isOpen && trackedUserIds.size > 0) {
      const keysToDelete: string[] = [];
      for (const userId of trackedUserIds) {
        keysToDelete.push(
          buildOtpChallengeKey(userId, 'registration'),
          buildOtpMetaKey(userId, 'registration'),
          buildOtpChallengeKey(userId, 'password_reset'),
          buildOtpMetaKey(userId, 'password_reset'),
          buildPasswordResetGrantKey(userId),
        );
      }
      await Promise.all(keysToDelete.map((key) => client.del(key)));
      trackedUserIds.clear();
    }
  });

  afterAll(async () => {
    await disconnectRedis(client, logger);
  });

  it('stores HMAC-hashed OTP challenge with 600s Redis TTL and never stores plaintext OTP', async () => {
    const store = new RedisOtpStore({ redisClient: client, logger, failMode: 'closed' });
    const userId = newUserId();
    const plaintextOtp = '482910';
    const otpHash = otpService.hashOtp('alice@example.com', 'registration', plaintextOtp);

    await store.issueInitialChallenge({
      userId,
      purpose: 'registration',
      otpHash,
      ttlSeconds: 600,
      maxAttempts: 5,
      maxResends: 5,
    });

    const challengeKey = buildOtpChallengeKey(userId);
    const storedHash = await client.hGetAll(challengeKey);
    const ttlSeconds = await client.ttl(challengeKey);

    expect(storedHash.otpHash).toBe(otpHash);
    expect(storedHash.attempts).toBe('0');
    expect(storedHash.maxAttempts).toBe('5');
    expect(storedHash.purpose).toBe('registration');
    expect(JSON.stringify(storedHash)).not.toContain(plaintextOtp);
    expect(ttlSeconds).toBeGreaterThan(590);
    expect(ttlSeconds).toBeLessThanOrEqual(600);
  });

  it('expires challenges via Redis-native TTL and rejects stale un-evicted expired records', async () => {
    let nowMs = Date.now();
    const store = new RedisOtpStore({
      redisClient: client,
      logger,
      failMode: 'closed',
      nowFn: () => nowMs,
    });

    // 1. Real Redis TTL expiration test (1-second TTL)
    const userNative = newUserId();
    const hashNative = otpService.hashOtp('native@example.com', 'registration', '111222');
    await store.issueInitialChallenge({
      userId: userNative,
      purpose: 'registration',
      otpHash: hashNative,
      ttlSeconds: 1,
      maxAttempts: 5,
      maxResends: 5,
    });

    await new Promise((resolve) => setTimeout(resolve, 1150));
    expect(await client.exists(buildOtpChallengeKey(userNative))).toBe(0);
    await expect(
      store.verifyAndConsume({
        userId: userNative,
        purpose: 'registration',
        candidateOtpHash: hashNative,
      }),
    ).resolves.toEqual({ status: 'not_found' });

    // 2. Stale data rejection when key still exists in Redis past expiresAtMs
    const userStale = newUserId();
    const hashStale = otpService.hashOtp('stale@example.com', 'registration', '333444');
    await store.issueInitialChallenge({
      userId: userStale,
      purpose: 'registration',
      otpHash: hashStale,
      ttlSeconds: 600,
      maxAttempts: 5,
      maxResends: 5,
      nowMs,
    });

    nowMs += 601_000;
    const staleResult = await store.verifyAndConsume({
      userId: userStale,
      purpose: 'registration',
      candidateOtpHash: hashStale,
      nowMs,
    });
    expect(staleResult.status).toBe('expired');
    expect(await client.exists(buildOtpChallengeKey(userStale))).toBe(0);
  });

  it('atomically consumes valid OTP once and deletes challenge immediately', async () => {
    const store = new RedisOtpStore({ redisClient: client, logger, failMode: 'closed' });
    const userId = newUserId();
    const otpHash = otpService.hashOtp('bob@example.com', 'registration', '654321');

    await store.issueInitialChallenge({
      userId,
      purpose: 'registration',
      otpHash,
      ttlSeconds: 600,
      maxAttempts: 5,
      maxResends: 5,
    });

    const first = await store.verifyAndConsume({
      userId,
      purpose: 'registration',
      candidateOtpHash: otpHash,
    });
    expect(first).toEqual({ status: 'verified', attempts: 0, maxAttempts: 5 });
    expect(await client.exists(buildOtpChallengeKey(userId))).toBe(0);

    // Subsequent verification or missing challenge returns not_found
    const second = await store.verifyAndConsume({
      userId,
      purpose: 'registration',
      candidateOtpHash: otpHash,
    });
    expect(second).toEqual({ status: 'not_found' });
  });

  it('increments failed attempts atomically, deletes immediately at maxAttempts, and preserves resend cooldown', async () => {
    let nowMs = Date.now();
    const store = new RedisOtpStore({
      redisClient: client,
      logger,
      failMode: 'closed',
      nowFn: () => nowMs,
    });
    const userId = newUserId();
    const validHash = otpService.hashOtp('carol@example.com', 'registration', '123456');
    const wrongHash = otpService.hashOtp('carol@example.com', 'registration', '000000');

    await store.issueInitialChallenge({
      userId,
      purpose: 'registration',
      otpHash: validHash,
      ttlSeconds: 600,
      maxAttempts: 5,
      maxResends: 5,
      nowMs,
    });

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const res = await store.verifyAndConsume({
        userId,
        purpose: 'registration',
        candidateOtpHash: wrongHash,
        nowMs,
      });
      expect(res).toEqual({
        status: 'invalid',
        attempts: attempt,
        maxAttempts: 5,
        remainingAttempts: 5 - attempt,
      });
    }

    // 5th failed attempt deletes challenge immediately
    const fifth = await store.verifyAndConsume({
      userId,
      purpose: 'registration',
      candidateOtpHash: wrongHash,
      nowMs,
    });
    expect(fifth).toEqual({
      status: 'attempts_exceeded',
      attempts: 5,
      maxAttempts: 5,
    });
    expect(await client.exists(buildOtpChallengeKey(userId))).toBe(0);

    // Even valid OTP is rejected after max-attempt invalidation
    const afterLockout = await store.verifyAndConsume({
      userId,
      purpose: 'registration',
      candidateOtpHash: validHash,
      nowMs,
    });
    expect(afterLockout).toEqual({ status: 'not_found' });

    // Resend cooldown was NOT wiped by challenge deletion
    nowMs += 10_000;
    await expect(
      store.replaceChallengeForResend({
        userId,
        purpose: 'registration',
        otpHash: otpService.hashOtp('carol@example.com', 'registration', '999888'),
        ttlSeconds: 600,
        maxAttempts: 5,
        cooldownSeconds: 60,
        maxResends: 5,
        nowMs,
      }),
    ).rejects.toMatchObject({
      code: ERROR_CODES.OTP_RESEND_COOLDOWN,
      retryAfterSeconds: 50,
    });
  });

  it('replaces challenge atomically on resend, resets TTL, and supports CAS restore on email failure', async () => {
    let nowMs = Date.now();
    const store = new RedisOtpStore({
      redisClient: client,
      logger,
      failMode: 'closed',
      nowFn: () => nowMs,
    });
    const userId = newUserId();
    const hash1 = otpService.hashOtp('dana@example.com', 'registration', '111111');
    const hash2 = otpService.hashOtp('dana@example.com', 'registration', '222222');
    const hash3 = otpService.hashOtp('dana@example.com', 'registration', '333333');

    await store.issueInitialChallenge({
      userId,
      purpose: 'registration',
      otpHash: hash1,
      ttlSeconds: 600,
      maxAttempts: 5,
      maxResends: 5,
      nowMs,
    });

    // Advance 65s so resend is allowed, simulate failed email -> CAS restore keeps hash1 usable
    nowMs += 65_000;
    const replacedFailed = await store.replaceChallengeForResend({
      userId,
      purpose: 'registration',
      otpHash: hash2,
      ttlSeconds: 600,
      maxAttempts: 5,
      cooldownSeconds: 60,
      maxResends: 5,
      nowMs,
    });

    await store.restoreReplacedChallenge({
      userId,
      purpose: 'registration',
      expectedChallengeId: replacedFailed.challengeId,
      expectedMetaNonce: replacedFailed.metaNonce,
      previousChallenge: replacedFailed.previousChallenge,
      previousMeta: replacedFailed.previousMeta,
      nowMs,
    });

    // Immediate retry succeeds and replaces hash1 with hash3
    const replacedOk = await store.replaceChallengeForResend({
      userId,
      purpose: 'registration',
      otpHash: hash3,
      ttlSeconds: 600,
      maxAttempts: 5,
      cooldownSeconds: 60,
      maxResends: 5,
      nowMs,
    });
    expect(replacedOk.previousChallenge?.otpHash).toBe(hash1);
    const ttlAfterResend = await client.ttl(buildOtpChallengeKey(userId));
    expect(ttlAfterResend).toBeGreaterThan(590);

    // Old OTP hash1 fails, new OTP hash3 succeeds
    const oldAttempt = await store.verifyAndConsume({
      userId,
      purpose: 'registration',
      candidateOtpHash: hash1,
      nowMs,
    });
    expect(oldAttempt.status).toBe('invalid');

    const newAttempt = await store.verifyAndConsume({
      userId,
      purpose: 'registration',
      candidateOtpHash: hash3,
      nowMs,
    });
    expect(newAttempt.status).toBe('verified');
  });

  it('prevents double consumption and enforces max attempts under concurrent Lua execution', async () => {
    const store = new RedisOtpStore({ redisClient: client, logger, failMode: 'closed' });

    // 1. Concurrent valid verifications -> strictly 1 verified, 9 not_found
    const userA = newUserId();
    const validHash = otpService.hashOtp('conc1@example.com', 'registration', '777888');
    await store.issueInitialChallenge({
      userId: userA,
      purpose: 'registration',
      otpHash: validHash,
      ttlSeconds: 600,
      maxAttempts: 5,
      maxResends: 5,
    });

    const validResults = await Promise.all(
      Array.from({ length: 10 }, () =>
        store.verifyAndConsume({
          userId: userA,
          purpose: 'registration',
          candidateOtpHash: validHash,
        }),
      ),
    );
    expect(validResults.filter((r) => r.status === 'verified')).toHaveLength(1);
    expect(validResults.filter((r) => r.status === 'not_found')).toHaveLength(9);

    // 2. Concurrent invalid verifications -> strictly 4 invalid, 1 attempts_exceeded, 5 not_found
    const userB = newUserId();
    const hashB = otpService.hashOtp('conc2@example.com', 'registration', '111000');
    const wrongB = otpService.hashOtp('conc2@example.com', 'registration', '999000');
    await store.issueInitialChallenge({
      userId: userB,
      purpose: 'registration',
      otpHash: hashB,
      ttlSeconds: 600,
      maxAttempts: 5,
      maxResends: 5,
    });

    const wrongResults = await Promise.all(
      Array.from({ length: 10 }, () =>
        store.verifyAndConsume({
          userId: userB,
          purpose: 'registration',
          candidateOtpHash: wrongB,
        }),
      ),
    );
    expect(wrongResults.filter((r) => r.status === 'invalid')).toHaveLength(4);
    expect(wrongResults.filter((r) => r.status === 'attempts_exceeded')).toHaveLength(1);
    expect(wrongResults.filter((r) => r.status === 'not_found')).toHaveLength(5);
    expect(await client.exists(buildOtpChallengeKey(userB))).toBe(0);
  });

  it('handles concurrent resend and verification cleanly without corrupting state', async () => {
    let nowMs = Date.now();
    const store = new RedisOtpStore({
      redisClient: client,
      logger,
      failMode: 'closed',
      nowFn: () => nowMs,
    });
    const userId = newUserId();
    const hash1 = otpService.hashOtp('race@example.com', 'registration', '101010');
    const hash2 = otpService.hashOtp('race@example.com', 'registration', '202020');

    await store.issueInitialChallenge({
      userId,
      purpose: 'registration',
      otpHash: hash1,
      ttlSeconds: 600,
      maxAttempts: 5,
      maxResends: 5,
      nowMs,
    });

    nowMs += 65_000;

    // Concurrent two resends -> strictly 1 allowed, 1 rejected by cooldown
    const resendSettled = await Promise.allSettled([
      store.replaceChallengeForResend({
        userId,
        purpose: 'registration',
        otpHash: hash2,
        ttlSeconds: 600,
        maxAttempts: 5,
        cooldownSeconds: 60,
        maxResends: 5,
        nowMs,
      }),
      store.replaceChallengeForResend({
        userId,
        purpose: 'registration',
        otpHash: otpService.hashOtp('race@example.com', 'registration', '303030'),
        ttlSeconds: 600,
        maxAttempts: 5,
        cooldownSeconds: 60,
        maxResends: 5,
        nowMs,
      }),
    ]);
    expect(resendSettled.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(resendSettled.filter((r) => r.status === 'rejected')).toHaveLength(1);

    // Concurrent resend + verify on fresh user -> both serialize cleanly in Redis Lua
    const userRace = newUserId();
    const raceHash1 = otpService.hashOtp('race2@example.com', 'registration', '404040');
    const raceHash2 = otpService.hashOtp('race2@example.com', 'registration', '505050');
    await store.issueInitialChallenge({
      userId: userRace,
      purpose: 'registration',
      otpHash: raceHash1,
      ttlSeconds: 600,
      maxAttempts: 5,
      maxResends: 5,
      nowMs,
    });

    nowMs += 65_000;
    const [verifyRes, resendRes] = await Promise.all([
      store.verifyAndConsume({
        userId: userRace,
        purpose: 'registration',
        candidateOtpHash: raceHash1,
        nowMs,
      }),
      store.replaceChallengeForResend({
        userId: userRace,
        purpose: 'registration',
        otpHash: raceHash2,
        ttlSeconds: 600,
        maxAttempts: 5,
        cooldownSeconds: 60,
        maxResends: 5,
        nowMs,
      }),
    ]);

    expect(resendRes.challengeId).toBeTruthy();
    expect(['verified', 'invalid']).toContain(verifyRes.status);

    // Invalidate for pending user deletion cleans both keys
    await store.invalidateForUser(userRace, 'registration');
    expect(await client.exists(buildOtpChallengeKey(userRace))).toBe(0);
    expect(await client.exists(buildOtpMetaKey(userRace))).toBe(0);
  });

  it('isolates registration and password_reset OTP keys in Redis and consumes password-reset grants atomically', async () => {
    let nowMs = Date.now();
    const otpStore = new RedisOtpStore({
      redisClient: client,
      logger,
      failMode: 'closed',
      nowFn: () => nowMs,
    });
    const grantStore = new RedisPasswordResetGrantStore({
      redisClient: client,
      logger,
      failMode: 'closed',
      nowFn: () => nowMs,
    });

    const userId = newUserId();
    const regHash = otpService.hashOtp('iso@example.com', 'registration', '111222');
    const resetHash = otpService.hashOtp('iso@example.com', 'password_reset', '333444');

    await otpStore.issueInitialChallenge({
      userId,
      purpose: 'registration',
      otpHash: regHash,
      ttlSeconds: 600,
      maxAttempts: 5,
      maxResends: 5,
      nowMs,
    });
    await otpStore.issueInitialChallenge({
      userId,
      purpose: 'password_reset',
      otpHash: resetHash,
      ttlSeconds: 600,
      maxAttempts: 5,
      maxResends: 5,
      nowMs,
    });

    expect(buildOtpChallengeKey(userId, 'registration')).toBe(`voxora:auth:otp:${userId}`);
    expect(buildOtpChallengeKey(userId, 'password_reset')).toBe(
      `voxora:auth:otp:password_reset:${userId}`,
    );

    // Registration OTP fails against password_reset, and vice versa
    expect(
      await otpStore.verifyAndConsume({
        userId,
        purpose: 'password_reset',
        candidateOtpHash: regHash,
        nowMs,
      }),
    ).toMatchObject({ status: 'invalid', attempts: 1 });
    expect((await client.hGetAll(buildOtpChallengeKey(userId, 'registration'))).attempts).toBe('0');

    // Password-reset grant: SHA-256 hash stored at namespaced key with 300s TTL, atomic single consumption
    const token1 = generatePasswordResetToken();
    const token2 = generatePasswordResetToken();
    const hash1 = hashPasswordResetToken(token1);
    const hash2 = hashPasswordResetToken(token2);

    await grantStore.issueGrant({ userId, tokenHash: hash1, ttlSeconds: 300, nowMs });
    await grantStore.issueGrant({ userId, tokenHash: hash2, ttlSeconds: 300, nowMs });

    const grantKey = buildPasswordResetGrantKey(userId);
    const storedGrant = await client.hGetAll(grantKey);
    expect(storedGrant.tokenHash).toBe(hash2);
    expect(JSON.stringify(storedGrant)).not.toContain(token2);
    expect(await client.ttl(grantKey)).toBeGreaterThan(290);

    // Old token1 rejected without destroying token2
    expect(await grantStore.consumeGrant({ userId, candidateTokenHash: hash1, nowMs })).toEqual({
      status: 'invalid',
    });

    // 10-way concurrent consumption of token2 -> strictly 1 consumed, 9 not_found
    const concResults = await Promise.all(
      Array.from({ length: 10 }, () =>
        grantStore.consumeGrant({ userId, candidateTokenHash: hash2, nowMs }),
      ),
    );
    expect(concResults.filter((r) => r.status === 'consumed')).toHaveLength(1);
    expect(concResults.filter((r) => r.status === 'not_found')).toHaveLength(9);
    expect(await client.exists(grantKey)).toBe(0);

    // Real Redis TTL expiry on grant (1 second)
    const expToken = generatePasswordResetToken();
    const expHash = hashPasswordResetToken(expToken);
    await grantStore.issueGrant({ userId, tokenHash: expHash, ttlSeconds: 1, nowMs });
    await new Promise((resolve) => setTimeout(resolve, 1150));
    expect(await client.exists(grantKey)).toBe(0);
    expect(await grantStore.consumeGrant({ userId, candidateTokenHash: expHash, nowMs })).toEqual({
      status: 'not_found',
    });

    // Stale un-evicted grant rejection via expiresAtMs
    const staleToken = generatePasswordResetToken();
    const staleHash = hashPasswordResetToken(staleToken);
    await grantStore.issueGrant({ userId, tokenHash: staleHash, ttlSeconds: 300, nowMs });
    nowMs += 301_000;
    expect(await grantStore.consumeGrant({ userId, candidateTokenHash: staleHash, nowMs })).toEqual(
      { status: 'expired' },
    );
    expect(await client.exists(grantKey)).toBe(0);
  });
});
