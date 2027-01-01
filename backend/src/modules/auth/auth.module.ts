import type { Router } from 'express';
import type { AppEnv } from '../../config/env.js';
import type { VoxoraRedisClient } from '../../database/redis/redisClient.js';
import { BrevoHttpEmailProvider } from '../../infrastructure/email/brevoHttpEmailProvider.js';
import type { EmailProvider } from '../../infrastructure/email/email.types.js';
import { MockEmailProvider } from '../../infrastructure/email/mockEmailProvider.js';
import type { AppLogger } from '../../infrastructure/logger/logger.js';
import { InMemoryRateLimiter } from '../../infrastructure/rateLimit/inMemoryRateLimiter.js';
import type { RateLimiter } from '../../infrastructure/rateLimit/rateLimit.types.js';
import { RedisRateLimiter } from '../../infrastructure/rateLimit/redisRateLimiter.js';
import { SocketRateLimiter } from '../../infrastructure/rateLimit/socketRateLimiter.js';
import type {
  OtpStore,
  PasswordResetGrantStore,
  RefreshSessionRepository,
  TokenRevocationStore,
  UserRepository,
} from './auth.types.js';
import {
  MongooseRefreshSessionRepository,
  MongooseUserRepository,
} from './repositories/mongooseAuth.repositories.js';
import { createAuthRouter } from './routes/auth.routes.js';
import { AuthService } from './services/auth.service.js';
import { InMemoryOtpStore } from './services/inMemoryOtpStore.js';
import { OtpService } from './services/otp.service.js';
import { PasswordService } from './services/password.service.js';
import {
  InMemoryPasswordResetGrantStore,
  RedisPasswordResetGrantStore,
} from './services/passwordResetGrantStore.js';
import { RedisOtpStore } from './services/redisOtpStore.js';
import { TokenService } from './services/token.service.js';
import {
  InMemoryTokenRevocationStore,
  RedisTokenRevocationStore,
} from './services/tokenRevocation.service.js';

export interface CreateAuthModuleOptions {
  env: AppEnv;
  logger: AppLogger;
  redisClient: VoxoraRedisClient | null;
  userRepository?: UserRepository;
  otpStore?: OtpStore;
  passwordResetGrantStore?: PasswordResetGrantStore;
  refreshSessionRepository?: RefreshSessionRepository;
  tokenRevocationStore?: TokenRevocationStore;
  rateLimiter?: RateLimiter;
  emailProvider?: EmailProvider;
  nowFn?: () => Date;
}

export interface AuthModule {
  authRouter: Router;
  authService: AuthService;
  tokenService: TokenService;
  rateLimiter: RateLimiter;
  socketRateLimiter: SocketRateLimiter;
}

export function createAuthModule(options: CreateAuthModuleOptions): AuthModule {
  const { env, logger, redisClient } = options;

  const effectiveFailMode: 'closed' | 'memory_fallback' =
    env.nodeEnv === 'production'
      ? 'closed'
      : env.redisUrl
        ? env.rateLimit.failMode
        : 'memory_fallback';

  const rateLimiter: RateLimiter =
    options.rateLimiter ??
    (env.redisUrl
      ? new RedisRateLimiter({
          redisClient,
          logger,
          failMode: effectiveFailMode,
        })
      : new InMemoryRateLimiter());

  const tokenRevocationStore: TokenRevocationStore =
    options.tokenRevocationStore ??
    (env.redisUrl
      ? new RedisTokenRevocationStore({
          redisClient,
          logger,
          failMode: effectiveFailMode,
        })
      : new InMemoryTokenRevocationStore());

  let emailProvider: EmailProvider;
  if (options.emailProvider) {
    emailProvider = options.emailProvider;
  } else if (env.email) {
    emailProvider = new BrevoHttpEmailProvider({ config: env.email, logger });
  } else if (env.nodeEnv === 'production' || env.nodeEnv === 'development') {
    throw new Error(
      'Brevo HTTP email configuration (BREVO_API_KEY, EMAIL_FROM_NAME, EMAIL_FROM_ADDRESS) is required',
    );
  } else {
    emailProvider = new MockEmailProvider();
  }

  const nowMsFn = options.nowFn ? () => options.nowFn!().getTime() : undefined;

  const otpStore: OtpStore =
    options.otpStore ??
    (env.redisUrl
      ? new RedisOtpStore({
          redisClient,
          logger,
          failMode: effectiveFailMode,
          ...(nowMsFn ? { nowFn: nowMsFn } : {}),
        })
      : new InMemoryOtpStore(nowMsFn ? { nowFn: nowMsFn } : undefined));

  const passwordResetGrantStore: PasswordResetGrantStore =
    options.passwordResetGrantStore ??
    (env.redisUrl
      ? new RedisPasswordResetGrantStore({
          redisClient,
          logger,
          failMode: effectiveFailMode,
          ...(nowMsFn ? { nowFn: nowMsFn } : {}),
        })
      : new InMemoryPasswordResetGrantStore(nowMsFn ? { nowFn: nowMsFn } : undefined));

  const userRepository = options.userRepository ?? new MongooseUserRepository();
  const refreshSessionRepository =
    options.refreshSessionRepository ?? new MongooseRefreshSessionRepository();

  const passwordService = new PasswordService();
  const otpService = new OtpService(env.auth.otpHmacSecret);
  const tokenService = new TokenService(env.auth, tokenRevocationStore, userRepository, nowMsFn);

  const authService = new AuthService({
    authConfig: env.auth,
    logger,
    userRepository,
    otpStore,
    passwordResetGrantStore,
    refreshSessionRepository,
    tokenRevocationStore,
    passwordService,
    otpService,
    tokenService,
    emailProvider,
    ...(options.nowFn ? { nowFn: options.nowFn } : {}),
  });

  const authRouter = createAuthRouter({
    env,
    authService,
    tokenService,
    rateLimiter,
  });

  const socketRateLimiter = new SocketRateLimiter(rateLimiter, {
    handshakeIp: env.rateLimit.socketHandshakeIp,
    userEvent: env.rateLimit.socketUserEvent,
    connectionEvent: env.rateLimit.socketConnectionEvent,
  });

  return {
    authRouter,
    authService,
    tokenService,
    rateLimiter,
    socketRateLimiter,
  };
}
