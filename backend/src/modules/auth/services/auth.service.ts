import { randomUUID } from 'node:crypto';
import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  ServiceUnavailableError,
  TooManyRequestsError,
  UnauthorizedError,
} from '../../../common/errors/AppError.js';
import { maskEmail, normalizeEmail } from '../../../common/utils/email.js';
import type { AuthEnvConfig } from '../../../config/env.js';
import type { EmailProvider } from '../../../infrastructure/email/email.types.js';
import type { AppLogger } from '../../../infrastructure/logger/logger.js';
import {
  toUserResponseDto,
  type CsrfTokenResponseDto,
  type LogoutAllResponseDto,
  type LogoutResponseDto,
  type MeResponseDto,
  type RegisterResponseDto,
  type ResendVerificationResponseDto,
  type UserResponseDto,
} from '../auth.dtos.js';
import type {
  AuthRequestMetadata,
  AuthenticatedUser,
  OtpStore,
  RefreshSessionRepository,
  TokenRevocationStore,
  UserEntity,
  UserRepository,
} from '../auth.types.js';
import type {
  LoginRequestDto,
  RegisterRequestDto,
  ResendVerificationRequestDto,
  VerifyEmailRequestDto,
} from '../auth.validators.js';
import { OtpService } from './otp.service.js';
import { PasswordService } from './password.service.js';
import { TokenService } from './token.service.js';

export interface AuthSessionResult {
  user: UserResponseDto;
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  csrfCookieValue: string;
}

export interface CsrfIssueResult extends CsrfTokenResponseDto {
  csrfCookieValue: string;
}

export interface AuthServiceDependencies {
  authConfig: AuthEnvConfig;
  logger: AppLogger;
  userRepository: UserRepository;
  otpStore: OtpStore;
  refreshSessionRepository: RefreshSessionRepository;
  tokenRevocationStore: TokenRevocationStore;
  passwordService: PasswordService;
  otpService: OtpService;
  tokenService: TokenService;
  emailProvider: EmailProvider;
  nowFn?: () => Date;
}

export class AuthService {
  private readonly nowFn: () => Date;

  constructor(private readonly deps: AuthServiceDependencies) {
    this.nowFn = deps.nowFn ?? (() => new Date());
  }

  public issueCsrfToken(): CsrfIssueResult {
    const pair = this.deps.tokenService.generateCsrfPair();
    return {
      csrfToken: pair.rawToken,
      csrfCookieValue: pair.signedCookieValue,
    };
  }

