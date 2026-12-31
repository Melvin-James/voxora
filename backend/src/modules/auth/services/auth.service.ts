import { randomUUID } from 'node:crypto';
import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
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
  EmailOtpChallengeEntity,
  EmailOtpRepository,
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
  emailOtpRepository: EmailOtpRepository;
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

    const existingUser = await this.deps.userRepository.findByNormalizedEmail(normalizedEmail);
    if (existingUser && existingUser.emailVerified) {
      throw new ConflictError(
        'An account with this email already exists',
        ERROR_CODES.EMAIL_ALREADY_REGISTERED,
      );
    }

    let previousChallenge: EmailOtpChallengeEntity | null = null;
    if (existingUser) {
      previousChallenge = await this.deps.emailOtpRepository.findLatestByEmail(
        normalizedEmail,
        'registration',
      );
      this.assertResendEligibility(previousChallenge, now);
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
    const expiresAt = new Date(now.getTime() + this.deps.authConfig.otpTtlSeconds * 1000);
    const resendCount = previousChallenge ? previousChallenge.resendCount + 1 : 0;

    const challenge = await this.deps.emailOtpRepository.issueChallengeReplacingExisting({
      userId: user.id,
      normalizedEmail,
      purpose: 'registration',
      otpHash,
      expiresAt,
      maxAttempts: this.deps.authConfig.otpMaxAttempts,
      maxResends: this.deps.authConfig.otpMaxResends,
      resendCount,
      lastSentAt: now,
    });

    try {
      await this.deps.emailProvider.sendRegistrationOtpEmail({
        to: normalizedEmail,
        displayName: user.displayName,
        otp,
        expiresInMinutes: Math.max(1, Math.ceil(this.deps.authConfig.otpTtlSeconds / 60)),
      });
    } catch (error) {
      await this.deps.emailOtpRepository.deleteById(challenge.id).catch(() => undefined);
      if (createdNewPendingUser) {
        await this.deps.userRepository.deletePendingUserById(user.id).catch(() => undefined);
      }
      throw error;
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

    const challenge = await this.deps.emailOtpRepository.findActiveByEmail(
      normalizedEmail,
      'registration',
    );
    if (!challenge) {
      throw new BadRequestError(
        'Invalid or expired verification code',
        undefined,
        ERROR_CODES.OTP_INVALID,
      );
    }

    if (challenge.expiresAt.getTime() <= now.getTime()) {
      throw new BadRequestError(
        'Verification code has expired. Please request a new one.',
        undefined,
        ERROR_CODES.OTP_EXPIRED,
      );
    }

    if (challenge.attempts >= challenge.maxAttempts) {
      throw new TooManyRequestsError(
        'Maximum verification attempts exceeded. Please request a new verification code.',
        this.deps.authConfig.otpResendCooldownSeconds,
        ERROR_CODES.OTP_ATTEMPTS_EXCEEDED,
      );
    }

    const candidateHash = this.deps.otpService.hashOtp(
      normalizedEmail,
      'registration',
      dto.otp.trim(),
    );

    if (!this.deps.otpService.verifyOtpHash(challenge.otpHash, candidateHash)) {
      const updatedChallenge = await this.deps.emailOtpRepository.incrementAttemptsIfBelowMax(
        challenge.id,
      );

      if (!updatedChallenge || updatedChallenge.attempts >= updatedChallenge.maxAttempts) {
        throw new TooManyRequestsError(
          'Maximum verification attempts exceeded. Please request a new verification code.',
          this.deps.authConfig.otpResendCooldownSeconds,
          ERROR_CODES.OTP_ATTEMPTS_EXCEEDED,
        );
      }

      const remainingAttempts = updatedChallenge.maxAttempts - updatedChallenge.attempts;
      throw new BadRequestError(
        `Invalid verification code. ${remainingAttempts} ${remainingAttempts === 1 ? 'attempt' : 'attempts'} remaining.`,
        { remainingAttempts },
        ERROR_CODES.OTP_INVALID,
      );
    }

    const consumed = await this.deps.emailOtpRepository.consumeActiveChallenge({
      challengeId: challenge.id,
      otpHash: candidateHash,
      now,
    });

    if (!consumed) {
      throw new BadRequestError(
        'Verification code is invalid or has already been used',
        undefined,
        ERROR_CODES.OTP_INVALID,
      );
    }

    const verifiedUser = await this.deps.userRepository.markEmailVerified(user.id, now);
    if (!verifiedUser) {
      throw new ForbiddenError('Unable to activate account', ERROR_CODES.ACCOUNT_SUSPENDED);
    }

    return this.issueSessionForUser(verifiedUser, meta);
  }

  public async resendVerification(
    dto: ResendVerificationRequestDto,
  ): Promise<ResendVerificationResponseDto> {
    const normalizedEmail = normalizeEmail(dto.email);
    const now = this.nowFn();

    const user = await this.deps.userRepository.findByNormalizedEmail(normalizedEmail);

    // Avoid enumerating unknown or already verified accounts on resend.
    if (!user || user.emailVerified || user.status === 'suspended') {
      return {
        sent: true,
        resendCooldownSeconds: this.deps.authConfig.otpResendCooldownSeconds,
      };
    }

    const latestChallenge = await this.deps.emailOtpRepository.findLatestByEmail(
      normalizedEmail,
      'registration',
    );
    this.assertResendEligibility(latestChallenge, now);

    const otp = this.deps.otpService.generateNumericOtp();
    const otpHash = this.deps.otpService.hashOtp(normalizedEmail, 'registration', otp);
    const expiresAt = new Date(now.getTime() + this.deps.authConfig.otpTtlSeconds * 1000);
    const nextResendCount = latestChallenge ? latestChallenge.resendCount + 1 : 1;

    const challenge = await this.deps.emailOtpRepository.issueChallengeReplacingExisting({
      userId: user.id,
      normalizedEmail,
      purpose: 'registration',
      otpHash,
      expiresAt,
      maxAttempts: this.deps.authConfig.otpMaxAttempts,
      maxResends: this.deps.authConfig.otpMaxResends,
      resendCount: nextResendCount,
      lastSentAt: now,
    });

    try {
      await this.deps.emailProvider.sendRegistrationOtpEmail({
        to: normalizedEmail,
        displayName: user.displayName,
        otp,
        expiresInMinutes: Math.max(1, Math.ceil(this.deps.authConfig.otpTtlSeconds / 60)),
      });
    } catch (error) {
      await this.deps.emailOtpRepository.deleteById(challenge.id).catch(() => undefined);
      throw error;
    }

    return {
      sent: true,
      resendCooldownSeconds: this.deps.authConfig.otpResendCooldownSeconds,
    };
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

  private assertResendEligibility(
    latestChallenge: EmailOtpChallengeEntity | null,
    now: Date,
  ): void {
    if (!latestChallenge) {
      return;
    }

    if (latestChallenge.resendCount >= latestChallenge.maxResends) {
      throw new TooManyRequestsError(
        'Maximum verification code resends reached. Please wait before trying again.',
        this.deps.authConfig.otpTtlSeconds,
        ERROR_CODES.OTP_RESEND_LIMIT_EXCEEDED,
      );
    }

    const elapsedMs = now.getTime() - latestChallenge.lastSentAt.getTime();
    const cooldownMs = this.deps.authConfig.otpResendCooldownSeconds * 1000;
    if (elapsedMs < cooldownMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1000));
      throw new TooManyRequestsError(
        `Please wait ${retryAfterSeconds} seconds before requesting another verification code.`,
        retryAfterSeconds,
        ERROR_CODES.OTP_RESEND_COOLDOWN,
      );
    }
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
