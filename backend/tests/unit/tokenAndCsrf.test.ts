import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { ServiceUnavailableError, UnauthorizedError } from '../../src/common/errors/AppError.js';
import type { AuthVersionReader } from '../../src/modules/auth/auth.types.js';
import { TokenService } from '../../src/modules/auth/services/token.service.js';
import { InMemoryTokenRevocationStore } from '../../src/modules/auth/services/tokenRevocation.service.js';
import { createTestEnv } from '../helpers/testEnv.js';

function createStubAuthVersionReader(
  versions: Record<string, number | null> = {},
): AuthVersionReader {
  return {
    getAuthoritativeAuthVersion: async (userId: string) =>
      Object.prototype.hasOwnProperty.call(versions, userId) ? (versions[userId] ?? null) : 0,
  };
}

describe('TokenService, Revocation, and CSRF', () => {
  it('signs and verifies access JWTs and enforces claims, authVersion, issuer, audience, and expiry', async () => {
    const env = createTestEnv();
    const revocationStore = new InMemoryTokenRevocationStore();
    const authVersionReader = createStubAuthVersionReader({ 'user-123': 0 });
    const tokenService = new TokenService(env.auth, revocationStore, authVersionReader);

    const token = await tokenService.signAccessToken({
      userId: 'user-123',
      email: 'alice@example.com',
      displayName: 'Alice',
      authVersion: 0,
    });

    const claims = await tokenService.verifyAccessToken(token);
    expect(claims.userId).toBe('user-123');
    expect(claims.email).toBe('alice@example.com');
    expect(claims.displayName).toBe('Alice');
    expect(claims.authVersion).toBe(0);
    expect(typeof claims.jti).toBe('string');

    // Wrong signature / tampered token
    await expect(tokenService.verifyAccessToken(`${token}tampered`)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_INVALID,
    });

    // Expired token
    const expiredToken = await new SignJWT({
      email: 'alice@example.com',
      displayName: 'Alice',
      authVersion: 0,
      iatMs: Date.now() - 120_000,
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject('user-123')
      .setJti('expired-jti')
      .setIssuer(env.auth.jwtIssuer)
      .setAudience(env.auth.jwtAudience)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 120)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 10)
      .sign(new TextEncoder().encode(env.auth.jwtAccessSecret));

    await expect(tokenService.verifyAccessToken(expiredToken)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_EXPIRED,
    });
  });

  it('rejects missing, malformed, stale, or unverifiable authVersion claims and fails closed on reader error', async () => {
    const env = createTestEnv();
    const revocationStore = new InMemoryTokenRevocationStore();
    const versions: Record<string, number | null> = { 'user-v': 2 };
    const tokenService = new TokenService(
      env.auth,
      revocationStore,
      createStubAuthVersionReader(versions),
    );
    const jwtKey = new TextEncoder().encode(env.auth.jwtAccessSecret);

    const signCustom = (extraClaims: Record<string, unknown>) =>
      new SignJWT({
        email: 'alice@example.com',
        displayName: 'Alice',
        iatMs: Date.now(),
        ...extraClaims,
      })
        .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
        .setSubject('user-v')
        .setJti('custom-jti')
        .setIssuer(env.auth.jwtIssuer)
        .setAudience(env.auth.jwtAudience)
        .setIssuedAt()
        .setExpirationTime('10m')
        .sign(jwtKey);

    for (const invalidPayload of [
      {},
      { authVersion: '2' },
      { authVersion: -1 },
      { authVersion: 1.5 },
    ]) {
      const malformedJwt = await signCustom(invalidPayload);
      await expect(tokenService.verifyAccessToken(malformedJwt)).rejects.toMatchObject({
        code: ERROR_CODES.TOKEN_INVALID,
      });
    }

    // Outdated version rejected even without Redis revocation entry
    const staleToken = await tokenService.signAccessToken({
      userId: 'user-v',
      email: 'alice@example.com',
      displayName: 'Alice',
      authVersion: 1,
    });
    await expect(tokenService.verifyAccessToken(staleToken)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_REVOKED,
    });

    // Missing/inactive user (null authoritative version) rejected
    const missingUserToken = await tokenService.signAccessToken({
      userId: 'user-v',
      email: 'alice@example.com',
      displayName: 'Alice',
      authVersion: 2,
    });
    versions['user-v'] = null;
    await expect(tokenService.verifyAccessToken(missingUserToken)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_REVOKED,
    });

    // Fail closed when authoritative version reader fails
    const failingReaderService = new TokenService(env.auth, revocationStore, {
      getAuthoritativeAuthVersion: async () => {
        throw new Error('MongoDB unavailable');
      },
    });
    const validToken = await failingReaderService.signAccessToken({
      userId: 'user-v',
      email: 'alice@example.com',
      displayName: 'Alice',
      authVersion: 2,
    });
    await expect(failingReaderService.verifyAccessToken(validToken)).rejects.toBeInstanceOf(
      ServiceUnavailableError,
    );
  });

  it('rejects tokens revoked by jti or user-level logout-all cutoff while keeping newer tokens valid', async () => {
    const env = createTestEnv();
    const revocationStore = new InMemoryTokenRevocationStore();
    const tokenService = new TokenService(
      env.auth,
      revocationStore,
      createStubAuthVersionReader({ 'user-1': 0 }),
    );

    const token1 = await tokenService.signAccessToken({
      userId: 'user-1',
      email: 'alice@example.com',
      displayName: 'Alice',
      authVersion: 0,
    });
    const verified1 = await tokenService.verifyAccessToken(token1);

    await revocationStore.revokeJti(verified1.jti, 60);
    await expect(tokenService.verifyAccessToken(token1)).rejects.toThrow(UnauthorizedError);
    await expect(tokenService.verifyAccessToken(token1)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_REVOKED,
    });

    const token2 = await tokenService.signAccessToken({
      userId: 'user-1',
      email: 'alice@example.com',
      displayName: 'Alice',
      authVersion: 0,
    });
    await revocationStore.revokeUserTokensBefore('user-1', Date.now(), 60);
    await expect(tokenService.verifyAccessToken(token2)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_REVOKED,
    });

    // Wait 2ms so new token iatMs is strictly greater than cutoff
    await new Promise((resolve) => setTimeout(resolve, 2));
    const token3 = await tokenService.signAccessToken({
      userId: 'user-1',
      email: 'alice@example.com',
      displayName: 'Alice',
      authVersion: 0,
    });
    await expect(tokenService.verifyAccessToken(token3)).resolves.toMatchObject({
      userId: 'user-1',
      authVersion: 0,
    });
  });

  it('hashes refresh tokens deterministically and verifies signed CSRF pairs', () => {
    const env = createTestEnv();
    const tokenService = new TokenService(
      env.auth,
      new InMemoryTokenRevocationStore(),
      createStubAuthVersionReader(),
    );

    const rawRefresh = tokenService.generateRefreshToken();
    expect(rawRefresh.length).toBeGreaterThan(30);
    const hash1 = tokenService.hashRefreshToken(rawRefresh);
    const hash2 = tokenService.hashRefreshToken(rawRefresh);
    expect(hash1).toBe(hash2);
    expect(hash1).not.toBe(rawRefresh);

    const csrfPair = tokenService.generateCsrfPair();
    expect(tokenService.verifyCsrfPair(csrfPair.rawToken, csrfPair.signedCookieValue)).toBe(true);
    expect(tokenService.verifyCsrfPair('wrong-token', csrfPair.signedCookieValue)).toBe(false);
    expect(tokenService.verifyCsrfPair(csrfPair.rawToken, `${csrfPair.rawToken}.tampered`)).toBe(
      false,
    );
  });
});
