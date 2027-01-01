import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import {
  createRedisClient,
  disconnectRedis,
  type VoxoraRedisClient,
} from '../../src/database/redis/redisClient.js';
import {
  BrevoHttpEmailProvider,
  type FetchFn,
} from '../../src/infrastructure/email/brevoHttpEmailProvider.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import { createAuthModule } from '../../src/modules/auth/auth.module.js';
import {
  InMemoryRefreshSessionRepository,
  InMemoryUserRepository,
} from '../../src/modules/auth/repositories/inMemoryAuth.repositories.js';
import {
  buildOtpChallengeKey,
  buildOtpMetaKey,
} from '../../src/modules/auth/services/inMemoryOtpStore.js';
import { buildPasswordResetGrantKey } from '../../src/modules/auth/services/passwordResetGrantStore.js';
import { createTestEnv } from '../helpers/testEnv.js';

const REDIS_TEST_URL = process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379';

function extractOtpFromEmailText(text: string): string {
  const match = text.match(/Verification code:\s*(\d{6})/);
  if (!match?.[1]) {
    throw new Error(`Could not extract OTP from email text: ${text}`);
  }
  return match[1];
}

describe('Auth HTTP + Real Redis + Brevo Provider Integration', () => {
  const logger = createLogger({ appName: 'voxora-auth-redis-int', level: 'silent' });
  let redisClient: VoxoraRedisClient;
  const createdUserIds: string[] = [];
  const rateLimitEmails: string[] = [];

  beforeAll(async () => {
    redisClient = createRedisClient(REDIS_TEST_URL, logger);
    try {
      await redisClient.connect();
    } catch (error) {
      throw new Error(
        `Real Redis auth integration tests require Redis at ${REDIS_TEST_URL}. Cause: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  });

  afterEach(async () => {
    if (redisClient?.isOpen) {
      for (const userId of createdUserIds.splice(0)) {
        await Promise.all([
          redisClient.del(buildOtpChallengeKey(userId, 'registration')),
          redisClient.del(buildOtpMetaKey(userId, 'registration')),
          redisClient.del(buildOtpChallengeKey(userId, 'password_reset')),
          redisClient.del(buildOtpMetaKey(userId, 'password_reset')),
          redisClient.del(buildPasswordResetGrantKey(userId)),
        ]);
      }
      const rlKeys = await redisClient.keys('rl:auth:*');
      if (rlKeys.length > 0) {
        await Promise.all(rlKeys.map((k) => redisClient.del(k)));
      }
      rateLimitEmails.length = 0;
    }
  });

  afterAll(async () => {
    await disconnectRedis(redisClient, logger);
  });

  function setupRealRedisAuthApp(options?: { overrideRedisClient?: VoxoraRedisClient | null }) {
    let timeOffsetMs = 0;
    const env = createTestEnv({
      redisUrl: REDIS_TEST_URL,
      rateLimit: {
        ...createTestEnv().rateLimit,
        failMode: 'closed',
        registerIp: { max: 100, windowSeconds: 900 },
        verifyOtpIp: { max: 100, windowSeconds: 900 },
        resendOtpIp: { max: 100, windowSeconds: 900 },
        loginIp: { max: 100, windowSeconds: 900 },
      },
    });
    const userRepository = new InMemoryUserRepository();
    const refreshSessionRepository = new InMemoryRefreshSessionRepository();

    const sentMailPayloads: Array<{ to: string; text: string; html: string }> = [];
    let failNextEmail = false;
    const fetchFn = vi.fn<FetchFn>(async (_url, init) => {
      if (failNextEmail) {
        failNextEmail = false;
        throw Object.assign(
          new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
          {
            code: 'ETIMEDOUT',
          },
        );
      }

      const parsed = JSON.parse(String(init?.body)) as {
        to: Array<{ email: string }>;
        textContent: string;
        htmlContent: string;
      };
      sentMailPayloads.push({
        to: parsed.to[0]!.email,
        text: parsed.textContent,
        html: parsed.htmlContent,
      });

      return new Response(JSON.stringify({ messageId: `brevo-int-${sentMailPayloads.length}` }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    });

    const emailProvider = new BrevoHttpEmailProvider({
      config: {
        brevoApiKey: 'brevo-test-api-key',
        fromName: 'Voxora',
        fromAddress: 'anti26886@gmail.com',
        requestTimeoutMs: 5000,
      },
      logger,
      fetchFn,
    });

    const activeRedis =
      options?.overrideRedisClient !== undefined ? options.overrideRedisClient : redisClient;

    const authModule = createAuthModule({
      env,
      logger,
      redisClient: activeRedis,
      userRepository,
      refreshSessionRepository,
      emailProvider,
      nowFn: () => new Date(Date.now() + timeOffsetMs),
    });

    const app = createApp({
      env,
      logger,
      checkMongoHealth: async () => ({ status: 'up' }),
      checkRedisHealth: async () => ({ status: activeRedis?.isReady ? 'up' : 'down' }),
      authRouter: authModule.authRouter,
    });

    return {
      app,
      userRepository,
      refreshSessionRepository,
      sentMailPayloads,
      failNextEmailSend: () => {
        failNextEmail = true;
      },
      advanceSeconds: (seconds: number) => {
        timeOffsetMs += seconds * 1000;
      },
    };
  }

  it('stores OTP in Redis (not MongoDB), delivers plaintext via Brevo, tracks attempts, handles resend, activates user, and prevents reuse', async () => {
    const h = setupRealRedisAuthApp();
    expect(mongoose.models.EmailOtp).toBeUndefined();

    const email = 'redis.flow@example.com';
    const regRes = await request(h.app).post('/api/v1/auth/register').send({
      displayName: 'Redis Flow',
      email,
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    expect(regRes.status).toBe(201);

    const pendingUser = (await h.userRepository.findByNormalizedEmail(email))!;
    createdUserIds.push(pendingUser.id);
    expect(pendingUser.emailVerified).toBe(false);

    const firstOtp = extractOtpFromEmailText(h.sentMailPayloads[0]!.text);
    const challengeKey = buildOtpChallengeKey(pendingUser.id);
    const storedBefore = await redisClient.hGetAll(challengeKey);
    expect(storedBefore.otpHash).toMatch(/^[a-f0-9]{64}$/);
    expect(storedBefore.otpHash).not.toBe(firstOtp);
    expect(await redisClient.ttl(challengeKey)).toBeGreaterThan(590);

    // Wrong OTP increments Redis attempts
    const wrongOtp = firstOtp === '000000' ? '111111' : '000000';
    const badRes = await request(h.app)
      .post('/api/v1/auth/verify-email')
      .send({ email, otp: wrongOtp });
    expect(badRes.status).toBe(400);
    expect(badRes.body.error.code).toBe(ERROR_CODES.OTP_INVALID);
    expect(badRes.body.error.details).toEqual({ remainingAttempts: 4 });
    expect((await redisClient.hGetAll(challengeKey)).attempts).toBe('1');

    // Advance past cooldown -> failed Brevo email restores firstOtp safely
    h.advanceSeconds(65);
    h.failNextEmailSend();
    const failedResend = await request(h.app)
      .post('/api/v1/auth/resend-verification')
      .send({ email });
    expect(failedResend.status).toBe(503);
    expect(failedResend.body.error.code).toBe(ERROR_CODES.EMAIL_DELIVERY_FAILED);
    expect((await redisClient.hGetAll(challengeKey)).otpHash).toBe(storedBefore.otpHash);

    // Successful resend replaces challenge in Redis, resets attempts/TTL, and invalidates firstOtp
    const okResend = await request(h.app).post('/api/v1/auth/resend-verification').send({ email });
    expect(okResend.status).toBe(200);
    const secondOtp = extractOtpFromEmailText(h.sentMailPayloads[1]!.text);
    const storedAfterResend = await redisClient.hGetAll(challengeKey);
    expect(storedAfterResend.attempts).toBe('0');
    expect(await redisClient.ttl(challengeKey)).toBeGreaterThan(590);

    if (firstOtp !== secondOtp) {
      const staleRes = await request(h.app)
        .post('/api/v1/auth/verify-email')
        .send({ email, otp: firstOtp });
      expect(staleRes.status).toBe(400);
    }

    // Valid OTP verifies, deletes Redis key immediately, activates user, and cannot be reused
    const verifyRes = await request(h.app)
      .post('/api/v1/auth/verify-email')
      .send({ email, otp: secondOtp });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.user.emailVerified).toBe(true);
    expect(await redisClient.exists(challengeKey)).toBe(0);
    expect(await redisClient.exists(buildOtpMetaKey(pendingUser.id))).toBe(0);

    const verifiedUser = (await h.userRepository.findByNormalizedEmail(email))!;
    expect(verifiedUser.emailVerified).toBe(true);

    const reuseRes = await request(h.app)
      .post('/api/v1/auth/verify-email')
      .send({ email, otp: secondOtp });
    expect(reuseRes.status).toBe(409);
  });

  it('rejects expired OTP, fails closed on Redis outage without orphaned pending user, and recovers from MongoDB failure after OTP consumption', async () => {
    // 1. Expired OTP rejection with real Redis
    const h = setupRealRedisAuthApp();
    const expiredEmail = 'expired.redis@example.com';
    await request(h.app).post('/api/v1/auth/register').send({
      displayName: 'Expired Redis',
      email: expiredEmail,
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const expiredUser = (await h.userRepository.findByNormalizedEmail(expiredEmail))!;
    createdUserIds.push(expiredUser.id);
    const expiredOtp = extractOtpFromEmailText(h.sentMailPayloads[0]!.text);

    h.advanceSeconds(605);
    const expiredRes = await request(h.app)
      .post('/api/v1/auth/verify-email')
      .send({ email: expiredEmail, otp: expiredOtp });
    expect(expiredRes.status).toBe(400);
    expect(expiredRes.body.error.code).toBe(ERROR_CODES.OTP_EXPIRED);
    expect(await redisClient.exists(buildOtpChallengeKey(expiredUser.id))).toBe(0);

    // 2. MongoDB activation failure after real Redis OTP consumption -> safe recovery via resend
    const recoveryEmail = 'mongo.recover@example.com';
    await request(h.app).post('/api/v1/auth/register').send({
      displayName: 'Mongo Recover',
      email: recoveryEmail,
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const recoveryUser = (await h.userRepository.findByNormalizedEmail(recoveryEmail))!;
    createdUserIds.push(recoveryUser.id);
    const initialOtp = extractOtpFromEmailText(h.sentMailPayloads[1]!.text);

    const markSpy = vi
      .spyOn(h.userRepository, 'markEmailVerified')
      .mockRejectedValueOnce(new Error('Atlas primary failover'));

    const failVerifyRes = await request(h.app)
      .post('/api/v1/auth/verify-email')
      .send({ email: recoveryEmail, otp: initialOtp });
    expect(failVerifyRes.status).toBe(503);
    expect(failVerifyRes.body.error.code).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);
    markSpy.mockRestore();

    // Consumed OTP is deleted in Redis and cannot be reused
    expect(await redisClient.exists(buildOtpChallengeKey(recoveryUser.id))).toBe(0);
    const replayRes = await request(h.app)
      .post('/api/v1/auth/verify-email')
      .send({ email: recoveryEmail, otp: initialOtp });
    expect(replayRes.status).toBe(400);
    expect(replayRes.body.error.code).toBe(ERROR_CODES.OTP_INVALID);

    // Immediate recovery resend succeeds without 60s cooldown deadlock
    const recoveryResend = await request(h.app)
      .post('/api/v1/auth/resend-verification')
      .send({ email: recoveryEmail });
    expect(recoveryResend.status).toBe(200);
    const recoveredOtp = extractOtpFromEmailText(h.sentMailPayloads[2]!.text);

    const recoveredVerify = await request(h.app)
      .post('/api/v1/auth/verify-email')
      .send({ email: recoveryEmail, otp: recoveredOtp });
    expect(recoveredVerify.status).toBe(200);
    expect(recoveredVerify.body.data.user.emailVerified).toBe(true);

    // 3. Unavailable Redis produces 503 SERVICE_UNAVAILABLE safely
    const outageApp = setupRealRedisAuthApp({ overrideRedisClient: null });
    const outageReg = await request(outageApp.app).post('/api/v1/auth/register').send({
      displayName: 'Outage User',
      email: 'outage@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    expect(outageReg.status).toBe(503);
    expect(outageReg.body.error.code).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);
    expect(await outageApp.userRepository.findByNormalizedEmail('outage@example.com')).toBeNull();
  });

  it('completes password-reset journey over real Redis + Brevo with atomic concurrent reset protection and session revocation', async () => {
    const h = setupRealRedisAuthApp();
    const email = 'reset.redis@example.com';

    await request(h.app).post('/api/v1/auth/register').send({
      displayName: 'Redis Reset',
      email,
      password: 'OldPassword!1',
      confirmPassword: 'OldPassword!1',
    });
    const user = (await h.userRepository.findByNormalizedEmail(email))!;
    createdUserIds.push(user.id);

    const regOtp = extractOtpFromEmailText(h.sentMailPayloads[0]!.text);
    const verifyRegRes = await request(h.app)
      .post('/api/v1/auth/verify-email')
      .send({ email, otp: regOtp });
    expect(verifyRegRes.status).toBe(200);
    const oldAccessToken = verifyRegRes.body.data.accessToken as string;

    const forgotRes = await request(h.app).post('/api/v1/auth/forgot-password').send({ email });
    expect(forgotRes.status).toBe(202);
    const resetOtp = extractOtpFromEmailText(h.sentMailPayloads[1]!.text);

    const resetChallengeKey = buildOtpChallengeKey(user.id, 'password_reset');
    expect(await redisClient.exists(resetChallengeKey)).toBe(1);

    const verifyResetRes = await request(h.app)
      .post('/api/v1/auth/verify-password-reset-otp')
      .send({ email, otp: resetOtp });
    expect(verifyResetRes.status).toBe(200);
    expect(await redisClient.exists(resetChallengeKey)).toBe(0);

    const grantKey = buildPasswordResetGrantKey(user.id);
    expect(await redisClient.exists(grantKey)).toBe(1);
    const resetToken = verifyResetRes.body.data.resetToken as string;

    // Concurrent reset-password requests with the same token -> strictly 1 succeeds, 1 fails
    const [r1, r2] = await Promise.all([
      request(h.app).post('/api/v1/auth/reset-password').send({
        email,
        resetToken,
        password: 'NewPassword!2',
        confirmPassword: 'NewPassword!2',
      }),
      request(h.app).post('/api/v1/auth/reset-password').send({
        email,
        resetToken,
        password: 'NewPassword!2',
        confirmPassword: 'NewPassword!2',
      }),
    ]);

    const sortedStatuses = [r1.status, r2.status].sort();
    expect(sortedStatuses).toEqual([200, 400]);
    expect(await redisClient.exists(grantKey)).toBe(0);

    // Existing access token revoked immediately in Redis
    const meAfterReset = await request(h.app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${oldAccessToken}`);
    expect(meAfterReset.status).toBe(401);
    expect(meAfterReset.body.error.code).toBe(ERROR_CODES.TOKEN_REVOKED);

    // Login with new password succeeds
    const loginRes = await request(h.app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'NewPassword!2' });
    expect(loginRes.status).toBe(200);
  });
});
