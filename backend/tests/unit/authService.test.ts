import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { ServiceUnavailableError } from '../../src/common/errors/AppError.js';
import { EmailProviderError } from '../../src/infrastructure/email/email.types.js';
import { MockEmailProvider } from '../../src/infrastructure/email/mockEmailProvider.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import {
  InMemoryRefreshSessionRepository,
  InMemoryUserRepository,
} from '../../src/modules/auth/repositories/inMemoryAuth.repositories.js';
import { AuthService } from '../../src/modules/auth/services/auth.service.js';
import { InMemoryOtpStore } from '../../src/modules/auth/services/inMemoryOtpStore.js';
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
  const otpStore = new InMemoryOtpStore({ nowFn: () => currentMs });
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
    otpStore,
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
    otpStore,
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
  it('registers pending user, rolls back on initial email failure or Redis OTP failure, and recovers on retry', async () => {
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

    // Simulated Redis outage during registration also rolls back newly created pending user
    const issueSpy = vi
      .spyOn(h.otpStore, 'issueInitialChallenge')
      .mockRejectedValueOnce(new ServiceUnavailableError('Redis down'));

    await expect(
      h.authService.register({
        displayName: 'Alex Rivera',
        email: '  Alex@Example.COM ',
        password: 'StrongPassword!1',
        confirmPassword: 'StrongPassword!1',
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
    });
    expect(await h.userRepository.findByNormalizedEmail('alex@example.com')).toBeNull();
    issueSpy.mockRestore();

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

    const user = (await h.userRepository.findByNormalizedEmail('alex@example.com'))!;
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
    expect(h.otpStore.getChallengeSnapshot(user.id)).toBeNull();

    // Subsequent reuse is also rejected
    await expect(
      h.authService.verifyEmail({ email: 'alex@example.com', otp }, meta),
    ).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('enforces OTP expiry, immediate invalidation on max attempts, resend cooldown preservation, and safe email failure rollback', async () => {
    const h = createAuthServiceHarness();
    await h.authService.register({
      displayName: 'Sam',
      email: 'sam@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const user = (await h.userRepository.findByNormalizedEmail('sam@example.com'))!;
    const firstOtp = h.emailProvider.getLatestForEmail('sam@example.com')!.otp;

    // Resend during 60s cooldown fails
    await expect(
      h.authService.resendVerification({ email: 'sam@example.com' }),
    ).rejects.toMatchObject({
      code: ERROR_CODES.OTP_RESEND_COOLDOWN,
      retryAfterSeconds: 60,
    });

    // Failed resend email after cooldown restores firstOtp so it remains usable
    h.advanceSeconds(61);
    h.emailProvider.failNextWith('Brevo SMTP transient failure');
    await expect(
      h.authService.resendVerification({ email: 'sam@example.com' }),
    ).rejects.toBeInstanceOf(EmailProviderError);
    expect(h.otpStore.getChallengeSnapshot(user.id)).not.toBeNull();

    // Immediate retry succeeds and invalidates firstOtp
    await h.authService.resendVerification({ email: 'sam@example.com' });
    const secondOtp = h.emailProvider.getLatestForEmail('sam@example.com')!.otp;

    let attemptsUsed = 0;
    if (firstOtp !== secondOtp) {
      await expect(
        h.authService.verifyEmail({ email: 'sam@example.com', otp: firstOtp }, meta),
      ).rejects.toMatchObject({ code: ERROR_CODES.OTP_INVALID });
      attemptsUsed = 1;
    }

    // Wrong attempts up to maxAttempts - 1 return OTP_INVALID; the 5th returns OTP_ATTEMPTS_EXCEEDED and deletes challenge immediately
    const wrongOtp = secondOtp === '000000' ? '111111' : '000000';
    for (let i = attemptsUsed + 1; i <= 4; i += 1) {
      await expect(
        h.authService.verifyEmail({ email: 'sam@example.com', otp: wrongOtp }, meta),
      ).rejects.toMatchObject({ code: ERROR_CODES.OTP_INVALID });
    }

    await expect(
      h.authService.verifyEmail({ email: 'sam@example.com', otp: wrongOtp }, meta),
    ).rejects.toMatchObject({ code: ERROR_CODES.OTP_ATTEMPTS_EXCEEDED });

    // Challenge is deleted immediately upon reaching max attempts
    expect(h.otpStore.getChallengeSnapshot(user.id)).toBeNull();

    // Even valid OTP fails after max-attempt deletion
    await expect(
      h.authService.verifyEmail({ email: 'sam@example.com', otp: secondOtp }, meta),
    ).rejects.toMatchObject({ code: ERROR_CODES.OTP_INVALID });

    // Resend cooldown is still enforced even though the challenge key was deleted
    await expect(
      h.authService.resendVerification({ email: 'sam@example.com' }),
    ).rejects.toMatchObject({
      code: ERROR_CODES.OTP_RESEND_COOLDOWN,
    });

    // Resend after cooldown issues new OTP, then test expiry after 10 minutes
    h.advanceSeconds(61);
    await h.authService.resendVerification({ email: 'sam@example.com' });
    const thirdOtp = h.emailProvider.getLatestForEmail('sam@example.com')!.otp;

    h.advanceSeconds(601);
    await expect(
      h.authService.verifyEmail({ email: 'sam@example.com', otp: thirdOtp }, meta),
    ).rejects.toMatchObject({ code: ERROR_CODES.OTP_EXPIRED });
    expect(h.otpStore.getChallengeSnapshot(user.id)).toBeNull();
  });

  it('recovers safely when MongoDB fails after OTP consumption and invalidates OTP on pending user deletion', async () => {
    const h = createAuthServiceHarness();

    // 1. MongoDB activation failure after Redis OTP consumption
    await h.authService.register({
      displayName: 'Recovery User',
      email: 'recover@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const otp1 = h.emailProvider.getLatestForEmail('recover@example.com')!.otp;
    const markVerifiedSpy = vi
      .spyOn(h.userRepository, 'markEmailVerified')
      .mockRejectedValueOnce(new Error('MongoDB primary stepdown'));

    await expect(
      h.authService.verifyEmail({ email: 'recover@example.com', otp: otp1 }, meta),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      details: { recoveryAction: 'resend_verification' },
    });
    markVerifiedSpy.mockRestore();

    // Consumed OTP cannot be reused
    await expect(
      h.authService.verifyEmail({ email: 'recover@example.com', otp: otp1 }, meta),
    ).rejects.toMatchObject({ code: ERROR_CODES.OTP_INVALID });

    // Resend cooldown was cleared so recovery resend works immediately without waiting 60s
    await h.authService.resendVerification({ email: 'recover@example.com' });
    const otp2 = h.emailProvider.getLatestForEmail('recover@example.com')!.otp;
    const recoveredSession = await h.authService.verifyEmail(
      { email: 'recover@example.com', otp: otp2 },
      meta,
    );
    expect(recoveredSession.user.emailVerified).toBe(true);

    // 2. MongoDB session persistence failure after markEmailVerified succeeds -> login recovery works
    await h.authService.register({
      displayName: 'Session Recovery',
      email: 'session.recover@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const otpSession = h.emailProvider.getLatestForEmail('session.recover@example.com')!.otp;
    const createSessionSpy = vi
      .spyOn(h.refreshSessionRepository, 'create')
      .mockRejectedValueOnce(new Error('MongoDB write timeout'));

    await expect(
      h.authService.verifyEmail({ email: 'session.recover@example.com', otp: otpSession }, meta),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      details: { recoveryAction: 'login', emailVerified: true },
    });
    createSessionSpy.mockRestore();

    const loginSession = await h.authService.login(
      { email: 'session.recover@example.com', password: 'StrongPassword!1' },
      meta,
    );
    expect(loginSession.user.emailVerified).toBe(true);

    // 3. Deleting a pending user immediately invalidates associated OTP and resend metadata
    await h.authService.register({
      displayName: 'Deleted Pending',
      email: 'delete.pending@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const pendingUser = (await h.userRepository.findByNormalizedEmail(
      'delete.pending@example.com',
    ))!;
    expect(h.otpStore.getChallengeSnapshot(pendingUser.id)).not.toBeNull();

    await expect(h.authService.deletePendingUser(pendingUser.id)).resolves.toBe(true);
    expect(h.otpStore.getChallengeSnapshot(pendingUser.id)).toBeNull();
    expect(h.otpStore.getMetaSnapshot(pendingUser.id)).toBeNull();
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
