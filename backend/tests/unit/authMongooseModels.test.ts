import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { toUserResponseDto } from '../../src/modules/auth/auth.dtos.js';
import { RefreshSessionModel } from '../../src/modules/auth/models/refreshSession.model.js';
import { UserModel } from '../../src/modules/auth/models/user.model.js';

describe('Auth Mongoose Schemas & Indexes', () => {
  it('configures UserModel with unique normalizedEmail and hidden passwordHash by default', () => {
    const indexes = UserModel.schema.indexes();
    const normalizedEmailIndex = indexes.find(([fields]) => fields.normalizedEmail === 1);
    expect(normalizedEmailIndex?.[1]?.unique).toBe(true);

    const passwordPath = UserModel.schema.path('passwordHash') as {
      options?: { select?: boolean };
    };
    expect(passwordPath.options?.select).toBe(false);

    const authVersionPath = UserModel.schema.path('authVersion') as {
      options?: { required?: boolean; default?: number; min?: number };
    };
    expect(authVersionPath.options?.required).toBe(true);
    expect(authVersionPath.options?.default).toBe(0);
    expect(authVersionPath.options?.min).toBe(0);

    const dto = toUserResponseDto({
      id: 'user-1',
      email: 'Alice@Example.com',
      normalizedEmail: 'alice@example.com',
      displayName: 'Alice',
      passwordHash: 'secret-hash',
      emailVerified: true,
      emailVerifiedAt: new Date(),
      status: 'active',
      authVersion: 3,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    expect('authVersion' in dto).toBe(false);
    expect('passwordHash' in dto).toBe(false);
  });

  it('does not register any MongoDB EmailOtp persistence model', () => {
    expect(mongoose.models.EmailOtp).toBeUndefined();
  });

  it('configures RefreshSessionModel with unique tokenHash, familyId, userId/revokedAt, and TTL index', () => {
    const indexes = RefreshSessionModel.schema.indexes();
    const tokenHashIndex = indexes.find(([fields]) => fields.tokenHash === 1);
    expect(tokenHashIndex?.[1]?.unique).toBe(true);

    const userRevokedIndex = indexes.find(
      ([fields]) => fields.userId === 1 && fields.revokedAt === 1,
    );
    expect(userRevokedIndex).toBeDefined();

    const ttlIndex = indexes.find(
      ([fields, opts]) => fields.expiresAt === 1 && opts?.expireAfterSeconds === 0,
    );
    expect(ttlIndex).toBeDefined();

    const sessionAuthVersionPath = RefreshSessionModel.schema.path('authVersion') as {
      options?: { required?: boolean; default?: number; min?: number };
    };
    expect(sessionAuthVersionPath.options?.required).toBe(true);
    expect(sessionAuthVersionPath.options?.default).toBe(0);
    expect(sessionAuthVersionPath.options?.min).toBe(0);
  });
});
