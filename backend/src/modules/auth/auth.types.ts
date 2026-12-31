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

export interface OtpChallengeSnapshot {
  otpHash: string;
  purpose: OtpPurpose;
  attempts: number;
  maxAttempts: number;
  expiresAtMs: number;
  createdAtMs: number;
  challengeId: string;
}

export interface OtpResendMetaSnapshot {
  purpose: OtpPurpose;
  lastSentAtMs: number;
  resendCount: number;
  maxResends: number;
  expiresAtMs: number;
  metaNonce: string;
}

export interface IssueInitialOtpInput {
  userId: string;
  purpose: OtpPurpose;
  otpHash: string;
  ttlSeconds: number;
  maxAttempts: number;
  maxResends: number;
  nowMs?: number;
}

export interface IssuedOtpResult {
  challengeId: string;
}

export interface AssertResendEligibleInput {
  userId: string;
  purpose: OtpPurpose;
  cooldownSeconds: number;
  maxResends: number;
  nowMs?: number;
}

export interface ReplaceOtpForResendInput {
  userId: string;
  purpose: OtpPurpose;
  otpHash: string;
  ttlSeconds: number;
  maxAttempts: number;
  cooldownSeconds: number;
  maxResends: number;
  nowMs?: number;
}

export interface ReplacedOtpResult {
  challengeId: string;
  metaNonce: string;
  previousChallenge: OtpChallengeSnapshot | null;
  previousMeta: OtpResendMetaSnapshot | null;
}

export interface RestoreReplacedOtpInput {
  userId: string;
  purpose: OtpPurpose;
  expectedChallengeId: string;
  expectedMetaNonce: string;
  previousChallenge: OtpChallengeSnapshot | null;
  previousMeta: OtpResendMetaSnapshot | null;
  nowMs?: number;
}

export interface VerifyOtpChallengeInput {
  userId: string;
  purpose: OtpPurpose;
  candidateOtpHash: string;
  nowMs?: number;
}

export type VerifyOtpChallengeResult =
  | { status: 'verified'; attempts: number; maxAttempts: number }
  | { status: 'not_found' }
  | { status: 'expired'; attempts: number; maxAttempts: number }
  | { status: 'invalid'; attempts: number; maxAttempts: number; remainingAttempts: number }
  | { status: 'attempts_exceeded'; attempts: number; maxAttempts: number };

export interface OtpStore {
  issueInitialChallenge(input: IssueInitialOtpInput): Promise<IssuedOtpResult>;
  assertResendEligible(input: AssertResendEligibleInput): Promise<void>;
  replaceChallengeForResend(input: ReplaceOtpForResendInput): Promise<ReplacedOtpResult>;
  restoreReplacedChallenge(input: RestoreReplacedOtpInput): Promise<void>;
  verifyAndConsume(input: VerifyOtpChallengeInput): Promise<VerifyOtpChallengeResult>;
  invalidateChallenge(
    userId: string,
    purpose: OtpPurpose,
    expectedChallengeId?: string,
  ): Promise<boolean>;
  clearResendState(userId: string, purpose?: OtpPurpose): Promise<void>;
  invalidateForUser(userId: string, purpose?: OtpPurpose): Promise<void>;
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