  public async register(dto: RegisterRequestDto): Promise<RegisterResponseDto> {
    const normalizedEmail = normalizeEmail(dto.email);
    const now = this.nowFn();
    const nowMs = now.getTime();

    const existingUser = await this.deps.userRepository.findByNormalizedEmail(normalizedEmail);
    if (existingUser && existingUser.emailVerified) {
      throw new ConflictError(
        'An account with this email already exists',
        ERROR_CODES.EMAIL_ALREADY_REGISTERED,
      );
    }

    if (existingUser) {
      await this.deps.otpStore.assertResendEligible({
        userId: existingUser.id,
        purpose: 'registration',
        cooldownSeconds: this.deps.authConfig.otpResendCooldownSeconds,
        maxResends: this.deps.authConfig.otpMaxResends,
        nowMs,
      });
    }

    const passwordHash = await this.deps.passwordService.hashPassword(dto.password);

    let user: UserEntity;
    let createdNewPendingUser = false;

    if (existingUser) {
      const updated = await this.deps.userRepository.updatePendingUser({
        userId: existingUser.id,
        email: normalizedEmail,
        displayName: dto.displayName.trim(),
        passwordHash,
      });
      if (!updated) {
        throw new ConflictError(
          'An account with this email already exists',
          ERROR_CODES.EMAIL_ALREADY_REGISTERED,
        );
      }
      user = updated;
    } else {
      user = await this.deps.userRepository.createPendingUser({
        email: normalizedEmail,
        normalizedEmail,
        displayName: dto.displayName.trim(),
        passwordHash,
      });
      createdNewPendingUser = true;
    }

    const otp = this.deps.otpService.generateNumericOtp();
    const otpHash = this.deps.otpService.hashOtp(normalizedEmail, 'registration', otp);
    const expiresInMinutes = Math.max(1, Math.ceil(this.deps.authConfig.otpTtlSeconds / 60));

    if (createdNewPendingUser) {
      try {
        await this.deps.otpStore.issueInitialChallenge({
          userId: user.id,
          purpose: 'registration',
          otpHash,
          ttlSeconds: this.deps.authConfig.otpTtlSeconds,
          maxAttempts: this.deps.authConfig.otpMaxAttempts,
          maxResends: this.deps.authConfig.otpMaxResends,
          nowMs,
        });
      } catch (error) {
        await this.deps.userRepository.deletePendingUserById(user.id).catch(() => undefined);
        throw error;
      }

      try {
        await this.deps.emailProvider.sendRegistrationOtpEmail({
          to: normalizedEmail,
          displayName: user.displayName,
          otp,
          expiresInMinutes,
        });
      } catch (error) {
        await this.deps.otpStore.invalidateForUser(user.id, 'registration').catch(() => undefined);
        await this.deps.userRepository.deletePendingUserById(user.id).catch(() => undefined);
        throw error;
      }
    } else {
      const replaced = await this.deps.otpStore.replaceChallengeForResend({
        userId: user.id,
        purpose: 'registration',
        otpHash,
        ttlSeconds: this.deps.authConfig.otpTtlSeconds,
        maxAttempts: this.deps.authConfig.otpMaxAttempts,
        cooldownSeconds: this.deps.authConfig.otpResendCooldownSeconds,
        maxResends: this.deps.authConfig.otpMaxResends,
        nowMs,
      });

      try {
        await this.deps.emailProvider.sendRegistrationOtpEmail({
          to: normalizedEmail,
          displayName: user.displayName,
          otp,
          expiresInMinutes,
        });
      } catch (error) {
        await this.deps.otpStore
          .restoreReplacedChallenge({
            userId: user.id,
            purpose: 'registration',
            expectedChallengeId: replaced.challengeId,
            expectedMetaNonce: replaced.metaNonce,
            previousChallenge: replaced.previousChallenge,
            previousMeta: replaced.previousMeta,
            nowMs,
          })
          .catch(() => undefined);
        throw error;
      }
    }

    return {
      email: normalizedEmail,
      maskedEmail: maskEmail(normalizedEmail),
      expiresInSeconds: this.deps.authConfig.otpTtlSeconds,
      resendCooldownSeconds: this.deps.authConfig.otpResendCooldownSeconds,
    };
  }

