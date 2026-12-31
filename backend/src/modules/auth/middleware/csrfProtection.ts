import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import { ForbiddenError } from '../../../common/errors/AppError.js';
import { AUTH_COOKIE_NAMES } from '../auth.cookies.js';
import type { TokenService } from '../services/token.service.js';

export interface CsrfProtectionOptions {
  allowedOrigins: ReadonlyArray<string>;
  requireOriginHeader: boolean;
  tokenService: TokenService;
}

function resolveRequestOrigin(req: Request): string | null {
  const originHeader = req.headers.origin;
  if (typeof originHeader === 'string' && originHeader.trim().length > 0) {
    return originHeader.trim();
  }

  const refererHeader = req.headers.referer;
  if (typeof refererHeader === 'string' && refererHeader.trim().length > 0) {
    try {
      return new URL(refererHeader).origin;
    } catch {
      return 'invalid-referer';
    }
  }

  return null;
}

export function createCsrfProtectionMiddleware(options: CsrfProtectionOptions): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const requestOrigin = resolveRequestOrigin(req);

    if (!requestOrigin) {
      if (options.requireOriginHeader) {
        next(new ForbiddenError('Trusted Origin header is required', ERROR_CODES.CSRF_FORBIDDEN));
        return;
      }
    } else if (!options.allowedOrigins.includes(requestOrigin)) {
      next(new ForbiddenError('Origin not allowed by CSRF policy', ERROR_CODES.CSRF_FORBIDDEN));
      return;
    }

    const headerToken = req.headers['x-csrf-token'];
    const cookies = (req.cookies ?? {}) as Record<string, unknown>;
    const cookieValue = cookies[AUTH_COOKIE_NAMES.CSRF_TOKEN];

    if (
      typeof headerToken !== 'string' ||
      headerToken.trim().length === 0 ||
      typeof cookieValue !== 'string' ||
      cookieValue.trim().length === 0
    ) {
      next(new ForbiddenError('Missing CSRF token', ERROR_CODES.CSRF_FORBIDDEN));
      return;
    }

    if (!options.tokenService.verifyCsrfPair(headerToken.trim(), cookieValue.trim())) {
      next(new ForbiddenError('Invalid CSRF token', ERROR_CODES.CSRF_FORBIDDEN));
      return;
    }

    next();
  };
}
