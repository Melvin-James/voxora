import { Router } from 'express';
import { API_ROUTES } from '../../../common/constants/apiRoutes.js';
import { validateRequest } from '../../../common/validation/validateRequest.js';
import type { AppEnv } from '../../../config/env.js';
import type { RateLimiter } from '../../../infrastructure/rateLimit/rateLimit.types.js';
import {
  createRateLimitMiddleware,
  resolveClientIp,
  resolveNormalizedEmailKeyFromBody,
} from '../../../infrastructure/rateLimit/rateLimitMiddleware.js';
import {
  loginBodySchema,
  registerBodySchema,
  resendVerificationBodySchema,
  verifyEmailBodySchema,
} from '../auth.validators.js';
import { AuthController } from '../controllers/auth.controller.js';
import { createAuthenticateHttpMiddleware } from '../middleware/authenticateHttp.js';
import { createCsrfProtectionMiddleware } from '../middleware/csrfProtection.js';
import type { AuthService } from '../services/auth.service.js';
import type { TokenService } from '../services/token.service.js';

export interface CreateAuthRouterOptions {
  env: AppEnv;
  authService: AuthService;
  tokenService: TokenService;
  rateLimiter: RateLimiter;
}

export function createAuthRouter(options: CreateAuthRouterOptions): Router {
  const { env, authService, tokenService, rateLimiter } = options;
  const router = Router();
  const controller = new AuthController(authService, env.auth);

  const requireAuth = createAuthenticateHttpMiddleware(tokenService);
  const optionalAuth = createAuthenticateHttpMiddleware(tokenService, { optional: true });
  const requireCsrf = createCsrfProtectionMiddleware({
    allowedOrigins: env.corsOrigins,
    requireOriginHeader: env.nodeEnv === 'production',
    tokenService,
  });

  const registerRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'auth:register:ip',
      rule: env.rateLimit.registerIp,
      resolveKey: (req) => resolveClientIp(req),
    },
    {
      scope: 'auth:register:email',
      rule: env.rateLimit.registerEmail,
      resolveKey: (req) => resolveNormalizedEmailKeyFromBody(req),
    },
  ]);

  const verifyOtpRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'auth:verify-otp:ip',
      rule: env.rateLimit.verifyOtpIp,
      resolveKey: (req) => resolveClientIp(req),
    },
    {
      scope: 'auth:verify-otp:email',
      rule: env.rateLimit.verifyOtpEmail,
      resolveKey: (req) => resolveNormalizedEmailKeyFromBody(req),
    },
  ]);

  const resendOtpRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'auth:resend-otp:ip',
      rule: env.rateLimit.resendOtpIp,
      resolveKey: (req) => resolveClientIp(req),
    },
    {
      scope: 'auth:resend-otp:email',
      rule: env.rateLimit.resendOtpEmail,
      resolveKey: (req) => resolveNormalizedEmailKeyFromBody(req),
    },
  ]);

  const loginRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'auth:login:ip',
      rule: env.rateLimit.loginIp,
      resolveKey: (req) => resolveClientIp(req),
    },
    {
      scope: 'auth:login:email',
      rule: env.rateLimit.loginEmail,
      resolveKey: (req) => resolveNormalizedEmailKeyFromBody(req),
    },
  ]);

  const refreshRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'auth:refresh:ip',
      rule: env.rateLimit.refreshIp,
      resolveKey: (req) => resolveClientIp(req),
    },
  ]);

  const sensitiveAuthRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'auth:sensitive:ip',
      rule: env.rateLimit.sensitiveAuth,
      resolveKey: (req) => resolveClientIp(req),
    },
  ]);

  const sensitiveAuthUserRateLimit = createRateLimitMiddleware(rateLimiter, [
    {
      scope: 'auth:sensitive:user',
      rule: env.rateLimit.sensitiveAuth,
      resolveKey: (_req, res) => {
        const auth = res.locals.auth as { userId?: string } | undefined;
        return auth?.userId ?? null;
      },
    },
  ]);

  router.get(API_ROUTES.AUTH_CSRF, sensitiveAuthRateLimit, controller.getCsrfToken);

  router.post(
    API_ROUTES.AUTH_REGISTER,
    registerRateLimit,
    validateRequest({ body: registerBodySchema }),
    controller.register,
  );

  router.post(
    API_ROUTES.AUTH_VERIFY_EMAIL,
    verifyOtpRateLimit,
    validateRequest({ body: verifyEmailBodySchema }),
    controller.verifyEmail,
  );

  router.post(
    API_ROUTES.AUTH_RESEND_VERIFICATION,
    resendOtpRateLimit,
    validateRequest({ body: resendVerificationBodySchema }),
    controller.resendVerification,
  );

  router.post(
    API_ROUTES.AUTH_LOGIN,
    loginRateLimit,
    validateRequest({ body: loginBodySchema }),
    controller.login,
  );

  router.post(API_ROUTES.AUTH_REFRESH, refreshRateLimit, requireCsrf, controller.refresh);

  router.post(
    API_ROUTES.AUTH_LOGOUT,
    sensitiveAuthRateLimit,
    requireCsrf,
    optionalAuth,
    controller.logout,
  );

  router.post(
    API_ROUTES.AUTH_LOGOUT_ALL,
    sensitiveAuthRateLimit,
    requireCsrf,
    requireAuth,
    sensitiveAuthUserRateLimit,
    controller.logoutAll,
  );

  router.get(
    API_ROUTES.AUTH_ME,
    sensitiveAuthRateLimit,
    requireAuth,
    sensitiveAuthUserRateLimit,
    controller.getMe,
  );

  return router;
}