  public async verifyEmail(
    dto: VerifyEmailRequestDto,
    meta: AuthRequestMetadata,
  ): Promise<AuthSessionResult> {
    const normalizedEmail = normalizeEmail(dto.email);
    const now = this.nowFn();
    const nowMs = now.getTime();

    const user = await this.deps.userRepository.findByNormalizedEmail(normalizedEmail);
    if (!user) {
      throw new BadRequestError(
        'Invalid or expired verification code',
        undefined,
        ERROR_CODES.OTP_INVALID,
      );
    }

    if (user.status === 'suspended') {
      throw new ForbiddenError('Account is suspended', ERROR_CODES.ACCOUNT_SUSPENDED);
    }

    if (user.emailVerified) {
      throw new ConflictError('This email address is already verified', ERROR_CODES.CONFLICT);
    }

    const candidateOtpHash = this.deps.otpService.hashOtp(
      normalizedEmail,
      'registration',
      dto.otp.trim(),
    );

    const verification = await this.deps.otpStore.verifyAndConsume({
      userId: user.id,
      purpose: 'registration',
      candidateOtpHash,
      nowMs,
    });

    switch (verification.status) {
      case 'not_found':
        throw new BadRequestError(
          'Invalid or expired verification code',
          undefined,
          ERROR_CODES.OTP_INVALID,
        );
      case 'expired':
        throw new BadRequestError(
          'Verification code has expired. Please request a new one.',
          undefined,
          ERROR_CODES.OTP_EXPIRED,
        );
      case 'attempts_exceeded':
        throw new TooManyRequestsError(
          'Maximum verification attempts exceeded. Please request a new verification code.',
          this.deps.authConfig.otpResendCooldownSeconds,
          ERROR_CODES.OTP_ATTEMPTS_EXCEEDED,
        );
      case 'invalid': {
        const { remainingAttempts } = verification;
        throw new BadRequestError(
          `Invalid verification code. ${remainingAttempts} ${remainingAttempts === 1 ? 'attempt' : 'attempts'} remaining.`,
          { remainingAttempts },
          ERROR_CODES.OTP_INVALID,
        );
      }
      case 'verified':
        break;
    }

    let verifiedUser: UserEntity | null;
    try {
      verifiedUser = await this.deps.userRepository.markEmailVerified(user.id, now);
    } catch (error) {
      // Clear resend cooldown so the user can immediately request a fresh OTP once MongoDB recovers,
      // while keeping the consumed OTP permanently invalidated (cannot be reused).
      await this.deps.otpStore.clearResendState(user.id, 'registration').catch(() => undefined);
      this.deps.logger.error(
        { userId: user.id, err: error, recoveryAction: 'resend_verification' },
        'MongoDB user activation failed after Redis OTP consumption',
      );
      throw new ServiceUnavailableError(
        'Verification code was accepted, but account activation is temporarily unavailable. Please request a new verification code and try again.',
        { recoveryAction: 'resend_verification' },
        ERROR_CODES.SERVICE_UNAVAILABLE,
      );
    }

    if (!verifiedUser) {
      await this.deps.otpStore.invalidateForUser(user.id, 'registration').catch(() => undefined);
      throw new ForbiddenError('Unable to activate account', ERROR_CODES.ACCOUNT_SUSPENDED);
    }

    await this.deps.otpStore.invalidateForUser(user.id, 'registration').catch(() => undefined);

    try {
      return await this.issueSessionForUser(verifiedUser, meta);
    } catch (error) {
      this.deps.logger.error(
        { userId: verifiedUser.id, err: error, recoveryAction: 'login' },
        'MongoDB session creation failed after user email verification',
      );
      throw new ServiceUnavailableError(
        'Your email has been verified, but we could not start your session right now. Please sign in to continue.',
        { recoveryAction: 'login', emailVerified: true },
        ERROR_CODES.SERVICE_UNAVAILABLE,
      );
    }
  }

  public async resendVerification(
    dto: ResendVerificationRequestDto,
  ): Promise<ResendVerificationResponseDto> {
    const normalizedEmail = normalizeEmail(dto.email);
    const now = this.nowFn();
    const nowMs = now.getTime();

    const user = await this.deps.userRepository.findByNormalizedEmail(normalizedEmail);

    // Avoid enumerating unknown or already verified accounts on resend.
    if (!user || user.emailVerified || user.status === 'suspended') {
      return {
        sent: true,
        resendCooldownSeconds: this.deps.authConfig.otpResendCooldownSeconds,
      };
    }

    const otp = this.deps.otpService.generateNumericOtp();
    const otpHash = this.deps.otpService.hashOtp(normalizedEmail, 'registration', otp);

    const replaced = await this.deps.otpStore.replaceChallengeForResend({
      userId: user.id,
      purpose: 'registration',
      otpHash,
      ttlSeconds: this.deps.authConfig.otpTtlSeconds,
      maxAttempts: this.deps.authConfig.otpMaxAttempts,
      cooldownSeconds: this.deps.authConfig.otpResendCooldownSeconds,
      maxResends: this.deps.authConfig.otpMaxResends,
      nowMs,
    });

    try {
      await this.deps.emailProvider.sendRegistrationOtpEmail({
        to: normalizedEmail,
        displayName: user.displayName,
        otp,
        expiresInMinutes: Math.max(1, Math.ceil(this.deps.authConfig.otpTtlSeconds / 60)),
      });
    } catch (error) {
      await this.deps.otpStore
        .restoreReplacedChallenge({
          userId: user.id,
          purpose: 'registration',
          expectedChallengeId: replaced.challengeId,
          expectedMetaNonce: replaced.metaNonce,
          previousChallenge: replaced.previousChallenge,
          previousMeta: replaced.previousMeta,
          nowMs,
        })
        .catch(() => undefined);
      throw error;
    }

    return {
      sent: true,
      resendCooldownSeconds: this.deps.authConfig.otpResendCooldownSeconds,
    };
  }

