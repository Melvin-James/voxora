import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { EmailProviderError } from '../../src/infrastructure/email/email.types.js';
import { MockEmailProvider } from '../../src/infrastructure/email/mockEmailProvider.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import {
  InMemoryEmailOtpRepository,
  InMemoryRefreshSessionRepository,
  InMemoryUserRepository,
} from '../../src/modules/auth/repositories/inMemoryAuth.repositories.js';
import { AuthService } from '../../src/modules/auth/services/auth.service.js';
import { OtpService } from '../../src/modules/auth/services/otp.service.js';
import { PasswordService } from '../../src/modules/auth/services/password.service.js';
import { TokenService } from '../../src/modules/auth/services/token.service.js';
import { InMemoryTokenRevocationStore } from '../../src/modules/auth/services/tokenRevocation.service.js';
import { createTestEnv } from '../helpers/testEnv.js';

function createAuthServiceHarness() {
  let currentMs = 1_700_000_000_000;
  const env = createTestEnv();
  const logger = createLogger({ appName: env.appName, level: 'silent' });
  const userRepository = new InMemoryUserRepository();
  const emailOtpRepository = new InMemoryEmailOtpRepository();
  const refreshSessionRepository = new InMemoryRefreshSessionRepository();
  const tokenRevocationStore = new InMemoryTokenRevocationStore();
  const emailProvider = new MockEmailProvider();
  const passwordService = new PasswordService();
  const otpService = new OtpService(env.auth.otpHmacSecret);
  const tokenService = new TokenService(env.auth, tokenRevocationStore);

  const authService = new AuthService({
    authConfig: env.auth,
    logger,
    userRepository,
    emailOtpRepository,
    refreshSessionRepository,
    tokenRevocationStore,
    passwordService,
    otpService,
    tokenService,
    emailProvider,
    nowFn: () => new Date(currentMs),
  });

  return {
    env,
    authService,
    userRepository,
    emailOtpRepository,
    refreshSessionRepository,
    tokenRevocationStore,
    emailProvider,
    tokenService,
    advanceSeconds: (seconds: number) => {
      currentMs += seconds * 1000;
    },
  };
}

const meta = { userAgent: 'vitest', ipAddress: '127.0.0.1' };

