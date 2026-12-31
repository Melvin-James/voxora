import { describe, expect, it } from 'vitest';
import { EmailOtpModel } from '../../src/modules/auth/models/emailOtp.model.js';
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
  });

  it('configures EmailOtpModel with TTL index and partial unique unconsumed index', () => {
    const indexes = EmailOtpModel.schema.indexes();
    const partialActiveIndex = indexes.find(
      ([fields, opts]) =>
        fields.normalizedEmail === 1 &&
        fields.purpose === 1 &&
        Boolean(opts?.unique) &&
        Boolean(opts?.partialFilterExpression),
    );
    expect(partialActiveIndex).toBeDefined();

    const ttlIndex = indexes.find(
      ([fields, opts]) => fields.expiresAt === 1 && opts?.expireAfterSeconds === 0,
    );
    expect(ttlIndex).toBeDefined();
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
  });
});