  public async deletePendingUser(userId: string): Promise<boolean> {
    await this.deps.otpStore.invalidateForUser(userId, 'registration');
    return this.deps.userRepository.deletePendingUserById(userId);
  }

  public async login(dto: LoginRequestDto, meta: AuthRequestMetadata): Promise<AuthSessionResult> {
    const normalizedEmail = normalizeEmail(dto.email);
    const user = await this.deps.userRepository.findByNormalizedEmail(normalizedEmail);

    if (!user) {
      await this.deps.passwordService.verifyDummyPassword(dto.password);
      throw new UnauthorizedError('Invalid email or password', ERROR_CODES.INVALID_CREDENTIALS);
    }

    const passwordMatches = await this.deps.passwordService.verifyPassword(
      user.passwordHash,
      dto.password,
    );
    if (!passwordMatches) {
      throw new UnauthorizedError('Invalid email or password', ERROR_CODES.INVALID_CREDENTIALS);
    }

    if (user.status === 'suspended') {
      throw new ForbiddenError('Account is suspended', ERROR_CODES.ACCOUNT_SUSPENDED);
    }

    if (!user.emailVerified) {
      throw new ForbiddenError(
        'Please verify your email address before signing in',
        ERROR_CODES.EMAIL_NOT_VERIFIED,
        {
          email: user.normalizedEmail,
          maskedEmail: maskEmail(user.normalizedEmail),
        },
      );
    }

    return this.issueSessionForUser(user, meta);
  }

  public async refresh(
    rawRefreshToken: string | undefined,
    meta: AuthRequestMetadata,
  ): Promise<AuthSessionResult> {
    if (!rawRefreshToken || rawRefreshToken.trim().length === 0) {
      throw new UnauthorizedError('Refresh session is missing', ERROR_CODES.TOKEN_INVALID);
    }

    const now = this.nowFn();
    const tokenHash = this.deps.tokenService.hashRefreshToken(rawRefreshToken);
    const existingSession = await this.deps.refreshSessionRepository.findByTokenHash(tokenHash);

    if (!existingSession) {
      throw new UnauthorizedError('Invalid refresh session', ERROR_CODES.TOKEN_INVALID);
    }

    if (existingSession.revokedAt !== null) {
      await this.deps.refreshSessionRepository.revokeFamily(
        existingSession.familyId,
        'reuse_detected',
        now,
      );
      this.deps.logger.warn(
        {
          userId: existingSession.userId,
          familyId: existingSession.familyId,
        },
        'Refresh token reuse detected; revoked session family',
      );
      throw new UnauthorizedError(
        'Session invalidated due to token reuse. Please sign in again.',
        ERROR_CODES.REFRESH_TOKEN_REUSED,
      );
    }

    if (existingSession.expiresAt.getTime() <= now.getTime()) {
      await this.deps.refreshSessionRepository.revokeByTokenHash(tokenHash, 'expired', now);
      throw new UnauthorizedError(
        'Refresh session has expired. Please sign in again.',
        ERROR_CODES.TOKEN_EXPIRED,
      );
    }

    const nextSessionId = this.deps.refreshSessionRepository.allocateSessionId();
    const rotated = await this.deps.refreshSessionRepository.rotateSessionAtomically({
      sessionId: existingSession.id,
      now,
      replacedBySessionId: nextSessionId,
    });

    if (!rotated) {
      await this.deps.refreshSessionRepository.revokeFamily(
        existingSession.familyId,
        'concurrent_reuse_detected',
        now,
      );
      throw new UnauthorizedError(
        'Session invalidated due to concurrent refresh reuse. Please sign in again.',
        ERROR_CODES.REFRESH_TOKEN_REUSED,
      );
    }

    const user = await this.deps.userRepository.findById(existingSession.userId);
    if (!user || !user.emailVerified || user.status !== 'active') {
      await this.deps.refreshSessionRepository.revokeFamily(
        existingSession.familyId,
        'account_inactive',
        now,
      );
      throw new UnauthorizedError('User account is not active', ERROR_CODES.UNAUTHORIZED);
    }

    const nextRefreshToken = this.deps.tokenService.generateRefreshToken();
    const nextTokenHash = this.deps.tokenService.hashRefreshToken(nextRefreshToken);
    const expiresAt = new Date(now.getTime() + this.deps.authConfig.refreshTokenTtlSeconds * 1000);

    await this.deps.refreshSessionRepository.create({
      id: nextSessionId,
      userId: user.id,
      familyId: existingSession.familyId,
      tokenHash: nextTokenHash,
      expiresAt,
      userAgent: meta.userAgent,
      ipAddress: meta.ipAddress,
    });

    const accessToken = await this.deps.tokenService.signAccessToken({
      userId: user.id,
      email: user.normalizedEmail,
      displayName: user.displayName,
    });
    const csrfPair = this.deps.tokenService.generateCsrfPair();

    return {
      user: toUserResponseDto(user),
      accessToken,
      refreshToken: nextRefreshToken,
      csrfToken: csrfPair.rawToken,
      csrfCookieValue: csrfPair.signedCookieValue,
    };
  }

