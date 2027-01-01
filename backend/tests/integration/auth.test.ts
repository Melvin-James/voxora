import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import type { AppEnv } from '../../src/config/env.js';
import { BREVO_TRANSACTIONAL_EMAIL_API_URL } from '../../src/infrastructure/email/brevoHttpEmailProvider.js';
import { MockEmailProvider } from '../../src/infrastructure/email/mockEmailProvider.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import { InMemoryRateLimiter } from '../../src/infrastructure/rateLimit/inMemoryRateLimiter.js';
import type { RateLimiter } from '../../src/infrastructure/rateLimit/rateLimit.types.js';
import { RedisRateLimiter } from '../../src/infrastructure/rateLimit/redisRateLimiter.js';
import { createAuthModule } from '../../src/modules/auth/auth.module.js';
import {
  InMemoryRefreshSessionRepository,
  InMemoryUserRepository,
} from '../../src/modules/auth/repositories/inMemoryAuth.repositories.js';
import { InMemoryOtpStore } from '../../src/modules/auth/services/inMemoryOtpStore.js';
import { InMemoryPasswordResetGrantStore } from '../../src/modules/auth/services/passwordResetGrantStore.js';
import { InMemoryTokenRevocationStore } from '../../src/modules/auth/services/tokenRevocation.service.js';
import { createTestEnv } from '../helpers/testEnv.js';

const TRUSTED_ORIGIN = 'http://localhost:5173';

function extractCookieValue(
  setCookieHeaders: string[] | undefined,
  cookieName: string,
): string | null {
  if (!setCookieHeaders) {
    return null;
  }
  for (const header of setCookieHeaders) {
    const [pair] = header.split(';');
    if (!pair) {
      continue;
    }
    const eqIndex = pair.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = pair.slice(0, eqIndex).trim();
    if (name === cookieName) {
      return decodeURIComponent(pair.slice(eqIndex + 1).trim());
    }
  }
  return null;
}

function buildCookieHeader(cookies: Record<string, string | null | undefined>): string {
  return Object.entries(cookies)
    .filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0,
    )
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join('; ');
}

function createAuthTestApp(options?: {
  envOverrides?: Partial<AppEnv>;
  rateLimiter?: RateLimiter;
  nowOffsetSeconds?: () => number;
}) {
  const env = createTestEnv(options?.envOverrides);
  const logger = createLogger({ appName: env.appName, level: 'silent' });
  const userRepository = new InMemoryUserRepository();
  const otpStore = new InMemoryOtpStore();
  const passwordResetGrantStore = new InMemoryPasswordResetGrantStore();
  const refreshSessionRepository = new InMemoryRefreshSessionRepository();
  const tokenRevocationStore = new InMemoryTokenRevocationStore();
  const emailProvider = new MockEmailProvider();
  const rateLimiter = options?.rateLimiter ?? new InMemoryRateLimiter();

  const authModule = createAuthModule({
    env,
    logger,
    redisClient: null,
    userRepository,
    otpStore,
    passwordResetGrantStore,
    refreshSessionRepository,
    tokenRevocationStore,
    rateLimiter,
    emailProvider,
  });

  const app = createApp({
    env,
    logger,
    checkMongoHealth: async () => ({ status: 'up' }),
    checkRedisHealth: async () => ({ status: 'up' }),
    authRouter: authModule.authRouter,
  });

  return {
    app,
    env,
    emailProvider,
    userRepository,
    otpStore,
    passwordResetGrantStore,
    refreshSessionRepository,
    tokenRevocationStore,
    rateLimiter,
  };
}

