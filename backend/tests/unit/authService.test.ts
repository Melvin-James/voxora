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
import { InMemoryPasswordResetGrantStore } from '../../src/modules/auth/services/passwordResetGrantStore.js';
import { TokenService } from '../../src/modules/auth/services/token.service.js';
import { InMemoryTokenRevocationStore } from '../../src/modules/auth/services/tokenRevocation.service.js';
import { createTestEnv } from '../helpers/testEnv.js';

function createAuthServiceHarness() {
  let currentMs = 1_700_000_000_000;
  const env = createTestEnv();
  const logger = createLogger({ appName: env.appName, level: 'silent' });
  const userRepository = new InMemoryUserRepository();
  const otpStore = new InMemoryOtpStore({ nowFn: () => currentMs });
  const passwordResetGrantStore = new InMemoryPasswordResetGrantStore({ nowFn: () => currentMs });
  const refreshSessionRepository = new InMemoryRefreshSessionRepository();
  const tokenRevocationStore = new InMemoryTokenRevocationStore();
  const emailProvider = new MockEmailProvider();
  const passwordService = new PasswordService();
  const otpService = new OtpService(env.auth.otpHmacSecret);
  const tokenService = new TokenService(
    env.auth,
    tokenRevocationStore,
    userRepository,
    () => currentMs,
  );

  const authService = new AuthService({
    authConfig: env.auth,
    logger,
    userRepository,
    otpStore,
    passwordResetGrantStore,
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
    logger,
    authService,
    userRepository,
    otpStore,
    passwordResetGrantStore,
    refreshSessionRepository,
    tokenRevocationStore,
    emailProvider,
    passwordService,
    otpService,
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

  it('completes forgot-password -> OTP verify -> grant -> reset password -> revokes sessions -> allows new login', async () => {
    const h = createAuthServiceHarness();
    await h.authService.register({
      displayName: 'Morgan',
      email: 'morgan@example.com',
      password: 'OldPassword!1',
      confirmPassword: 'OldPassword!1',
    });
    const regOtp = h.emailProvider.getLatestForEmail('morgan@example.com', 'registration')!.otp;
    const session1 = await h.authService.verifyEmail(
      { email: 'morgan@example.com', otp: regOtp },
      meta,
    );

    const forgotRes = await h.authService.requestPasswordReset({ email: 'morgan@example.com' });
    expect(forgotRes).toEqual({ expiresInSeconds: 600, resendCooldownSeconds: 60 });

    const resetEmail = h.emailProvider.getLatestForEmail('morgan@example.com', 'password_reset')!;
    expect(resetEmail.subject).toBe('Password reset for Voxora');

    const grantRes = await h.authService.verifyPasswordResetOtp({
      email: 'morgan@example.com',
      otp: resetEmail.otp,
    });
    expect(grantRes.expiresInSeconds).toBe(300);
    expect(grantRes.resetToken.length).toBeGreaterThan(30);

    // OTP cannot be reused
    await expect(
      h.authService.verifyPasswordResetOtp({ email: 'morgan@example.com', otp: resetEmail.otp }),
    ).rejects.toMatchObject({ code: ERROR_CODES.OTP_INVALID });

    h.advanceSeconds(1);
    const resetResult = await h.authService.resetPassword({
      email: 'morgan@example.com',
      resetToken: grantRes.resetToken,
      password: 'NewPassword!2',
      confirmPassword: 'NewPassword!2',
    });
    expect(resetResult).toEqual({ reset: true });

    // Replaying consumed grant fails
    await expect(
      h.authService.resetPassword({
        email: 'morgan@example.com',
        resetToken: grantRes.resetToken,
        password: 'AnotherPassword!3',
        confirmPassword: 'AnotherPassword!3',
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.RESET_TOKEN_INVALID });

    // Existing refresh and access tokens are revoked
    await expect(h.authService.refresh(session1.refreshToken, meta)).rejects.toMatchObject({
      code: ERROR_CODES.REFRESH_TOKEN_REUSED,
    });
    await expect(h.tokenService.verifyAccessToken(session1.accessToken)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_REVOKED,
    });

    // Old password fails, new password succeeds
    await expect(
      h.authService.login({ email: 'morgan@example.com', password: 'OldPassword!1' }, meta),
    ).rejects.toMatchObject({ code: ERROR_CODES.INVALID_CREDENTIALS });

    h.advanceSeconds(1);
    const newSession = await h.authService.login(
      { email: 'morgan@example.com', password: 'NewPassword!2' },
      meta,
    );
    expect(newSession.user.email).toBe('morgan@example.com');
  });

  it('isolates password_reset OTPs from registration OTPs and enforces unverified/suspended/expiry/attempt/resend rules', async () => {
    const h = createAuthServiceHarness();

    // Unverified user does not receive password-reset OTP
    await h.authService.register({
      displayName: 'Pending',
      email: 'pending@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });
    const pendingRegOtp = h.emailProvider.getLatestForEmail(
      'pending@example.com',
      'registration',
    )!.otp;

    await h.authService.requestPasswordReset({ email: 'pending@example.com' });
    expect(
      h.emailProvider.getLatestForEmail('pending@example.com', 'password_reset'),
    ).toBeUndefined();

    // Verified user setup + manual registration challenge to verify strict purpose isolation
    await h.authService.verifyEmail({ email: 'pending@example.com', otp: pendingRegOtp }, meta);
    const verifiedUser = (await h.userRepository.findByNormalizedEmail('pending@example.com'))!;

    const manualRegHash = h.otpService.hashOtp('pending@example.com', 'registration', '111222');
    await h.otpStore.issueInitialChallenge({
      userId: verifiedUser.id,
      purpose: 'registration',
      otpHash: manualRegHash,
      ttlSeconds: 600,
      maxAttempts: 5,
      maxResends: 5,
    });

    await h.authService.requestPasswordReset({ email: 'pending@example.com' });
    const resetOtp = h.emailProvider.getLatestForEmail(
      'pending@example.com',
      'password_reset',
    )!.otp;

    // Registration OTP cannot verify password reset
    await expect(
      h.authService.verifyPasswordResetOtp({ email: 'pending@example.com', otp: '111222' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.OTP_INVALID });

    // Resend within 60s cooldown rejected without affecting registration metadata
    await expect(
      h.authService.resendPasswordResetOtp({ email: 'pending@example.com' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.OTP_RESEND_COOLDOWN });

    // Registration challenge remains untouched
    expect(h.otpStore.getChallengeSnapshot(verifiedUser.id, 'registration')?.otpHash).toBe(
      manualRegHash,
    );

    // Exhaust 4 remaining attempts -> 5th fails with OTP_ATTEMPTS_EXCEEDED
    const wrongOtp = resetOtp === '000000' ? '999999' : '000000';
    for (let i = 0; i < 3; i += 1) {
      await expect(
        h.authService.verifyPasswordResetOtp({ email: 'pending@example.com', otp: wrongOtp }),
      ).rejects.toMatchObject({ code: ERROR_CODES.OTP_INVALID });
    }
    await expect(
      h.authService.verifyPasswordResetOtp({ email: 'pending@example.com', otp: wrongOtp }),
    ).rejects.toMatchObject({ code: ERROR_CODES.OTP_ATTEMPTS_EXCEEDED });

    // Advance 61s -> resend succeeds up to maxResends (5), 6th resend fails with OTP_RESEND_LIMIT_EXCEEDED
    for (let r = 1; r <= 5; r += 1) {
      h.advanceSeconds(61);
      await h.authService.resendPasswordResetOtp({ email: 'pending@example.com' });
    }
    h.advanceSeconds(61);
    await expect(
      h.authService.resendPasswordResetOtp({ email: 'pending@example.com' }),
    ).rejects.toMatchObject({ code: ERROR_CODES.OTP_RESEND_LIMIT_EXCEEDED });

    // Verify expiry after 601s
    const latestResetOtp = h.emailProvider.getLatestForEmail(
      'pending@example.com',
      'password_reset',
    )!.otp;
    h.advanceSeconds(601);
    await expect(
      h.authService.verifyPasswordResetOtp({ email: 'pending@example.com', otp: latestResetOtp }),
    ).rejects.toMatchObject({ code: ERROR_CODES.OTP_EXPIRED });
  });

  it('handles email, grant-store, MongoDB update, and session-revocation failures safely during password reset', async () => {
    const h = createAuthServiceHarness();
    await h.authService.register({
      displayName: 'Fail Safe',
      email: 'failsafe@example.com',
      password: 'OldPassword!1',
      confirmPassword: 'OldPassword!1',
    });
    const regOtp = h.emailProvider.getLatestForEmail('failsafe@example.com', 'registration')!.otp;
    await h.authService.verifyEmail({ email: 'failsafe@example.com', otp: regOtp }, meta);
    const user = (await h.userRepository.findByNormalizedEmail('failsafe@example.com'))!;

    // 1. Email delivery failure on initial forgotPassword cleans up challenge
    h.emailProvider.failNextWith('Brevo SMTP down');
    await expect(
      h.authService.requestPasswordReset({ email: 'failsafe@example.com' }),
    ).rejects.toBeInstanceOf(EmailProviderError);
    expect(h.otpStore.getChallengeSnapshot(user.id, 'password_reset')).toBeNull();
    expect(h.otpStore.getMetaSnapshot(user.id, 'password_reset')).toBeNull();

    // 2. Retry succeeds, then grant creation failure clears cooldown so user can immediately resend
    await h.authService.requestPasswordReset({ email: 'failsafe@example.com' });
    const otp1 = h.emailProvider.getLatestForEmail('failsafe@example.com', 'password_reset')!.otp;
    const issueGrantSpy = vi
      .spyOn(h.passwordResetGrantStore, 'issueGrant')
      .mockRejectedValueOnce(new ServiceUnavailableError('Redis down'));

    await expect(
      h.authService.verifyPasswordResetOtp({ email: 'failsafe@example.com', otp: otp1 }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      details: { recoveryAction: 'resend_password_reset_otp' },
    });
    issueGrantSpy.mockRestore();

    // Immediate resend succeeds because cooldown was cleared
    await h.authService.resendPasswordResetOtp({ email: 'failsafe@example.com' });
    const otp2 = h.emailProvider.getLatestForEmail('failsafe@example.com', 'password_reset')!.otp;
    const grant2 = await h.authService.verifyPasswordResetOtp({
      email: 'failsafe@example.com',
      otp: otp2,
    });

    // 3. MongoDB updatePasswordHash failure after grant consumption deletes grant & fails safely
    const updateSpy = vi
      .spyOn(h.userRepository, 'updatePasswordHash')
      .mockRejectedValueOnce(new Error('MongoDB primary stepdown'));
    await expect(
      h.authService.resetPassword({
        email: 'failsafe@example.com',
        resetToken: grant2.resetToken,
        password: 'NewPassword!2',
        confirmPassword: 'NewPassword!2',
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      details: { recoveryAction: 'restart_password_reset' },
    });
    updateSpy.mockRestore();
    expect(h.passwordResetGrantStore.getSnapshot(user.id)).toBeNull();

    // 4. Defense-in-depth revocation cleanup failure after authVersion increment logs and still returns { reset: true },
    // while prior credentials remain unusable because authVersion has already incremented.
    const preResetSession = await h.authService.login(
      { email: 'failsafe@example.com', password: 'OldPassword!1' },
      meta,
    );
    await h.authService.resendPasswordResetOtp({ email: 'failsafe@example.com' });
    const otp3 = h.emailProvider.getLatestForEmail('failsafe@example.com', 'password_reset')!.otp;
    const grant3 = await h.authService.verifyPasswordResetOtp({
      email: 'failsafe@example.com',
      otp: otp3,
    });

    const revokeMongoSpy = vi
      .spyOn(h.refreshSessionRepository, 'revokeAllForUser')
      .mockRejectedValueOnce(new Error('MongoDB timeout'));
    const revokeRedisSpy = vi
      .spyOn(h.tokenRevocationStore, 'revokeUserTokensBefore')
      .mockRejectedValueOnce(new Error('Redis timeout'));
    const loggerErrorSpy = vi.spyOn(h.logger, 'error');

    await expect(
      h.authService.resetPassword({
        email: 'failsafe@example.com',
        resetToken: grant3.resetToken,
        password: 'NewPassword!3',
        confirmPassword: 'NewPassword!3',
      }),
    ).resolves.toEqual({ reset: true });
    expect(revokeRedisSpy).toHaveBeenCalledTimes(1);
    expect(loggerErrorSpy).toHaveBeenCalled();

    // Even when both defense-in-depth cleanups failed, prior JWT & refresh token are rejected due to authVersion bump
    await expect(
      h.tokenService.verifyAccessToken(preResetSession.accessToken),
    ).rejects.toMatchObject({ code: ERROR_CODES.TOKEN_REVOKED });
    await expect(h.authService.refresh(preResetSession.refreshToken, meta)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_REVOKED,
    });

    revokeMongoSpy.mockRestore();
    revokeRedisSpy.mockRestore();
    loggerErrorSpy.mockRestore();
  });

  it('skips Argon2id hashing on invalid/expired grants and treats legacy users without authVersion as version 0', async () => {
    const h = createAuthServiceHarness();
    const legacyHash = await h.passwordService.hashPassword('LegacyPassword!1');

    h.userRepository.seedLegacyUserWithoutAuthVersion({
      id: 'legacy-user-1',
      email: 'Legacy@Example.com',
      normalizedEmail: 'legacy@example.com',
      displayName: 'Legacy User',
      passwordHash: legacyHash,
      emailVerified: true,
      emailVerifiedAt: new Date(1_699_000_000_000),
      status: 'active',
      createdAt: new Date(1_699_000_000_000),
      updatedAt: new Date(1_699_000_000_000),
    });

    const loadedLegacy = await h.userRepository.findById('legacy-user-1');
    expect(loadedLegacy?.authVersion).toBe(0);

    // Login issues authVersion 0 for legacy user
    const session = await h.authService.login(
      { email: 'legacy@example.com', password: 'LegacyPassword!1' },
      meta,
    );
    const verifiedClaims = await h.tokenService.verifyAccessToken(session.accessToken);
    expect(verifiedClaims.authVersion).toBe(0);

    // Request OTP & try invalid grant -> hashPassword must NOT be invoked
    await h.authService.requestPasswordReset({ email: 'legacy@example.com' });
    const resetOtp = h.emailProvider.getLatestForEmail('legacy@example.com', 'password_reset')!.otp;
    const grant = await h.authService.verifyPasswordResetOtp({
      email: 'legacy@example.com',
      otp: resetOtp,
    });

    const hashSpy = vi.spyOn(h.passwordService, 'hashPassword');
    await expect(
      h.authService.resetPassword({
        email: 'legacy@example.com',
        resetToken: 'wrong-reset-token',
        password: 'UpdatedPassword!2',
        confirmPassword: 'UpdatedPassword!2',
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.RESET_TOKEN_INVALID });
    expect(hashSpy).not.toHaveBeenCalled();

    // Valid grant resets password & increments authVersion from 0 -> 1
    await expect(
      h.authService.resetPassword({
        email: 'legacy@example.com',
        resetToken: grant.resetToken,
        password: 'UpdatedPassword!2',
        confirmPassword: 'UpdatedPassword!2',
      }),
    ).resolves.toEqual({ reset: true });
    expect(hashSpy).toHaveBeenCalledTimes(1);

    const afterReset = await h.userRepository.findById('legacy-user-1');
    expect(afterReset?.authVersion).toBe(1);

    // Expired grant after fresh request must also skip Argon2id hashing
    await h.authService.requestPasswordReset({ email: 'legacy@example.com' });
    const otp2 = h.emailProvider.getLatestForEmail('legacy@example.com', 'password_reset')!.otp;
    const grant2 = await h.authService.verifyPasswordResetOtp({
      email: 'legacy@example.com',
      otp: otp2,
    });
    h.advanceSeconds(301);
    hashSpy.mockClear();
    await expect(
      h.authService.resetPassword({
        email: 'legacy@example.com',
        resetToken: grant2.resetToken,
        password: 'AnotherPassword!3',
        confirmPassword: 'AnotherPassword!3',
      }),
    ).rejects.toMatchObject({ code: ERROR_CODES.RESET_TOKEN_EXPIRED });
    expect(hashSpy).not.toHaveBeenCalled();
    hashSpy.mockRestore();
  });

  it('prevents login racing with password reset from issuing usable credentials for the old password', async () => {
    const h = createAuthServiceHarness();
    await h.authService.register({
      displayName: 'Race Login',
      email: 'race.login@example.com',
      password: 'OldPassword!1',
      confirmPassword: 'OldPassword!1',
    });
    const regOtp = h.emailProvider.getLatestForEmail('race.login@example.com', 'registration')!.otp;
    await h.authService.verifyEmail({ email: 'race.login@example.com', otp: regOtp }, meta);

    await h.authService.requestPasswordReset({ email: 'race.login@example.com' });
    const resetOtp = h.emailProvider.getLatestForEmail(
      'race.login@example.com',
      'password_reset',
    )!.otp;
    const grant = await h.authService.verifyPasswordResetOtp({
      email: 'race.login@example.com',
      otp: resetOtp,
    });

    // Pause login right while verifying old password hash, complete password reset concurrently
    let releaseVerifyPassword!: () => void;
    let signalVerifyEntered!: () => void;
    const verifyEntered = new Promise<void>((resolve) => {
      signalVerifyEntered = resolve;
    });
    const verifyGate = new Promise<void>((resolve) => {
      releaseVerifyPassword = resolve;
    });

    const verifySpy = vi
      .spyOn(h.passwordService, 'verifyPassword')
      .mockImplementationOnce(async () => {
        signalVerifyEntered();
        await verifyGate;
        return true;
      });

    const racingLoginPromise = h.authService.login(
      { email: 'race.login@example.com', password: 'OldPassword!1' },
      meta,
    );

    await verifyEntered;
    await h.authService.resetPassword({
      email: 'race.login@example.com',
      resetToken: grant.resetToken,
      password: 'NewPassword!2',
      confirmPassword: 'NewPassword!2',
    });
    releaseVerifyPassword();

    const racingResult = await racingLoginPromise;
    verifySpy.mockRestore();

    // Credentials came from pre-reset snapshot (authVersion 0), so they are immediately unusable
    await expect(h.tokenService.verifyAccessToken(racingResult.accessToken)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_REVOKED,
    });
    await expect(h.authService.refresh(racingResult.refreshToken, meta)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_REVOKED,
    });
  });

  it('prevents refresh racing with password reset from minting usable replacement sessions', async () => {
    const h = createAuthServiceHarness();
    await h.authService.register({
      displayName: 'Race Refresh',
      email: 'race.refresh@example.com',
      password: 'OldPassword!1',
      confirmPassword: 'OldPassword!1',
    });
    const regOtp = h.emailProvider.getLatestForEmail(
      'race.refresh@example.com',
      'registration',
    )!.otp;
    const initialSession = await h.authService.verifyEmail(
      { email: 'race.refresh@example.com', otp: regOtp },
      meta,
    );
    const secondSession = await h.authService.login(
      { email: 'race.refresh@example.com', password: 'OldPassword!1' },
      meta,
    );

    // Case A: Password reset completes while refresh is mid-rotation -> post-rotation check rejects
    await h.authService.requestPasswordReset({ email: 'race.refresh@example.com' });
    const resetOtp1 = h.emailProvider.getLatestForEmail(
      'race.refresh@example.com',
      'password_reset',
    )!.otp;
    const grant1 = await h.authService.verifyPasswordResetOtp({
      email: 'race.refresh@example.com',
      otp: resetOtp1,
    });

    const origRotate = h.refreshSessionRepository.rotateSessionAtomically.bind(
      h.refreshSessionRepository,
    );
    vi.spyOn(h.refreshSessionRepository, 'rotateSessionAtomically').mockImplementationOnce(
      async (input) => {
        const rotated = await origRotate(input);
        await h.authService.resetPassword({
          email: 'race.refresh@example.com',
          resetToken: grant1.resetToken,
          password: 'NewPassword!2',
          confirmPassword: 'NewPassword!2',
        });
        return rotated;
      },
    );

    await expect(h.authService.refresh(initialSession.refreshToken, meta)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_REVOKED,
    });

    // Case B: Overlapping refresh passes all checks before reset and inserts replacement AFTER reset cleanup.
    // Because it preserves existingSession.authVersion (1, not 2), replacement credentials are still unusable.
    h.advanceSeconds(61);
    const afterReset1Login = await h.authService.login(
      { email: 'race.refresh@example.com', password: 'NewPassword!2' },
      meta,
    );
    await expect(h.authService.refresh(secondSession.refreshToken, meta)).rejects.toThrow();

    await h.authService.requestPasswordReset({ email: 'race.refresh@example.com' });
    const resetOtp2 = h.emailProvider.getLatestForEmail(
      'race.refresh@example.com',
      'password_reset',
    )!.otp;
    const grant2 = await h.authService.verifyPasswordResetOtp({
      email: 'race.refresh@example.com',
      otp: resetOtp2,
    });

    const origCreate = h.refreshSessionRepository.create.bind(h.refreshSessionRepository);
    let enteredCreate!: () => void;
    const createEntered = new Promise<void>((resolve) => {
      enteredCreate = resolve;
    });
    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });

    const createSpy = vi
      .spyOn(h.refreshSessionRepository, 'create')
      .mockImplementationOnce(async (input) => {
        enteredCreate();
        await createGate;
        return origCreate(input);
      });

    const overlappingRefresh = h.authService.refresh(afterReset1Login.refreshToken, meta);
    await createEntered;

    await h.authService.resetPassword({
      email: 'race.refresh@example.com',
      resetToken: grant2.resetToken,
      password: 'NewPassword!3',
      confirmPassword: 'NewPassword!3',
    });
    releaseCreate();

    const overlapResult = await overlappingRefresh;
    createSpy.mockRestore();

    // Even though overlapResult wrote after reset cleanup, its old authVersion makes both tokens unusable
    await expect(h.tokenService.verifyAccessToken(overlapResult.accessToken)).rejects.toMatchObject(
      {
        code: ERROR_CODES.TOKEN_REVOKED,
      },
    );
    await expect(h.authService.refresh(overlapResult.refreshToken, meta)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_REVOKED,
    });
  });
});
