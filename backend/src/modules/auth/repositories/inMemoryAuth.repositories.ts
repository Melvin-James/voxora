import { randomUUID } from 'node:crypto';
import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import { ConflictError } from '../../../common/errors/AppError.js';
import type {
  CreatePendingUserInput,
  CreateRefreshSessionInput,
  EmailOtpChallengeEntity,
  EmailOtpRepository,
  IssueOtpChallengeInput,
  OtpPurpose,
  RefreshSessionEntity,
  RefreshSessionRepository,
  UpdatePendingUserInput,
  UserEntity,
  UserRepository,
} from '../auth.types.js';

export class InMemoryUserRepository implements UserRepository {
  private readonly users = new Map<string, UserEntity>();

  public clear(): void {
    this.users.clear();
  }

  public async findByNormalizedEmail(normalizedEmail: string): Promise<UserEntity | null> {
    for (const user of this.users.values()) {
      if (user.normalizedEmail === normalizedEmail) {
        return { ...user };
      }
    }
    return null;
  }

  public async findById(userId: string): Promise<UserEntity | null> {
    const user = this.users.get(userId);
    return user ? { ...user } : null;
  }

  public async createPendingUser(input: CreatePendingUserInput): Promise<UserEntity> {
    const existing = await this.findByNormalizedEmail(input.normalizedEmail);
    if (existing) {
      throw new ConflictError(
        'An account with this email already exists',
        ERROR_CODES.EMAIL_ALREADY_REGISTERED,
      );
    }

    const now = new Date();
    const user: UserEntity = {
      id: randomUUID(),
      email: input.email,
      normalizedEmail: input.normalizedEmail,
      displayName: input.displayName,
      passwordHash: input.passwordHash,
      emailVerified: false,
      emailVerifiedAt: null,
      status: 'pending_verification',
      createdAt: now,
      updatedAt: now,
    };
    this.users.set(user.id, user);
    return { ...user };
  }

  public async updatePendingUser(input: UpdatePendingUserInput): Promise<UserEntity | null> {
    const user = this.users.get(input.userId);
    if (!user || user.emailVerified) {
      return null;
    }

    const updated: UserEntity = {
      ...user,
      email: input.email,
      displayName: input.displayName,
      passwordHash: input.passwordHash,
      updatedAt: new Date(),
    };
    this.users.set(updated.id, updated);
    return { ...updated };
  }

  public async markEmailVerified(userId: string, verifiedAt: Date): Promise<UserEntity | null> {
    const user = this.users.get(userId);
    if (!user || user.status === 'suspended') {
      return null;
    }

    const updated: UserEntity = {
      ...user,
      emailVerified: true,
      emailVerifiedAt: verifiedAt,
      status: 'active',
      updatedAt: new Date(),
    };
    this.users.set(updated.id, updated);
    return { ...updated };
  }

  public async deletePendingUserById(userId: string): Promise<boolean> {
    const user = this.users.get(userId);
    if (!user || user.emailVerified) {
      return false;
    }
    return this.users.delete(userId);
  }
}

export class InMemoryEmailOtpRepository implements EmailOtpRepository {
  private readonly challenges = new Map<string, EmailOtpChallengeEntity>();

  public clear(): void {
    this.challenges.clear();
  }

  public async findActiveByEmail(
    normalizedEmail: string,
    purpose: OtpPurpose,
  ): Promise<EmailOtpChallengeEntity | null> {
    for (const challenge of this.challenges.values()) {
      if (
        challenge.normalizedEmail === normalizedEmail &&
        challenge.purpose === purpose &&
        challenge.consumedAt === null
      ) {
        return { ...challenge };
      }
    }
    return null;
  }

  public async findLatestByEmail(
    normalizedEmail: string,
    purpose: OtpPurpose,
  ): Promise<EmailOtpChallengeEntity | null> {
    let latest: EmailOtpChallengeEntity | null = null;
    for (const challenge of this.challenges.values()) {
      if (challenge.normalizedEmail === normalizedEmail && challenge.purpose === purpose) {
        if (!latest || challenge.createdAt >= latest.createdAt) {
          latest = challenge;
        }
      }
    }
    return latest ? { ...latest } : null;
  }

