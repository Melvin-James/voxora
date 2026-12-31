import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { SignJWT, errors as joseErrors, jwtVerify } from 'jose';
import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import { ServiceUnavailableError, UnauthorizedError } from '../../../common/errors/AppError.js';
import type { AuthEnvConfig } from '../../../config/env.js';
import type { AuthenticatedUser, AuthVersionReader, TokenRevocationStore } from '../auth.types.js';

export interface AccessTokenSignInput {
  userId: string;
  email: string;
  displayName: string;
  authVersion: number;
}

export class TokenService {
  private readonly jwtKey: Uint8Array;
  private readonly nowFn: () => number;

  constructor(
    private readonly authConfig: AuthEnvConfig,
    private readonly revocationStore: TokenRevocationStore,
    private readonly authVersionReader: AuthVersionReader,
    nowFn?: () => number,
  ) {
    this.jwtKey = new TextEncoder().encode(authConfig.jwtAccessSecret);
    this.nowFn = nowFn ?? (() => Date.now());
  }

  public async signAccessToken(input: AccessTokenSignInput): Promise<string> {
    if (!Number.isInteger(input.authVersion) || input.authVersion < 0) {
      throw new UnauthorizedError('Invalid authentication version', ERROR_CODES.TOKEN_INVALID);
    }

    const jti = randomUUID();
    const iatMs = this.nowFn();
    return new SignJWT({
      email: input.email,
      displayName: input.displayName,
      authVersion: input.authVersion,
      iatMs,
    })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(input.userId)
      .setJti(jti)
      .setIssuer(this.authConfig.jwtIssuer)
      .setAudience(this.authConfig.jwtAudience)
      .setIssuedAt(Math.floor(iatMs / 1000))
      .setExpirationTime(`${this.authConfig.jwtAccessTtlSeconds}s`)
      .sign(this.jwtKey);
  }

  public async verifyAccessToken(token: string): Promise<AuthenticatedUser> {
    let payload: Awaited<ReturnType<typeof jwtVerify>>['payload'];

    try {
      const verified = await jwtVerify(token, this.jwtKey, {
        algorithms: ['HS256'],
        issuer: this.authConfig.jwtIssuer,
        audience: this.authConfig.jwtAudience,
      });
      payload = verified.payload;
    } catch (error) {
      if (error instanceof joseErrors.JWTExpired) {
        throw new UnauthorizedError('Access token has expired', ERROR_CODES.TOKEN_EXPIRED);
      }
      throw new UnauthorizedError('Invalid access token', ERROR_CODES.TOKEN_INVALID);
    }

    const userId = payload.sub;
    const jti = payload.jti;
    const iat = payload.iat;
    const exp = payload.exp;
    const email = payload.email;
    const displayName = payload.displayName;
    const authVersion = payload.authVersion;
    const iatMs = typeof payload.iatMs === 'number' ? payload.iatMs : (iat ?? 0) * 1000;

    if (
      typeof userId !== 'string' ||
      !userId ||
      typeof jti !== 'string' ||
      !jti ||
      typeof iat !== 'number' ||
      typeof exp !== 'number' ||
      typeof email !== 'string' ||
      typeof displayName !== 'string' ||
      typeof authVersion !== 'number' ||
      !Number.isInteger(authVersion) ||
      authVersion < 0
    ) {
      throw new UnauthorizedError('Malformed access token claims', ERROR_CODES.TOKEN_INVALID);
    }

    const revoked = await this.revocationStore.isTokenRevoked(jti, userId, iatMs);
    if (revoked) {
      throw new UnauthorizedError('Access token has been revoked', ERROR_CODES.TOKEN_REVOKED);
    }

    let authoritativeAuthVersion: number | null;
    try {
      authoritativeAuthVersion = await this.authVersionReader.getAuthoritativeAuthVersion(userId);
    } catch {
      throw new ServiceUnavailableError(
        'Unable to verify authentication state right now',
        undefined,
        ERROR_CODES.SERVICE_UNAVAILABLE,
      );
    }

    if (authoritativeAuthVersion === null || authVersion !== authoritativeAuthVersion) {
      throw new UnauthorizedError('Access token has been revoked', ERROR_CODES.TOKEN_REVOKED);
    }

    return {
      userId,
      email,
      displayName,
      authVersion,
      jti,
      iat,
      exp,
    };
  }

  public generateRefreshToken(): string {
    return randomBytes(32).toString('base64url');
  }

  public hashRefreshToken(rawToken: string): string {
    return createHmac('sha256', this.authConfig.refreshTokenHmacSecret)
      .update(rawToken)
      .digest('hex');
  }

  public generateCsrfPair(): { rawToken: string; signedCookieValue: string } {
    const rawToken = randomBytes(32).toString('base64url');
    const signature = this.signCsrfValue(rawToken);
    return {
      rawToken,
      signedCookieValue: `${rawToken}.${signature}`,
    };
  }

  public verifyCsrfPair(headerToken: string, cookieValue: string): boolean {
    const dotIndex = cookieValue.indexOf('.');
    if (dotIndex <= 0) {
      return false;
    }

    const cookieToken = cookieValue.slice(0, dotIndex);
    const cookieSig = cookieValue.slice(dotIndex + 1);
    if (!cookieToken || !cookieSig) {
      return false;
    }

    const expectedSig = this.signCsrfValue(cookieToken);
    if (!this.timingSafeEqualStrings(cookieSig, expectedSig)) {
      return false;
    }

    return this.timingSafeEqualStrings(headerToken, cookieToken);
  }

  private signCsrfValue(rawToken: string): string {
    return createHmac('sha256', this.authConfig.csrfHmacSecret)
      .update(rawToken)
      .digest('base64url');
  }

  private timingSafeEqualStrings(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length === 0 || bufA.length !== bufB.length) {
      return false;
    }
    return timingSafeEqual(bufA, bufB);
  }
}
