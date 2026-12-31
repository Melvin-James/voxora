import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ERROR_CODES } from '../../../common/constants/errorCodes.js';
import { AppError, UnauthorizedError } from '../../../common/errors/AppError.js';
import type { AuthenticatedUser } from '../auth.types.js';
import type { TokenService } from '../services/token.service.js';

function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (!authorizationHeader) {
    return null;
  }

  const [scheme, token, ...extra] = authorizationHeader.trim().split(/\s+/);
  if (!scheme || !token || extra.length > 0 || scheme.toLowerCase() !== 'bearer') {
    return null;
  }
  return token;
}

export function createAuthenticateHttpMiddleware(
  tokenService: TokenService,
  options?: { optional?: boolean },
): RequestHandler {
  const isOptional = options?.optional ?? false;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const token = extractBearerToken(req.headers.authorization);

      if (!token) {
        if (isOptional) {
          res.locals.auth = null;
          next();
          return;
        }
        next(new UnauthorizedError('Bearer access token is required', ERROR_CODES.UNAUTHORIZED));
        return;
      }

      const authenticatedUser = await tokenService.verifyAccessToken(token);
      res.locals.auth = authenticatedUser;
      next();
    } catch (error) {
      if (isOptional && error instanceof UnauthorizedError) {
        res.locals.auth = null;
        next();
        return;
      }
      next(error);
    }
  };
}

export function getAuthenticatedUser(res: Response): AuthenticatedUser {
  const auth = res.locals.auth as AuthenticatedUser | undefined | null;
  if (!auth) {
    throw new AppError('Authenticated user context is unavailable', {
      code: ERROR_CODES.INTERNAL_SERVER_ERROR,
      isOperational: false,
    });
  }
  return auth;
}

export function getOptionalAuthenticatedUser(res: Response): AuthenticatedUser | null {
  return (res.locals.auth as AuthenticatedUser | undefined | null) ?? null;
}