describe('AuthService Unit Tests', () => {
  it('registers pending user, rolls back on initial email failure, and recovers on retry', async () => {
    const h = createAuthServiceHarness();
    h.emailProvider.failNextWith('Brevo connection reset');

    await expect(
      h.authService.register({
        displayName: 'Alex Rivera',
        email: '  Alex@Example.COM ',
        password: 'StrongPassword!1',
        confirmPassword: 'StrongPassword!1',
      }),
    ).rejects.toBeInstanceOf(EmailProviderError);

    expect(await h.userRepository.findByNormalizedEmail('alex@example.com')).toBeNull();

    const reg = await h.authService.register({
      displayName: 'Alex Rivera',
      email: '  Alex@Example.COM ',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });

    expect(reg.email).toBe('alex@example.com');
    expect(reg.maskedEmail).toBe('al***@example.com');
    const sent = h.emailProvider.getLatestForEmail('alex@example.com');
    expect(sent?.otp).toMatch(/^\d{6}$/);
  });

  it('prevents OTP reuse and enforces concurrent verification atomicity', async () => {
    const h = createAuthServiceHarness();
    await h.authService.register({
      displayName: 'Alex',
      email: 'alex@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });

    const otp = h.emailProvider.getLatestForEmail('alex@example.com')!.otp;

    const results = await Promise.allSettled([
      h.authService.verifyEmail({ email: 'alex@example.com', otp }, meta),
      h.authService.verifyEmail({ email: 'alex@example.com', otp }, meta),
      h.authService.verifyEmail({ email: 'alex@example.com', otp }, meta),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(2);

    // Subsequent reuse is also rejected
    await expect(
      h.authService.verifyEmail({ email: 'alex@example.com', otp }, meta),
    ).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('enforces OTP expiry, attempt limits, resend cooldown, and invalidates prior OTP on resend', async () => {
    const h = createAuthServiceHarness();
    await h.authService.register({
      displayName: 'Sam',
      email: 'sam@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const firstOtp = h.emailProvider.getLatestForEmail('sam@example.com')!.otp;

    // Resend during 60s cooldown fails
    await expect(
      h.authService.resendVerification({ email: 'sam@example.com' }),
    ).rejects.toMatchObject({
      code: ERROR_CODES.OTP_RESEND_COOLDOWN,
      retryAfterSeconds: 60,
    });

    // Advance past cooldown -> resend succeeds and invalidates firstOtp
    h.advanceSeconds(61);
    await h.authService.resendVerification({ email: 'sam@example.com' });
    const secondOtp = h.emailProvider.getLatestForEmail('sam@example.com')!.otp;

    let attemptsUsed = 0;
    if (firstOtp !== secondOtp) {
      await expect(
        h.authService.verifyEmail({ email: 'sam@example.com', otp: firstOtp }, meta),
      ).rejects.toMatchObject({ code: ERROR_CODES.OTP_INVALID });
      attemptsUsed = 1;
    }

    // Wrong attempts up to maxAttempts - 1 return OTP_INVALID; the 5th returns OTP_ATTEMPTS_EXCEEDED
    const wrongOtp = secondOtp === '000000' ? '111111' : '000000';
    for (let i = attemptsUsed + 1; i <= 4; i += 1) {
      await expect(
        h.authService.verifyEmail({ email: 'sam@example.com', otp: wrongOtp }, meta),
      ).rejects.toMatchObject({ code: ERROR_CODES.OTP_INVALID });
    }

    await expect(
      h.authService.verifyEmail({ email: 'sam@example.com', otp: wrongOtp }, meta),
    ).rejects.toMatchObject({ code: ERROR_CODES.OTP_ATTEMPTS_EXCEEDED });

    // Even valid OTP fails once attempts exceeded
    await expect(
      h.authService.verifyEmail({ email: 'sam@example.com', otp: secondOtp }, meta),
    ).rejects.toMatchObject({ code: ERROR_CODES.OTP_ATTEMPTS_EXCEEDED });

    // Resend after cooldown issues new OTP, then test expiry after 10 minutes
    h.advanceSeconds(61);
    await h.authService.resendVerification({ email: 'sam@example.com' });
    const thirdOtp = h.emailProvider.getLatestForEmail('sam@example.com')!.otp;

    h.advanceSeconds(601);
    await expect(
      h.authService.verifyEmail({ email: 'sam@example.com', otp: thirdOtp }, meta),
    ).rejects.toMatchObject({ code: ERROR_CODES.OTP_EXPIRED });
  });

  it('rotates refresh tokens, revokes session family on reuse, and supports logout / logout-all', async () => {
    const h = createAuthServiceHarness();
    await h.authService.register({
      displayName: 'Jordan',
      email: 'jordan@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const otp = h.emailProvider.getLatestForEmail('jordan@example.com')!.otp;
    const session1 = await h.authService.verifyEmail({ email: 'jordan@example.com', otp }, meta);

    // Duplicate registration of verified user fails with 409
    await expect(
      h.authService.register({
        displayName: 'Jordan',
        email: 'jordan@example.com',
        password: 'StrongPassword!1',
        confirmPassword: 'StrongPassword!1',
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.EMAIL_ALREADY_REGISTERED });

    const session2 = await h.authService.refresh(session1.refreshToken, meta);
    expect(session2.refreshToken).not.toBe(session1.refreshToken);

    // Reusing rotated token 1 revokes family (including token 2!)
    await expect(h.authService.refresh(session1.refreshToken, meta)).rejects.toMatchObject({
      code: ERROR_CODES.REFRESH_TOKEN_REUSED,
    });
    await expect(h.authService.refresh(session2.refreshToken, meta)).rejects.toMatchObject({
      code: ERROR_CODES.REFRESH_TOKEN_REUSED,
    });

    // Fresh login + logoutAll
    const loginSession = await h.authService.login(
      { email: 'jordan@example.com', password: 'StrongPassword!1' },
      meta,
    );
    const verifiedClaims = await h.tokenService.verifyAccessToken(loginSession.accessToken);
    const logoutAllRes = await h.authService.logoutAll(verifiedClaims);
    expect(logoutAllRes.revokedCount).toBe(1);

    await expect(h.tokenService.verifyAccessToken(loginSession.accessToken)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_REVOKED,
    });
  });
});
