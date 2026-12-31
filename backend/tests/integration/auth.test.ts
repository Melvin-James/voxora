import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import type { AppEnv } from '../../src/config/env.js';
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
    refreshSessionRepository,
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
    const { TokenService } = await import('../../src/modules/auth/services/token.service.js');
    const { createAuthRouter } = await import('../../src/modules/auth/routes/auth.routes.js');

    const tokenService = new TokenService(env.auth, tokenRevocationStore);
    const authService = new AuthService({
      authConfig: env.auth,
      logger,
      userRepository,
      otpStore,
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
});
