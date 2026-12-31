import { SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { UnauthorizedError } from '../../src/common/errors/AppError.js';
import { TokenService } from '../../src/modules/auth/services/token.service.js';
import { InMemoryTokenRevocationStore } from '../../src/modules/auth/services/tokenRevocation.service.js';
import { createTestEnv } from '../helpers/testEnv.js';

describe('TokenService, Revocation, and CSRF', () => {
  it('signs and verifies access JWTs and enforces claims, issuer, audience, and expiry', async () => {
    const env = createTestEnv();
    const revocationStore = new InMemoryTokenRevocationStore();
    const tokenService = new TokenService(env.auth, revocationStore);

    const token = await tokenService.signAccessToken({
      userId: 'user-123',
      email: 'alice@example.com',
      displayName: 'Alice',
    });

    const claims = await tokenService.verifyAccessToken(token);
    expect(claims.userId).toBe('user-123');
    expect(claims.email).toBe('alice@example.com');
    expect(claims.displayName).toBe('Alice');
    expect(typeof claims.jti).toBe('string');

    // Wrong signature / tampered token
    await expect(tokenService.verifyAccessToken(`${token}tampered`)).rejects.toMatchObject({
      code: ERROR_CODES.TOKEN_INVALID,
    });

    // Expired token
    const expiredToken = await new SignJWT({
      email: 'alice@example.com',
      displayName: 'Alice',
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

  it('rejects tokens revoked by jti or user-level logout-all cutoff while keeping newer tokens valid', async () => {
    const env = createTestEnv();
    const revocationStore = new InMemoryTokenRevocationStore();
    const tokenService = new TokenService(env.auth, revocationStore);

    const token1 = await tokenService.signAccessToken({
      userId: 'user-1',
      email: 'alice@example.com',
      displayName: 'Alice',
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
    });
    await expect(tokenService.verifyAccessToken(token3)).resolves.toMatchObject({
      userId: 'user-1',
    });
  });

  it('hashes refresh tokens deterministically and verifies signed CSRF pairs', () => {
    const env = createTestEnv();
    const tokenService = new TokenService(env.auth, new InMemoryTokenRevocationStore());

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
