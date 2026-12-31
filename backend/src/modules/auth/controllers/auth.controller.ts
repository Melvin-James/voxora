import type { Request, Response } from 'express';
import { HTTP_STATUS } from '../../../common/constants/httpStatus.js';
import { sendSuccess } from '../../../common/responses/apiResponse.js';
import { getValidatedRequest } from '../../../common/validation/validateRequest.js';
import type { AuthEnvConfig } from '../../../config/env.js';
import { AUTH_COOKIE_NAMES, clearAuthCookies, setAuthCookies } from '../auth.cookies.js';
import type {
  AuthSessionResponseDto,
  CsrfTokenResponseDto,
  LogoutAllResponseDto,
  LogoutResponseDto,
  MeResponseDto,
  RegisterResponseDto,
  ResendVerificationResponseDto,
} from '../auth.dtos.js';
import type { AuthRequestMetadata } from '../auth.types.js';
import type {
  LoginRequestDto,
  RegisterRequestDto,
  ResendVerificationRequestDto,
  VerifyEmailRequestDto,
} from '../auth.validators.js';
import {
  getAuthenticatedUser,
  getOptionalAuthenticatedUser,
} from '../middleware/authenticateHttp.js';
import type { AuthService } from '../services/auth.service.js';

function extractRequestMetadata(req: Request): AuthRequestMetadata {
  const userAgent =
    typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;
  const ipAddress = req.ip || req.socket.remoteAddress || null;
  return { userAgent, ipAddress };
}

function readRefreshCookie(req: Request): string | undefined {
  const cookies = (req.cookies ?? {}) as Record<string, unknown>;
  const raw = cookies[AUTH_COOKIE_NAMES.REFRESH_TOKEN];
  return typeof raw === 'string' ? raw : undefined;
}

export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly authConfig: AuthEnvConfig,
  ) {}

  public readonly getCsrfToken = (_req: Request, res: Response): void => {
    const issued = this.authService.issueCsrfToken();
    setAuthCookies(res, this.authConfig, {
      csrfCookieValue: issued.csrfCookieValue,
    });

    const data: CsrfTokenResponseDto = {
      csrfToken: issued.csrfToken,
    };

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'CSRF token issued',
      data,
    });
  };

  public readonly register = async (_req: Request, res: Response): Promise<void> => {
    const { body } = getValidatedRequest<RegisterRequestDto>(res);
    const data: RegisterResponseDto = await this.authService.register(body);

    sendSuccess(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: 'Registration initiated. Please check your email for the verification code.',
      data,
    });
  };

  public readonly verifyEmail = async (req: Request, res: Response): Promise<void> => {
    const { body } = getValidatedRequest<VerifyEmailRequestDto>(res);
    const session = await this.authService.verifyEmail(body, extractRequestMetadata(req));

    setAuthCookies(res, this.authConfig, {
      refreshToken: session.refreshToken,
      csrfCookieValue: session.csrfCookieValue,
    });

    const data: AuthSessionResponseDto = {
      user: session.user,
      accessToken: session.accessToken,
      csrfToken: session.csrfToken,
    };

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Email verified successfully',
      data,
    });
  };

  public readonly resendVerification = async (_req: Request, res: Response): Promise<void> => {
    const { body } = getValidatedRequest<ResendVerificationRequestDto>(res);
    const data: ResendVerificationResponseDto = await this.authService.resendVerification(body);

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message:
        'If an unverified account exists for this email, a new verification code has been sent.',
      data,
    });
  };

  public readonly login = async (req: Request, res: Response): Promise<void> => {
    const { body } = getValidatedRequest<LoginRequestDto>(res);
    const session = await this.authService.login(body, extractRequestMetadata(req));

    setAuthCookies(res, this.authConfig, {
      refreshToken: session.refreshToken,
      csrfCookieValue: session.csrfCookieValue,
    });

    const data: AuthSessionResponseDto = {
      user: session.user,
      accessToken: session.accessToken,
      csrfToken: session.csrfToken,
    };

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Logged in successfully',
      data,
    });
  };

  public readonly refresh = async (req: Request, res: Response): Promise<void> => {
    const rawRefreshToken = readRefreshCookie(req);

    try {
      const session = await this.authService.refresh(rawRefreshToken, extractRequestMetadata(req));
      setAuthCookies(res, this.authConfig, {
        refreshToken: session.refreshToken,
        csrfCookieValue: session.csrfCookieValue,
      });

      const data: AuthSessionResponseDto = {
        user: session.user,
        accessToken: session.accessToken,
        csrfToken: session.csrfToken,
      };

      sendSuccess(res, {
        statusCode: HTTP_STATUS.OK,
        message: 'Session refreshed successfully',
        data,
      });
    } catch (error) {
      clearAuthCookies(res, this.authConfig);
      throw error;
    }
  };

  public readonly logout = async (req: Request, res: Response): Promise<void> => {
    const rawRefreshToken = readRefreshCookie(req);
    const authenticatedUser = getOptionalAuthenticatedUser(res);
    const data: LogoutResponseDto = await this.authService.logout(
      rawRefreshToken,
      authenticatedUser,
    );

    clearAuthCookies(res, this.authConfig);

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Logged out successfully',
      data,
    });
  };

  public readonly logoutAll = async (_req: Request, res: Response): Promise<void> => {
    const authenticatedUser = getAuthenticatedUser(res);
    const data: LogoutAllResponseDto = await this.authService.logoutAll(authenticatedUser);

    clearAuthCookies(res, this.authConfig);

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Logged out from all sessions',
      data,
    });
  };

  public readonly getMe = async (_req: Request, res: Response): Promise<void> => {
    const authenticatedUser = getAuthenticatedUser(res);
    const data: MeResponseDto = await this.authService.getMe(authenticatedUser.userId);

    sendSuccess(res, {
      statusCode: HTTP_STATUS.OK,
      message: 'Authenticated user retrieved successfully',
      data,
    });
  };
}