describe('Auth & Email OTP HTTP Integration', () => {
  it('completes full registration -> OTP email -> verify -> login -> me -> refresh rotation -> reuse detection -> logout flow', async () => {
    const { app, emailProvider } = createAuthTestApp();

    // 1. Invalid registration returns structured 400 validation details
    const invalidReg = await request(app).post('/api/v1/auth/register').send({
      displayName: 'A',
      email: 'bad-email',
      password: 'weak',
      confirmPassword: 'different',
      role: 'admin',
    });
    expect(invalidReg.status).toBe(400);
    expect(invalidReg.body.error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(Array.isArray(invalidReg.body.error.details)).toBe(true);

    // 2. Valid registration sends OTP via EmailProvider and does NOT expose OTP or set session cookies
    const regRes = await request(app).post('/api/v1/auth/register').send({
      displayName: 'Alex Rivera',
      email: '  Alex.Rivera@Example.COM  ',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });

    expect(regRes.status).toBe(201);
    expect(regRes.body.success).toBe(true);
    expect(regRes.body.data).toEqual({
      email: 'alex.rivera@example.com',
      maskedEmail: 'al***@example.com',
      expiresInSeconds: 600,
      resendCooldownSeconds: 60,
    });
    expect(regRes.headers['set-cookie']).toBeUndefined();

    const sentEmail = emailProvider.getLatestForEmail('alex.rivera@example.com');
    expect(sentEmail?.otp).toMatch(/^\d{6}$/);
    expect(JSON.stringify(regRes.body)).not.toContain(sentEmail!.otp);

    // 3. Login before verification returns 403 EMAIL_NOT_VERIFIED; wrong password returns generic 401
    const wrongPassBeforeVerify = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'alex.rivera@example.com', password: 'WrongPassword!1' });
    expect(wrongPassBeforeVerify.status).toBe(401);
    expect(wrongPassBeforeVerify.body.error.code).toBe(ERROR_CODES.INVALID_CREDENTIALS);

    const unverifiedLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'alex.rivera@example.com', password: 'StrongPassword!1' });
    expect(unverifiedLogin.status).toBe(403);
    expect(unverifiedLogin.body.error.code).toBe(ERROR_CODES.EMAIL_NOT_VERIFIED);

    // 4. Wrong OTP fails without authenticating
    const wrongOtp = sentEmail!.otp === '000000' ? '111111' : '000000';
    const badVerify = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ email: 'alex.rivera@example.com', otp: wrongOtp });
    expect(badVerify.status).toBe(400);
    expect(badVerify.body.error.code).toBe(ERROR_CODES.OTP_INVALID);

    // 5. Verify with correct OTP establishes session cookies + returns Bearer token & safe User DTO
    const verifyRes = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ email: 'alex.rivera@example.com', otp: sentEmail!.otp });

    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.data.user).toMatchObject({
      email: 'alex.rivera@example.com',
      displayName: 'Alex Rivera',
      emailVerified: true,
      status: 'active',
    });
    expect(verifyRes.body.data.user.passwordHash).toBeUndefined();
    expect(typeof verifyRes.body.data.accessToken).toBe('string');
    expect(typeof verifyRes.body.data.csrfToken).toBe('string');

    const cookies1 = verifyRes.headers['set-cookie'] as unknown as string[];
    expect(cookies1.some((c) => c.includes('voxora_refresh=') && c.includes('HttpOnly'))).toBe(
      true,
    );
    expect(cookies1.some((c) => c.includes('voxora_csrf=') && c.includes('HttpOnly'))).toBe(true);

    const refreshToken1 = extractCookieValue(cookies1, 'voxora_refresh');
    const csrfCookie1 = extractCookieValue(cookies1, 'voxora_csrf');
    const csrfHeader1 = verifyRes.body.data.csrfToken as string;
    const accessToken1 = verifyRes.body.data.accessToken as string;

    // 6. Duplicate registration returns 409
    const dupReg = await request(app).post('/api/v1/auth/register').send({
      displayName: 'Alex',
      email: 'alex.rivera@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    expect(dupReg.status).toBe(409);
    expect(dupReg.body.error.code).toBe(ERROR_CODES.EMAIL_ALREADY_REGISTERED);

    // 7. Authenticated /me succeeds with Bearer token and fails without/invalid token
    const unauthMe = await request(app).get('/api/v1/auth/me');
    expect(unauthMe.status).toBe(401);

    const meRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken1}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user.email).toBe('alex.rivera@example.com');

    // 8. Refresh rejects missing/invalid CSRF or untrusted origin, and rotates when valid
    const badCsrfRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', TRUSTED_ORIGIN)
      .set('Cookie', buildCookieHeader({ voxora_refresh: refreshToken1, voxora_csrf: csrfCookie1 }))
      .set('X-CSRF-Token', 'wrong-csrf-token');
    expect(badCsrfRefresh.status).toBe(403);
    expect(badCsrfRefresh.body.error.code).toBe(ERROR_CODES.CSRF_FORBIDDEN);

    const badOriginRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', 'https://evil.example.com')
      .set('Cookie', buildCookieHeader({ voxora_refresh: refreshToken1, voxora_csrf: csrfCookie1 }))
      .set('X-CSRF-Token', csrfHeader1);
    expect(badOriginRefresh.status).toBe(403);

    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', TRUSTED_ORIGIN)
      .set('Cookie', buildCookieHeader({ voxora_refresh: refreshToken1, voxora_csrf: csrfCookie1 }))
      .set('X-CSRF-Token', csrfHeader1);
    expect(refreshRes.status).toBe(200);

    const cookies2 = refreshRes.headers['set-cookie'] as unknown as string[];
    const refreshToken2 = extractCookieValue(cookies2, 'voxora_refresh');
    const csrfCookie2 = extractCookieValue(cookies2, 'voxora_csrf');
    const csrfHeader2 = refreshRes.body.data.csrfToken as string;
    expect(refreshToken2).not.toBe(refreshToken1);

    // 9. Reusing old refreshToken1 triggers reuse detection and invalidates refreshToken2!
    const reuseRes = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', TRUSTED_ORIGIN)
      .set('Cookie', buildCookieHeader({ voxora_refresh: refreshToken1, voxora_csrf: csrfCookie2 }))
      .set('X-CSRF-Token', csrfHeader2);
    expect(reuseRes.status).toBe(401);
    expect(reuseRes.body.error.code).toBe(ERROR_CODES.REFRESH_TOKEN_REUSED);

    const followUpAfterReuse = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', TRUSTED_ORIGIN)
      .set('Cookie', buildCookieHeader({ voxora_refresh: refreshToken2, voxora_csrf: csrfCookie2 }))
      .set('X-CSRF-Token', csrfHeader2);
    expect(followUpAfterReuse.status).toBe(401);

    // 10. Verified login + GET /csrf + logout revokes access token and clears cookies
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'alex.rivera@example.com', password: 'StrongPassword!1' });
    expect(loginRes.status).toBe(200);
    const loginCookies = loginRes.headers['set-cookie'] as unknown as string[];
    const loginRefresh = extractCookieValue(loginCookies, 'voxora_refresh');
    const loginAccess = loginRes.body.data.accessToken as string;

    const csrfEndpointRes = await request(app).get('/api/v1/auth/csrf');
    expect(csrfEndpointRes.status).toBe(200);
    const freshCsrfCookie = extractCookieValue(
      csrfEndpointRes.headers['set-cookie'] as unknown as string[],
      'voxora_csrf',
    );
    const freshCsrfToken = csrfEndpointRes.body.data.csrfToken as string;

    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', TRUSTED_ORIGIN)
      .set('Authorization', `Bearer ${loginAccess}`)
      .set(
        'Cookie',
        buildCookieHeader({ voxora_refresh: loginRefresh, voxora_csrf: freshCsrfCookie }),
      )
      .set('X-CSRF-Token', freshCsrfToken);
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body.data.loggedOut).toBe(true);

    // Revoked Bearer token immediately fails /me
    const meAfterLogout = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${loginAccess}`);
    expect(meAfterLogout.status).toBe(401);
    expect(meAfterLogout.body.error.code).toBe(ERROR_CODES.TOKEN_REVOKED);
  });

  it('handles email provider failures without marking verified, supports resend invalidation/cooldown, and logout-all', async () => {
    const { app, emailProvider } = createAuthTestApp({
      envOverrides: {
        auth: {
          ...createTestEnv().auth,
          otpResendCooldownSeconds: 30,
        },
      },
    });

    // Provider failure on initial registration returns 503 and cleans up pending user
    emailProvider.failNextWith('SMTP timeout');
    const failReg = await request(app).post('/api/v1/auth/register').send({
      displayName: 'Taylor',
      email: 'taylor@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    expect(failReg.status).toBe(503);
    expect(failReg.body.error.code).toBe(ERROR_CODES.EMAIL_DELIVERY_FAILED);

    // Retrying registration once provider recovers succeeds
    const okReg = await request(app).post('/api/v1/auth/register').send({
      displayName: 'Taylor',
      email: 'taylor@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    expect(okReg.status).toBe(201);

    // Resend within cooldown returns 429 with Retry-After header
    const cooldownRes = await request(app)
      .post('/api/v1/auth/resend-verification')
      .send({ email: 'taylor@example.com' });
    expect(cooldownRes.status).toBe(429);
    expect(cooldownRes.headers['retry-after']).toBeDefined();
    expect(cooldownRes.body.error.code).toBe(ERROR_CODES.OTP_RESEND_COOLDOWN);

    // Unknown email on resend returns generic 200 (no enumeration)
    const unknownResend = await request(app)
      .post('/api/v1/auth/resend-verification')
      .send({ email: 'nobody@example.com' });
    expect(unknownResend.status).toBe(200);
    expect(emailProvider.getLatestForEmail('nobody@example.com')).toBeUndefined();

    // Verify + logout-all across two sessions
    const otp = emailProvider.getLatestForEmail('taylor@example.com')!.otp;
    const s1 = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ email: 'taylor@example.com', otp });
    expect(s1.status).toBe(200);

    const s2 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'taylor@example.com', password: 'StrongPassword!1' });
    expect(s2.status).toBe(200);

    const s2Cookies = s2.headers['set-cookie'] as unknown as string[];
    const logoutAllRes = await request(app)
      .post('/api/v1/auth/logout-all')
      .set('Origin', TRUSTED_ORIGIN)
      .set('Authorization', `Bearer ${s2.body.data.accessToken}`)
      .set(
        'Cookie',
        buildCookieHeader({
          voxora_refresh: extractCookieValue(s2Cookies, 'voxora_refresh'),
          voxora_csrf: extractCookieValue(s2Cookies, 'voxora_csrf'),
        }),
      )
      .set('X-CSRF-Token', s2.body.data.csrfToken);

    expect(logoutAllRes.status).toBe(200);
    expect(logoutAllRes.body.data.revokedCount).toBe(2);

    const s1Me = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${s1.body.data.accessToken}`);
    expect(s1Me.status).toBe(401);
  });

  it('enforces HTTP OTP expiry, OTP reuse prevention, 5-attempt lockout, previous OTP invalidation on resend, email failure on resend, and concurrent HTTP verification', async () => {
    let nowMs = 1_750_000_000_000;
    const env = createTestEnv({
      auth: {
        ...createTestEnv().auth,
        otpTtlSeconds: 120,
        otpResendCooldownSeconds: 30,
        otpMaxAttempts: 5,
      },
    });
    const logger = createLogger({ appName: env.appName, level: 'silent' });
    const userRepository = new InMemoryUserRepository();
    const otpStore = new InMemoryOtpStore({ nowFn: () => nowMs });
    const refreshSessionRepository = new InMemoryRefreshSessionRepository();
    const tokenRevocationStore = new InMemoryTokenRevocationStore();
    const emailProvider = new MockEmailProvider();
    const rateLimiter = new InMemoryRateLimiter({ nowFn: () => nowMs });

    const { AuthService } = await import('../../src/modules/auth/services/auth.service.js');
    const { OtpService } = await import('../../src/modules/auth/services/otp.service.js');
    const { PasswordService } = await import('../../src/modules/auth/services/password.service.js');
    const { InMemoryPasswordResetGrantStore } =
      await import('../../src/modules/auth/services/passwordResetGrantStore.js');
    const { TokenService } = await import('../../src/modules/auth/services/token.service.js');
    const { createAuthRouter } = await import('../../src/modules/auth/routes/auth.routes.js');

    const tokenService = new TokenService(
      env.auth,
      tokenRevocationStore,
      userRepository,
      () => nowMs,
    );
    const passwordResetGrantStore = new InMemoryPasswordResetGrantStore({ nowFn: () => nowMs });
    const authService = new AuthService({
      authConfig: env.auth,
      logger,
      userRepository,
      otpStore,
      passwordResetGrantStore,
      refreshSessionRepository,
      tokenRevocationStore,
      passwordService: new PasswordService(),
      otpService: new OtpService(env.auth.otpHmacSecret),
      tokenService,
      emailProvider,
      nowFn: () => new Date(nowMs),
    });

    const app = createApp({
      env,
      logger,
      checkMongoHealth: async () => ({ status: 'up' }),
      checkRedisHealth: async () => ({ status: 'up' }),
      authRouter: createAuthRouter({ env, authService, tokenService, rateLimiter }),
    });

    // 1. Register user A -> resend invalidates first OTP -> email failure on resend returns 503
    await request(app).post('/api/v1/auth/register').send({
      displayName: 'Casey',
      email: 'casey@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const firstOtp = emailProvider.getLatestForEmail('casey@example.com')!.otp;

    nowMs += 31_000;
    emailProvider.failNextWith('Brevo SMTP transient error');
    const failedResend = await request(app)
      .post('/api/v1/auth/resend-verification')
      .send({ email: 'casey@example.com' });
    expect(failedResend.status).toBe(503);
    expect(failedResend.body.error.code).toBe(ERROR_CODES.EMAIL_DELIVERY_FAILED);

    const okResend = await request(app)
      .post('/api/v1/auth/resend-verification')
      .send({ email: 'casey@example.com' });
    expect(okResend.status).toBe(200);
    const secondOtp = emailProvider.getLatestForEmail('casey@example.com')!.otp;

    if (firstOtp !== secondOtp) {
      const staleOtpRes = await request(app)
        .post('/api/v1/auth/verify-email')
        .send({ email: 'casey@example.com', otp: firstOtp });
      expect(staleOtpRes.status).toBe(400);
      expect(staleOtpRes.body.error.code).toBe(ERROR_CODES.OTP_INVALID);
    }

    // 2. Expiry check after 120s TTL
    nowMs += 121_000;
    const expiredRes = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ email: 'casey@example.com', otp: secondOtp });
    expect(expiredRes.status).toBe(400);
    expect(expiredRes.body.error.code).toBe(ERROR_CODES.OTP_EXPIRED);

    // 3. Resend fresh OTP, trigger 5-attempt lockout, then resend again and test concurrent verify + OTP reuse
    nowMs += 31_000;
    await request(app)
      .post('/api/v1/auth/resend-verification')
      .send({ email: 'casey@example.com' });
    const thirdOtp = emailProvider.getLatestForEmail('casey@example.com')!.otp;
    const wrongOtp = thirdOtp === '000000' ? '111111' : '000000';

    for (let i = 0; i < 4; i += 1) {
      const attemptRes = await request(app)
        .post('/api/v1/auth/verify-email')
        .send({ email: 'casey@example.com', otp: wrongOtp });
      expect(attemptRes.status).toBe(400);
    }
    const fifthAttempt = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ email: 'casey@example.com', otp: wrongOtp });
    expect(fifthAttempt.status).toBe(429);
    expect(fifthAttempt.body.error.code).toBe(ERROR_CODES.OTP_ATTEMPTS_EXCEEDED);

    // 4. Concurrent verification & OTP reuse on a fresh user
    await request(app).post('/api/v1/auth/register').send({
      displayName: 'Morgan',
      email: 'morgan@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const morganOtp = emailProvider.getLatestForEmail('morgan@example.com')!.otp;

    const concurrentResponses = await Promise.all([
      request(app)
        .post('/api/v1/auth/verify-email')
        .send({ email: 'morgan@example.com', otp: morganOtp }),
      request(app)
        .post('/api/v1/auth/verify-email')
        .send({ email: 'morgan@example.com', otp: morganOtp }),
    ]);

    const statuses = concurrentResponses.map((r) => r.status).sort();
    expect(statuses[0]).toBe(200);
    expect([400, 409]).toContain(statuses[1]);

    const reuseAttempt = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ email: 'morgan@example.com', otp: morganOtp });
    expect(reuseAttempt.status).toBe(409);
  });

  it('enforces normalized-email and IP rate limits with HTTP 429 and Retry-After, and fails closed on Redis error', async () => {
    const baseEnv = createTestEnv();
    const { app } = createAuthTestApp({
      envOverrides: {
        rateLimit: {
          ...baseEnv.rateLimit,
          loginIp: { max: 5, windowSeconds: 60 },
          loginEmail: { max: 2, windowSeconds: 60 },
        },
      },
    });

    // Normalized email key treats mixed case + whitespace as identical bucket
    const r1 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'Alice@Example.com', password: 'WrongPassword!1' });
    const r2 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: '  alice@example.com ', password: 'WrongPassword!1' });
    const r3 = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'ALICE@EXAMPLE.COM', password: 'WrongPassword!1' });

    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(429);
    expect(r3.headers['retry-after']).toBe('60');
    expect(r3.body.error.code).toBe(ERROR_CODES.RATE_LIMIT_EXCEEDED);

    // Redis failure in closed mode returns 503
    const closedRedisLimiter = new RedisRateLimiter({
      redisClient: { isReady: false, eval: async () => [1, 1000] },
      logger: createLogger({ appName: 'test', level: 'silent' }),
      failMode: 'closed',
    });
    const { app: failingRedisApp } = createAuthTestApp({ rateLimiter: closedRedisLimiter });

    const outageRes = await request(failingRedisApp)
      .post('/api/v1/auth/login')
      .send({ email: 'alice@example.com', password: 'WrongPassword!1' });
    expect(outageRes.status).toBe(503);
    expect(outageRes.body.error.code).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);
  });

  it('requires trusted Origin on cookie-authenticated mutations in production mode', async () => {
    const { app, emailProvider } = createAuthTestApp({
      envOverrides: {
        nodeEnv: 'production',
        corsOrigins: ['https://app.voxora.example'],
        auth: {
          ...createTestEnv().auth,
          cookieSecure: true,
          cookieSameSite: 'none',
        },
      },
    });

    await request(app).post('/api/v1/auth/register').send({
      displayName: 'Prod User',
      email: 'prod@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const otp = emailProvider.getLatestForEmail('prod@example.com')!.otp;
    const verifyRes = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ email: 'prod@example.com', otp });

    const cookies = verifyRes.headers['set-cookie'] as unknown as string[];
    expect(cookies.some((c) => c.includes('Secure') && c.includes('SameSite=None'))).toBe(true);

    // Missing Origin in production fails closed with 403 CSRF_FORBIDDEN
    const missingOriginRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .set(
        'Cookie',
        buildCookieHeader({
          voxora_refresh: extractCookieValue(cookies, 'voxora_refresh'),
          voxora_csrf: extractCookieValue(cookies, 'voxora_csrf'),
        }),
      )
      .set('X-CSRF-Token', verifyRes.body.data.csrfToken);

    expect(missingOriginRefresh.status).toBe(403);
    expect(missingOriginRefresh.body.error.code).toBe(ERROR_CODES.CSRF_FORBIDDEN);
  });

  it('completes forgot-password -> OTP verify -> grant -> reset password -> session revocation -> fresh login and enforces anti-enumeration', async () => {
    const { app, env, emailProvider, userRepository, tokenRevocationStore } = createAuthTestApp({
      envOverrides: {
        rateLimit: {
          ...createTestEnv().rateLimit,
          forgotPassword: undefined,
          registerIp: { max: 50, windowSeconds: 900 },
          loginIp: { max: 50, windowSeconds: 900 },
          loginEmail: { max: 50, windowSeconds: 900 },
          resendOtpIp: { max: 50, windowSeconds: 900 },
          resendOtpEmail: { max: 50, windowSeconds: 900 },
          verifyOtpIp: { max: 50, windowSeconds: 900 },
          verifyOtpEmail: { max: 50, windowSeconds: 900 },
        } as AppEnv['rateLimit'],
      },
    });

    // Register and verify active user
    await request(app).post('/api/v1/auth/register').send({
      displayName: 'Reset Flow User',
      email: 'reset.user@example.com',
      password: 'OldPassword!1',
      confirmPassword: 'OldPassword!1',
    });
    const regOtp = emailProvider.getLatestForEmail('reset.user@example.com', 'registration')!.otp;
    const verifyRegRes = await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ email: 'reset.user@example.com', otp: regOtp });
    expect(verifyRegRes.status).toBe(200);
    const activeAccessToken = verifyRegRes.body.data.accessToken as string;
    const activeCookies = verifyRegRes.headers['set-cookie'] as unknown as string[];
    const activeRefreshToken = extractCookieValue(activeCookies, 'voxora_refresh');
    const activeCsrfCookie = extractCookieValue(activeCookies, 'voxora_csrf');
    const activeCsrfHeader = verifyRegRes.body.data.csrfToken as string;

    // Also create a pending unverified user -> must not receive password reset OTPs
    await request(app).post('/api/v1/auth/register').send({
      displayName: 'Pending User',
      email: 'pending.reset@example.com',
      password: 'OldPassword!1',
      confirmPassword: 'OldPassword!1',
    });

    // Request password reset for existing, unknown, and unverified emails -> identical 202 response
    const existingReq = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: '  RESET.User@Example.COM ' });
    const unknownReq = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'nonexistent@example.com' });
    const pendingReq = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'pending.reset@example.com' });

    expect(existingReq.status).toBe(202);
    expect(unknownReq.status).toBe(202);
    expect(pendingReq.status).toBe(202);
    expect(existingReq.body).toEqual(unknownReq.body);
    expect(existingReq.body.data).toEqual({
      expiresInSeconds: 600,
      resendCooldownSeconds: 60,
    });
    expect(
      emailProvider.getLatestForEmail('nonexistent@example.com', 'password_reset'),
    ).toBeUndefined();
    expect(
      emailProvider.getLatestForEmail('pending.reset@example.com', 'password_reset'),
    ).toBeUndefined();

    // Registration OTP cannot be used for password reset
    const wrongPurposeVerify = await request(app)
      .post('/api/v1/auth/verify-password-reset-otp')
      .send({ email: 'reset.user@example.com', otp: regOtp });
    if (
      regOtp !== emailProvider.getLatestForEmail('reset.user@example.com', 'password_reset')!.otp
    ) {
      expect(wrongPurposeVerify.status).toBe(400);
      expect(wrongPurposeVerify.body.error.code).toBe(ERROR_CODES.OTP_INVALID);
    }

    // Valid password-reset OTP issues single-use resetToken without establishing a session
    const resetOtp = emailProvider.getLatestForEmail(
      'reset.user@example.com',
      'password_reset',
    )!.otp;
    const otpVerifyRes = await request(app)
      .post('/api/v1/auth/verify-password-reset-otp')
      .send({ email: 'reset.user@example.com', otp: resetOtp });
    expect(otpVerifyRes.status).toBe(200);
    expect(otpVerifyRes.headers['set-cookie']).toBeUndefined();
    expect(otpVerifyRes.body.data.expiresInSeconds).toBe(300);
    const resetToken = otpVerifyRes.body.data.resetToken as string;
    expect(typeof resetToken).toBe('string');

    // Reset token cannot authenticate protected endpoints
    const resetTokenAsBearer = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${resetToken}`);
    expect(resetTokenAsBearer.status).toBe(401);

    // Password mismatch & policy validation rejected with field errors
    const mismatchRes = await request(app).post('/api/v1/auth/reset-password').send({
      email: 'reset.user@example.com',
      resetToken,
      password: 'NewPassword!2',
      confirmPassword: 'OtherPassword!2',
    });
    expect(mismatchRes.status).toBe(400);
    expect(mismatchRes.body.error.code).toBe(ERROR_CODES.VALIDATION_ERROR);

    const weakRes = await request(app).post('/api/v1/auth/reset-password').send({
      email: 'reset.user@example.com',
      resetToken,
      password: 'weak',
      confirmPassword: 'weak',
    });
    expect(weakRes.status).toBe(400);

    // Invalid reset token fails without consuming the real token
    const badGrantRes = await request(app).post('/api/v1/auth/reset-password').send({
      email: 'reset.user@example.com',
      resetToken: 'invalid-token-value',
      password: 'NewPassword!2',
      confirmPassword: 'NewPassword!2',
    });
    expect(badGrantRes.status).toBe(400);
    expect(badGrantRes.body.error.code).toBe(ERROR_CODES.RESET_TOKEN_INVALID);

    // Valid reset updates stored password hash and does not auto-login
    const oldUserHash = (await userRepository.findByNormalizedEmail('reset.user@example.com'))!
      .passwordHash;
    const resetRes = await request(app).post('/api/v1/auth/reset-password').send({
      email: 'reset.user@example.com',
      resetToken,
      password: 'NewPassword!2',
      confirmPassword: 'NewPassword!2',
    });
    expect(resetRes.status).toBe(200);
    expect(resetRes.body.data).toEqual({ reset: true });
    expect(resetRes.headers['set-cookie']).toBeUndefined();

    const newUserHash = (await userRepository.findByNormalizedEmail('reset.user@example.com'))!
      .passwordHash;
    expect(newUserHash).not.toBe(oldUserHash);

    // Replaying consumed reset grant fails
    const replayGrantRes = await request(app).post('/api/v1/auth/reset-password').send({
      email: 'reset.user@example.com',
      resetToken,
      password: 'AnotherPassword!3',
      confirmPassword: 'AnotherPassword!3',
    });
    expect(replayGrantRes.status).toBe(400);
    expect(replayGrantRes.body.error.code).toBe(ERROR_CODES.RESET_TOKEN_INVALID);

    // Existing access token and refresh session are revoked
    const meRevoked = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${activeAccessToken}`);
    expect(meRevoked.status).toBe(401);
    expect(meRevoked.body.error.code).toBe(ERROR_CODES.TOKEN_REVOKED);

    // Public DTO must never expose authVersion
    const userAfterReset = await userRepository.findByNormalizedEmail('reset.user@example.com');
    expect(userAfterReset?.authVersion).toBe(1);
    expect(verifyRegRes.body.data.user.authVersion).toBeUndefined();

    // Even clearing Redis revocation entries cannot restore old access token validity due to authVersion bump
    tokenRevocationStore.clear();
    const meStillRejectedByAuthVersion = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${activeAccessToken}`);
    expect(meStillRejectedByAuthVersion.status).toBe(401);
    expect(meStillRejectedByAuthVersion.body.error.code).toBe(ERROR_CODES.TOKEN_REVOKED);

    const refreshRevoked = await request(app)
      .post('/api/v1/auth/refresh')
      .set('Origin', TRUSTED_ORIGIN)
      .set(
        'Cookie',
        buildCookieHeader({ voxora_refresh: activeRefreshToken, voxora_csrf: activeCsrfCookie }),
      )
      .set('X-CSRF-Token', activeCsrfHeader);
    expect(refreshRevoked.status).toBe(401);

    // Old password fails, new password logs in without exposing authVersion
    const oldLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'reset.user@example.com', password: 'OldPassword!1' });
    expect(oldLogin.status).toBe(401);

    const newLogin = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'reset.user@example.com', password: 'NewPassword!2' });
    expect(newLogin.status).toBe(200);
    expect(newLogin.body.data.user.authVersion).toBeUndefined();

    // Malformed JWT missing authVersion is rejected by HTTP auth middleware
    const { SignJWT } = await import('jose');
    const jwtMissingVersion = await new SignJWT({
      email: 'reset.user@example.com',
      displayName: 'Reset User',
      iatMs: Date.now(),
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(userAfterReset!.id)
      .setJti('no-version-http')
      .setIssuer(env.auth.jwtIssuer)
      .setAudience(env.auth.jwtAudience)
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(new TextEncoder().encode(env.auth.jwtAccessSecret));
    const malformedHttp = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${jwtMissingVersion}`);
    expect(malformedHttp.status).toBe(401);
    expect(malformedHttp.body.error.code).toBe(ERROR_CODES.TOKEN_INVALID);
  });

  it('enforces password-reset OTP expiry, attempts, independent resend limits, expired grant, email failure, and isolated rate limits', async () => {
    let nowMs = 1_760_000_000_000;
    const baseEnv = createTestEnv();
    const env = createTestEnv({
      auth: {
        ...baseEnv.auth,
        otpTtlSeconds: 120,
        otpResendCooldownSeconds: 30,
        otpMaxAttempts: 5,
        otpMaxResends: 2,
        passwordResetGrantTtlSeconds: 60,
      },
      rateLimit: {
        ...baseEnv.rateLimit,
        resendOtpIp: { max: 50, windowSeconds: 900 },
        resendOtpEmail: { max: 20, windowSeconds: 900 },
        verifyOtpIp: { max: 50, windowSeconds: 900 },
        verifyOtpEmail: { max: 20, windowSeconds: 900 },
        loginIp: { max: 50, windowSeconds: 900 },
        loginEmail: { max: 3, windowSeconds: 900 },
      },
    });
    const logger = createLogger({ appName: env.appName, level: 'silent' });
    const userRepository = new InMemoryUserRepository();
    const otpStore = new InMemoryOtpStore({ nowFn: () => nowMs });
    const passwordResetGrantStore = new InMemoryPasswordResetGrantStore({ nowFn: () => nowMs });
    const refreshSessionRepository = new InMemoryRefreshSessionRepository();
    const tokenRevocationStore = new InMemoryTokenRevocationStore();
    const emailProvider = new MockEmailProvider();
    const rateLimiter = new InMemoryRateLimiter({ nowFn: () => nowMs });

    const { AuthService } = await import('../../src/modules/auth/services/auth.service.js');
    const { OtpService } = await import('../../src/modules/auth/services/otp.service.js');
    const { PasswordService } = await import('../../src/modules/auth/services/password.service.js');
    const { TokenService } = await import('../../src/modules/auth/services/token.service.js');
    const { createAuthRouter } = await import('../../src/modules/auth/routes/auth.routes.js');

    const tokenService = new TokenService(
      env.auth,
      tokenRevocationStore,
      userRepository,
      () => nowMs,
    );
    const authService = new AuthService({
      authConfig: env.auth,
      logger,
      userRepository,
      otpStore,
      passwordResetGrantStore,
      refreshSessionRepository,
      tokenRevocationStore,
      passwordService: new PasswordService(),
      otpService: new OtpService(env.auth.otpHmacSecret),
      tokenService,
      emailProvider,
      nowFn: () => new Date(nowMs),
    });

    const app = createApp({
      env,
      logger,
      checkMongoHealth: async () => ({ status: 'up' }),
      checkRedisHealth: async () => ({ status: 'up' }),
      authRouter: createAuthRouter({ env, authService, tokenService, rateLimiter }),
    });

    // Register & verify user + suspended user
    await request(app).post('/api/v1/auth/register').send({
      displayName: 'Timer User',
      email: 'timer@example.com',
      password: 'OldPassword!1',
      confirmPassword: 'OldPassword!1',
    });
    const regOtp = emailProvider.getLatestForEmail('timer@example.com', 'registration')!.otp;
    await request(app)
      .post('/api/v1/auth/verify-email')
      .send({ email: 'timer@example.com', otp: regOtp });

    // Email failure on forgot-password returns 503 and does not leave a challenge behind
    emailProvider.failNextWith('SMTP timeout');
    const failedForgot = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'timer@example.com' });
    expect(failedForgot.status).toBe(503);

    const okForgot = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'timer@example.com' });
    expect(okForgot.status).toBe(202);

    // Cooldown enforced on resend
    const cooldownRes = await request(app)
      .post('/api/v1/auth/resend-password-reset-otp')
      .send({ email: 'timer@example.com' });
    expect(cooldownRes.status).toBe(429);
    expect(cooldownRes.body.error.code).toBe(ERROR_CODES.OTP_RESEND_COOLDOWN);

    // Advance past cooldown, resend 1 & 2 succeed, 3rd hits maxResends (2)
    nowMs += 31_000;
    expect(
      (
        await request(app)
          .post('/api/v1/auth/resend-password-reset-otp')
          .send({ email: 'timer@example.com' })
      ).status,
    ).toBe(202);
    nowMs += 31_000;
    expect(
      (
        await request(app)
          .post('/api/v1/auth/resend-password-reset-otp')
          .send({ email: 'timer@example.com' })
      ).status,
    ).toBe(202);
    nowMs += 31_000;
    const limitRes = await request(app)
      .post('/api/v1/auth/resend-password-reset-otp')
      .send({ email: 'timer@example.com' });
    expect(limitRes.status).toBe(429);
    expect(limitRes.body.error.code).toBe(ERROR_CODES.OTP_RESEND_LIMIT_EXCEEDED);

    // Expire OTP -> rejected, then let OTP window expire cleanly -> fresh request works
    const otpBeforeExpire = emailProvider.getLatestForEmail(
      'timer@example.com',
      'password_reset',
    )!.otp;
    nowMs += 125_000;
    const expiredOtpRes = await request(app)
      .post('/api/v1/auth/verify-password-reset-otp')
      .send({ email: 'timer@example.com', otp: otpBeforeExpire });
    expect(expiredOtpRes.status).toBe(400);
    expect(expiredOtpRes.body.error.code).toBe(ERROR_CODES.OTP_EXPIRED);

    // Fresh OTP verified -> grant issued -> expire grant after 61s -> RESET_TOKEN_EXPIRED
    await request(app).post('/api/v1/auth/forgot-password').send({ email: 'timer@example.com' });
    const freshOtp = emailProvider.getLatestForEmail('timer@example.com', 'password_reset')!.otp;
    const grantRes = await request(app)
      .post('/api/v1/auth/verify-password-reset-otp')
      .send({ email: 'timer@example.com', otp: freshOtp });
    expect(grantRes.status).toBe(200);

    nowMs += 61_000;
    const expiredGrantRes = await request(app).post('/api/v1/auth/reset-password').send({
      email: 'timer@example.com',
      resetToken: grantRes.body.data.resetToken,
      password: 'NewPassword!2',
      confirmPassword: 'NewPassword!2',
    });
    expect(expiredGrantRes.status).toBe(400);
    expect(expiredGrantRes.body.error.code).toBe(ERROR_CODES.RESET_TOKEN_EXPIRED);

    // Rate limit on reset-password (max 3 per email) returns 429 + Retry-After and does not share registration bucket
    for (let i = 0; i < 3; i += 1) {
      await request(app).post('/api/v1/auth/reset-password').send({
        email: 'ratelimit.reset@example.com',
        resetToken: 'bad',
        password: 'NewPassword!2',
        confirmPassword: 'NewPassword!2',
      });
    }
    const rlReset = await request(app).post('/api/v1/auth/reset-password').send({
      email: 'ratelimit.reset@example.com',
      resetToken: 'bad',
      password: 'NewPassword!2',
      confirmPassword: 'NewPassword!2',
    });
    expect(rlReset.status).toBe(429);
    expect(rlReset.headers['retry-after']).toBeDefined();
    expect(rlReset.body.error.code).toBe(ERROR_CODES.RATE_LIMIT_EXCEEDED);
  });

  it('wires BrevoHttpEmailProvider by default when env.email is configured and handles registration, resend, and password-reset flows over mocked fetch', async () => {
    let nowMs = 1_770_000_000_000;
    const baseEnv = createTestEnv();
    const apiKey = 'xkeysib-integration-secret-key';
    const env = createTestEnv({
      nodeEnv: 'production',
      corsOrigins: ['https://app.voxora.example'],
      auth: {
        ...baseEnv.auth,
        cookieSecure: true,
        cookieSameSite: 'none',
        otpResendCooldownSeconds: 30,
      },
      email: {
        brevoApiKey: apiKey,
        fromName: 'Voxora',
        fromAddress: 'anti26886@gmail.com',
        requestTimeoutMs: 5000,
      },
      rateLimit: {
        ...baseEnv.rateLimit,
        failMode: 'closed',
        registerIp: { max: 50, windowSeconds: 900 },
        registerEmail: { max: 20, windowSeconds: 900 },
        resendOtpIp: { max: 50, windowSeconds: 900 },
        resendOtpEmail: { max: 20, windowSeconds: 900 },
        verifyOtpIp: { max: 50, windowSeconds: 900 },
        verifyOtpEmail: { max: 20, windowSeconds: 900 },
      },
    });
    const logger = createLogger({ appName: env.appName, level: 'silent' });
    const userRepository = new InMemoryUserRepository();
    const otpStore = new InMemoryOtpStore({ nowFn: () => nowMs });
    const passwordResetGrantStore = new InMemoryPasswordResetGrantStore({ nowFn: () => nowMs });
    const refreshSessionRepository = new InMemoryRefreshSessionRepository();
    const tokenRevocationStore = new InMemoryTokenRevocationStore();
    const rateLimiter = new InMemoryRateLimiter({ nowFn: () => nowMs });

    const dispatchedEmails: Array<{
      url: string;
      headers: unknown;
      body: {
        sender: { email: string; name?: string };
        to: Array<{ email: string; name?: string }>;
        subject: string;
        htmlContent: string;
        textContent: string;
      };
    }> = [];
    let nextFailureResponse: (() => Promise<Response>) | null = null;

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (nextFailureResponse) {
        const handler = nextFailureResponse;
        nextFailureResponse = null;
        return handler();
      }

      const parsedBody = JSON.parse(
        String(init?.body),
      ) as (typeof dispatchedEmails)[number]['body'];
      dispatchedEmails.push({
        url: String(input),
        headers: init?.headers,
        body: parsedBody,
      });

      return new Response(
        JSON.stringify({ messageId: `<brevo-auth-int-${dispatchedEmails.length}@brevo.test>` }),
        {
          status: 201,
          headers: { 'content-type': 'application/json' },
        },
      );
    });

    try {
      // Missing env.email in production must refuse silent fallback
      expect(() =>
        createAuthModule({
          env: createTestEnv({ nodeEnv: 'production', email: undefined }),
          logger,
          redisClient: null,
          userRepository,
          otpStore,
          passwordResetGrantStore,
          refreshSessionRepository,
          tokenRevocationStore,
          rateLimiter,
        }),
      ).toThrow(/Brevo HTTP email configuration/);

      const authModule = createAuthModule({
        env,
        logger,
        redisClient: null,
        userRepository,
        otpStore,
        passwordResetGrantStore,
        refreshSessionRepository,
        tokenRevocationStore,
        rateLimiter,
        nowFn: () => new Date(nowMs),
      });

      const app = createApp({
        env,
        logger,
        checkMongoHealth: async () => ({ status: 'up' }),
        checkRedisHealth: async () => ({ status: 'up' }),
        authRouter: authModule.authRouter,
      });

      // 1. Provider authentication failure during registration -> 503 EMAIL_DELIVERY_FAILED without leaking secrets
      nextFailureResponse = async () =>
        new Response(JSON.stringify({ code: 'unauthorized', message: 'Key not found in Brevo' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });

      const failedRegRes = await request(app).post('/api/v1/auth/register').send({
        displayName: 'Brevo User',
        email: 'brevo.http@example.com',
        password: 'StrongPassword!1',
        confirmPassword: 'StrongPassword!1',
      });
      expect(failedRegRes.status).toBe(503);
      expect(failedRegRes.body).toEqual({
        success: false,
        message: 'Unable to deliver verification email',
        error: {
          code: ERROR_CODES.EMAIL_DELIVERY_FAILED,
        },
      });
      expect(JSON.stringify(failedRegRes.body)).not.toContain(apiKey);
      expect(JSON.stringify(failedRegRes.body)).not.toContain('Key not found in Brevo');
      expect(await userRepository.findByNormalizedEmail('brevo.http@example.com')).toBeNull();

      // 2. Successful registration dispatches through Brevo HTTPS API
      const regRes = await request(app).post('/api/v1/auth/register').send({
        displayName: 'Brevo User',
        email: 'brevo.http@example.com',
        password: 'StrongPassword!1',
        confirmPassword: 'StrongPassword!1',
      });
      expect(regRes.status).toBe(201);
      expect(dispatchedEmails).toHaveLength(1);
      expect(dispatchedEmails[0]?.url).toBe(BREVO_TRANSACTIONAL_EMAIL_API_URL);
      expect(dispatchedEmails[0]?.headers).toMatchObject({
        'api-key': apiKey,
        'Content-Type': 'application/json',
      });
      expect(dispatchedEmails[0]?.body.sender).toEqual({
        email: 'anti26886@gmail.com',
        name: 'Voxora',
      });
      expect(dispatchedEmails[0]?.body.to).toEqual([
        {
          email: 'brevo.http@example.com',
          name: 'Brevo User',
        },
      ]);

      // 3. Resend verification uses Brevo HTTPS API
      nowMs += 31_000;
      const resendRes = await request(app)
        .post('/api/v1/auth/resend-verification')
        .send({ email: 'brevo.http@example.com' });
      expect(resendRes.status).toBe(200);
      expect(dispatchedEmails).toHaveLength(2);
      const regOtpMatch = dispatchedEmails[1]!.body.textContent.match(
        /Verification code:\s*(\d{6})/,
      );
      expect(regOtpMatch?.[1]).toMatch(/^\d{6}$/);

      // Verify account
      const verifyRes = await request(app)
        .post('/api/v1/auth/verify-email')
        .send({ email: 'brevo.http@example.com', otp: regOtpMatch![1] });
      expect(verifyRes.status).toBe(200);

      // 4. Forgot-password and resend-password-reset-otp use Brevo HTTPS API and handle 5xx safely
      const forgotRes = await request(app)
        .post('/api/v1/auth/forgot-password')
        .send({ email: 'brevo.http@example.com' });
      expect(forgotRes.status).toBe(202);
      expect(dispatchedEmails).toHaveLength(3);
      expect(dispatchedEmails[2]?.body.subject).toBe('Password reset for Voxora');

      nowMs += 31_000;
      nextFailureResponse = async () =>
        new Response(JSON.stringify({ message: 'Internal Brevo error' }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      const failedResetResend = await request(app)
        .post('/api/v1/auth/resend-password-reset-otp')
        .send({ email: 'brevo.http@example.com' });
      expect(failedResetResend.status).toBe(503);
      expect(failedResetResend.body.error.code).toBe(ERROR_CODES.EMAIL_DELIVERY_FAILED);

      const okResetResend = await request(app)
        .post('/api/v1/auth/resend-password-reset-otp')
        .send({ email: 'brevo.http@example.com' });
      expect(okResetResend.status).toBe(202);
      expect(dispatchedEmails).toHaveLength(4);
      expect(fetchSpy).toHaveBeenCalledTimes(6);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
