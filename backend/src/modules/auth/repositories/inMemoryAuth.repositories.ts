import { randomUUID } from 'node:crypto';
import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import { ConflictError } from '../../../common/errors/AppError.js';
import type {
  CreatePendingUserInput,
  CreateRefreshSessionInput,
  RefreshSessionEntity,
  RefreshSessionRepository,
  UpdatePendingUserInput,
  UserEntity,
  UserRepository,
} from '../auth.types.js';

function normalizeAuthVersion(value: unknown): number {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value;
  }
  return 0;
}

function cloneUser(user: UserEntity): UserEntity {
  return {
    ...user,
    authVersion: normalizeAuthVersion(user.authVersion),
  };
}

function cloneSession(session: RefreshSessionEntity): RefreshSessionEntity {
  return {
    ...session,
    authVersion: normalizeAuthVersion(session.authVersion),
  };
}

export class InMemoryUserRepository implements UserRepository {
  private readonly users = new Map<string, UserEntity>();

  public clear(): void {
    this.users.clear();
  }

  public seedLegacyUserWithoutAuthVersion(user: Omit<UserEntity, 'authVersion'>): void {
    this.users.set(user.id, user as UserEntity);
  }

  public async findByNormalizedEmail(normalizedEmail: string): Promise<UserEntity | null> {
    for (const user of this.users.values()) {
      if (user.normalizedEmail === normalizedEmail) {
        return cloneUser(user);
      }
    }
    return null;
  }

  public async findById(userId: string): Promise<UserEntity | null> {
    const user = this.users.get(userId);
    return user ? cloneUser(user) : null;
  }

  public async getAuthoritativeAuthVersion(userId: string): Promise<number | null> {
    const user = this.users.get(userId);
    if (!user || !user.emailVerified || user.status !== 'active') {
      return null;
    }
    return normalizeAuthVersion(user.authVersion);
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
      authVersion: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.users.set(user.id, user);
    return cloneUser(user);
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
      authVersion: normalizeAuthVersion(user.authVersion),
      updatedAt: new Date(),
    };
    this.users.set(updated.id, updated);
    return cloneUser(updated);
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
      authVersion: normalizeAuthVersion(user.authVersion),
      updatedAt: new Date(),
    };
    this.users.set(updated.id, updated);
    return cloneUser(updated);
  }

  public async updatePasswordHash(
    userId: string,
    passwordHash: string,
  ): Promise<UserEntity | null> {
    const user = this.users.get(userId);
    if (!user || !user.emailVerified || user.status !== 'active') {
      return null;
    }

    const updated: UserEntity = {
      ...user,
      passwordHash,
      authVersion: normalizeAuthVersion(user.authVersion) + 1,
      updatedAt: new Date(),
    };
    this.users.set(updated.id, updated);
    return cloneUser(updated);
  }

  public async deletePendingUserById(userId: string): Promise<boolean> {
    const user = this.users.get(userId);
    if (!user || user.emailVerified) {
      return false;
    }
    return this.users.delete(userId);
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
      authVersion: normalizeAuthVersion(input.authVersion),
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
    return cloneSession(session);
  }

  public async findByTokenHash(tokenHash: string): Promise<RefreshSessionEntity | null> {
    for (const session of this.sessions.values()) {
      if (session.tokenHash === tokenHash) {
        return cloneSession(session);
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
