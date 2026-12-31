export type UserAccountStatus = 'pending_verification' | 'active' | 'suspended';

export type OtpPurpose = 'registration';

export interface UserEntity {
  id: string;
  email: string;
  normalizedEmail: string;
  displayName: string;
  passwordHash: string;
  emailVerified: boolean;
  emailVerifiedAt: Date | null;
  status: UserAccountStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface EmailOtpChallengeEntity {
  id: string;
  userId: string;
  normalizedEmail: string;
  purpose: OtpPurpose;
  otpHash: string;
  expiresAt: Date;
  attempts: number;
  maxAttempts: number;
  resendCount: number;
  maxResends: number;
  lastSentAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface RefreshSessionEntity {
  id: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
  lastUsedAt: Date;
  revokedAt: Date | null;
  revokedReason: string | null;
  replacedBySessionId: string | null;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AuthenticatedUser {
  userId: string;
  email: string;
  displayName: string;
  jti: string;
  iat: number;
  exp: number;
}

export interface AuthRequestMetadata {
  userAgent: string | null;
  ipAddress: string | null;
}

export interface CreatePendingUserInput {
  email: string;
  normalizedEmail: string;
  displayName: string;
  passwordHash: string;
}

export interface UpdatePendingUserInput {
  userId: string;
  email: string;
  displayName: string;
  passwordHash: string;
}

export interface UserRepository {
  findByNormalizedEmail(normalizedEmail: string): Promise<UserEntity | null>;
  findById(userId: string): Promise<UserEntity | null>;
  createPendingUser(input: CreatePendingUserInput): Promise<UserEntity>;
  updatePendingUser(input: UpdatePendingUserInput): Promise<UserEntity | null>;
  markEmailVerified(userId: string, verifiedAt: Date): Promise<UserEntity | null>;
  deletePendingUserById(userId: string): Promise<boolean>;
}

export interface IssueOtpChallengeInput {
  userId: string;
  normalizedEmail: string;
  purpose: OtpPurpose;
  otpHash: string;
  expiresAt: Date;
  maxAttempts: number;
  maxResends: number;
  resendCount: number;
  lastSentAt: Date;
}

export interface EmailOtpRepository {
  findActiveByEmail(
    normalizedEmail: string,
    purpose: OtpPurpose,
  ): Promise<EmailOtpChallengeEntity | null>;
  findLatestByEmail(
    normalizedEmail: string,
    purpose: OtpPurpose,
  ): Promise<EmailOtpChallengeEntity | null>;
  issueChallengeReplacingExisting(input: IssueOtpChallengeInput): Promise<EmailOtpChallengeEntity>;
  incrementAttemptsIfBelowMax(challengeId: string): Promise<EmailOtpChallengeEntity | null>;
  consumeActiveChallenge(params: {
    challengeId: string;
    otpHash: string;
    now: Date;
  }): Promise<EmailOtpChallengeEntity | null>;
  deleteById(challengeId: string): Promise<boolean>;
}

export interface CreateRefreshSessionInput {
  id?: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
  userAgent: string | null;
  ipAddress: string | null;
}

export interface RefreshSessionRepository {
  allocateSessionId(): string;
  create(input: CreateRefreshSessionInput): Promise<RefreshSessionEntity>;
  findByTokenHash(tokenHash: string): Promise<RefreshSessionEntity | null>;
  rotateSessionAtomically(params: {
    sessionId: string;
    now: Date;
    replacedBySessionId: string;
  }): Promise<RefreshSessionEntity | null>;
  revokeByTokenHash(tokenHash: string, reason: string, now: Date): Promise<boolean>;
  revokeFamily(familyId: string, reason: string, now: Date): Promise<number>;
  revokeAllForUser(userId: string, reason: string, now: Date): Promise<number>;
}

export interface TokenRevocationStore {
  revokeJti(jti: string, ttlSeconds: number): Promise<void>;
  revokeUserTokensBefore(
    userId: string,
    revokedBeforeMs: number,
    ttlSeconds: number,
  ): Promise<void>;
  isTokenRevoked(jti: string, userId: string, issuedAtMs: number): Promise<boolean>;
}