  public async logout(
    rawRefreshToken: string | undefined,
    authenticatedUser: AuthenticatedUser | null,
  ): Promise<LogoutResponseDto> {
    const now = this.nowFn();

    if (rawRefreshToken && rawRefreshToken.trim().length > 0) {
      const tokenHash = this.deps.tokenService.hashRefreshToken(rawRefreshToken);
      await this.deps.refreshSessionRepository.revokeByTokenHash(tokenHash, 'logout', now);
    }

    if (authenticatedUser) {
      const remainingSeconds = Math.max(
        1,
        authenticatedUser.exp - Math.floor(now.getTime() / 1000),
      );
      await this.deps.tokenRevocationStore.revokeJti(authenticatedUser.jti, remainingSeconds);
    }

    return { loggedOut: true };
  }

  public async logoutAll(authenticatedUser: AuthenticatedUser): Promise<LogoutAllResponseDto> {
    const now = this.nowFn();
    const revokedCount = await this.deps.refreshSessionRepository.revokeAllForUser(
      authenticatedUser.userId,
      'logout_all',
      now,
    );

    await this.deps.tokenRevocationStore.revokeUserTokensBefore(
      authenticatedUser.userId,
      now.getTime(),
      this.deps.authConfig.jwtAccessTtlSeconds,
    );

    const remainingSeconds = Math.max(1, authenticatedUser.exp - Math.floor(now.getTime() / 1000));
    await this.deps.tokenRevocationStore.revokeJti(authenticatedUser.jti, remainingSeconds);

    return { revokedCount };
  }

  public async getMe(userId: string): Promise<MeResponseDto> {
    const user = await this.deps.userRepository.findById(userId);
    if (!user || !user.emailVerified || user.status !== 'active') {
      throw new UnauthorizedError('Authenticated user is not available', ERROR_CODES.UNAUTHORIZED);
    }

    return {
      user: toUserResponseDto(user),
    };
  }

  private async issueSessionForUser(
    user: UserEntity,
    meta: AuthRequestMetadata,
  ): Promise<AuthSessionResult> {
    const now = this.nowFn();
    const refreshToken = this.deps.tokenService.generateRefreshToken();
    const tokenHash = this.deps.tokenService.hashRefreshToken(refreshToken);
    const familyId = randomUUID();
    const expiresAt = new Date(now.getTime() + this.deps.authConfig.refreshTokenTtlSeconds * 1000);

    await this.deps.refreshSessionRepository.create({
      userId: user.id,
      familyId,
      tokenHash,
      expiresAt,
      userAgent: meta.userAgent,
      ipAddress: meta.ipAddress,
    });

    const accessToken = await this.deps.tokenService.signAccessToken({
      userId: user.id,
      email: user.normalizedEmail,
      displayName: user.displayName,
    });
    const csrfPair = this.deps.tokenService.generateCsrfPair();

    return {
      user: toUserResponseDto(user),
      accessToken,
      refreshToken,
      csrfToken: csrfPair.rawToken,
      csrfCookieValue: csrfPair.signedCookieValue,
    };
  }
}
