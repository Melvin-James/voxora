import type { CookieOptions, Response } from 'express';
import { API_ROUTES } from '../../common/constants/apiRoutes.js';
import type { AuthEnvConfig } from '../../config/env.js';

export const AUTH_COOKIE_NAMES = {
  REFRESH_TOKEN: 'voxora_refresh',
  CSRF_TOKEN: 'voxora_csrf',
} as const;

export function buildAuthCookieOptions(
  authConfig: AuthEnvConfig,
  maxAgeMs?: number,
): CookieOptions {
  return {
    httpOnly: true,
    secure: authConfig.cookieSecure,
    sameSite: authConfig.cookieSameSite,
    path: API_ROUTES.AUTH_BASE,
    ...(authConfig.cookieDomain ? { domain: authConfig.cookieDomain } : {}),
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

export function setAuthCookies(
  res: Response,
  authConfig: AuthEnvConfig,
  tokens: { refreshToken?: string; csrfCookieValue?: string },
): void {
  const maxAgeMs = authConfig.refreshTokenTtlSeconds * 1000;
  const options = buildAuthCookieOptions(authConfig, maxAgeMs);

  if (tokens.refreshToken) {
    res.cookie(AUTH_COOKIE_NAMES.REFRESH_TOKEN, tokens.refreshToken, options);
  }

  if (tokens.csrfCookieValue) {
    res.cookie(AUTH_COOKIE_NAMES.CSRF_TOKEN, tokens.csrfCookieValue, options);
  }
}

export function clearAuthCookies(res: Response, authConfig: AuthEnvConfig): void {
  const clearOptions = buildAuthCookieOptions(authConfig);
  res.clearCookie(AUTH_COOKIE_NAMES.REFRESH_TOKEN, clearOptions);
  res.clearCookie(AUTH_COOKIE_NAMES.CSRF_TOKEN, clearOptions);
}