  public async issueChallengeReplacingExisting(
    input: IssueOtpChallengeInput,
  ): Promise<EmailOtpChallengeEntity> {
    const existing = await this.findActiveByEmail(input.normalizedEmail, input.purpose);
    const now = new Date();

    if (existing) {
      const updated: EmailOtpChallengeEntity = {
        ...existing,
        userId: input.userId,
        otpHash: input.otpHash,
        expiresAt: input.expiresAt,
        attempts: 0,
        maxAttempts: input.maxAttempts,
        resendCount: input.resendCount,
        maxResends: input.maxResends,
        lastSentAt: input.lastSentAt,
        updatedAt: now,
      };
      this.challenges.set(updated.id, updated);
      return { ...updated };
    }

    const created: EmailOtpChallengeEntity = {
      id: randomUUID(),
      userId: input.userId,
      normalizedEmail: input.normalizedEmail,
      purpose: input.purpose,
      otpHash: input.otpHash,
      expiresAt: input.expiresAt,
      attempts: 0,
      maxAttempts: input.maxAttempts,
      resendCount: input.resendCount,
      maxResends: input.maxResends,
      lastSentAt: input.lastSentAt,
      consumedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.challenges.set(created.id, created);
    return { ...created };
  }

  public async incrementAttemptsIfBelowMax(
    challengeId: string,
  ): Promise<EmailOtpChallengeEntity | null> {
    const challenge = this.challenges.get(challengeId);
    if (
      !challenge ||
      challenge.consumedAt !== null ||
      challenge.attempts >= challenge.maxAttempts
    ) {
      return null;
    }

    const updated: EmailOtpChallengeEntity = {
      ...challenge,
      attempts: challenge.attempts + 1,
      updatedAt: new Date(),
    };
    this.challenges.set(challengeId, updated);
    return { ...updated };
  }

  public async consumeActiveChallenge(params: {
    challengeId: string;
    otpHash: string;
    now: Date;
  }): Promise<EmailOtpChallengeEntity | null> {
    const challenge = this.challenges.get(params.challengeId);
    if (
      !challenge ||
      challenge.consumedAt !== null ||
      challenge.otpHash !== params.otpHash ||
      challenge.expiresAt <= params.now ||
      challenge.attempts >= challenge.maxAttempts
    ) {
      return null;
    }

    const updated: EmailOtpChallengeEntity = {
      ...challenge,
      consumedAt: params.now,
      updatedAt: new Date(),
    };
    this.challenges.set(params.challengeId, updated);
    return { ...updated };
  }

  public async deleteById(challengeId: string): Promise<boolean> {
    return this.challenges.delete(challengeId);
  }
}

export class InMemoryRefreshSessionRepository implements RefreshSessionRepository {
  private readonly sessions = new Map<string, RefreshSessionEntity>();

  public clear(): void {
    this.sessions.clear();
  }

  public allocateSessionId(): string {
    return randomUUID();
  }

  public async create(input: CreateRefreshSessionInput): Promise<RefreshSessionEntity> {
    const now = new Date();
    const session: RefreshSessionEntity = {
      id: input.id ?? randomUUID(),
      userId: input.userId,
      familyId: input.familyId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      lastUsedAt: now,
      revokedAt: null,
      revokedReason: null,
      replacedBySessionId: null,
      userAgent: input.userAgent,
      ipAddress: input.ipAddress,
      createdAt: now,
      updatedAt: now,
    };
    this.sessions.set(session.id, session);
    return { ...session };
  }

  public async findByTokenHash(tokenHash: string): Promise<RefreshSessionEntity | null> {
    for (const session of this.sessions.values()) {
      if (session.tokenHash === tokenHash) {
        return { ...session };
      }
    }
    return null;
  }

  public async rotateSessionAtomically(params: {
    sessionId: string;
    now: Date;
    replacedBySessionId: string;
  }): Promise<RefreshSessionEntity | null> {
    const session = this.sessions.get(params.sessionId);
    if (!session || session.revokedAt !== null || session.expiresAt <= params.now) {
      return null;
    }

    const updated: RefreshSessionEntity = {
      ...session,
      revokedAt: params.now,
      revokedReason: 'rotated',
      lastUsedAt: params.now,
      replacedBySessionId: params.replacedBySessionId,
      updatedAt: params.now,
    };
    this.sessions.set(params.sessionId, updated);
    return { ...updated };
  }

  public async revokeByTokenHash(tokenHash: string, reason: string, now: Date): Promise<boolean> {
    for (const [id, session] of this.sessions.entries()) {
      if (session.tokenHash === tokenHash && session.revokedAt === null) {
        this.sessions.set(id, {
          ...session,
          revokedAt: now,
          revokedReason: reason,
          updatedAt: now,
        });
        return true;
      }
    }
    return false;
  }

  public async revokeFamily(familyId: string, reason: string, now: Date): Promise<number> {
    let count = 0;
    for (const [id, session] of this.sessions.entries()) {
      if (session.familyId === familyId && session.revokedAt === null) {
        this.sessions.set(id, {
          ...session,
          revokedAt: now,
          revokedReason: reason,
          updatedAt: now,
        });
        count += 1;
      }
    }
    return count;
  }

  public async revokeAllForUser(userId: string, reason: string, now: Date): Promise<number> {
    let count = 0;
    for (const [id, session] of this.sessions.entries()) {
      if (session.userId === userId && session.revokedAt === null) {
        this.sessions.set(id, {
          ...session,
          revokedAt: now,
          revokedReason: reason,
          updatedAt: now,
        });
        count += 1;
      }
    }
    return count;
  }
}
