import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, type Router } from 'express';
import helmet from 'helmet';
import { API_ROUTES } from './common/constants/apiRoutes.js';
import { ERROR_CODES } from './common/constants/errorCodes.js';
import { HTTP_STATUS } from './common/constants/httpStatus.js';
import { AppError } from './common/errors/AppError.js';
import type { DependencyStatus } from './common/types/api.js';
import type { AppEnv } from './config/env.js';
import type { AppLogger } from './infrastructure/logger/logger.js';
import { createErrorHandler } from './middleware/errorHandler.js';
import { notFoundHandler } from './middleware/notFoundHandler.js';
import { createRequestLogger } from './middleware/requestLogger.js';
import { createHealthRouter } from './modules/health/health.routes.js';

export interface CreateAppOptions {
  env: AppEnv;
  logger: AppLogger;
  checkMongoHealth: () => Promise<DependencyStatus>;
  checkRedisHealth: () => Promise<DependencyStatus>;
  authRouter?: Router;
  roomsRouter?: Router;
  pollsRouter?: Router;
  votesRouter?: Router;
  chatRouter?: Router;
  configureExtraRoutes?: (app: Express) => void;
}

export function createApp(options: CreateAppOptions): Express {
  const {
    env,
    logger,
    checkMongoHealth,
    checkRedisHealth,
    authRouter,
    roomsRouter,
    pollsRouter,
    votesRouter,
    chatRouter,
    configureExtraRoutes,
  } = options;
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', env.trustProxy);

  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || env.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(
          new AppError('Origin not allowed by CORS policy', {
            statusCode: HTTP_STATUS.FORBIDDEN,
            code: ERROR_CODES.CORS_FORBIDDEN,
          }),
        );
      },
      credentials: true,
    }),
  );

  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(cookieParser());
  app.use(createRequestLogger(logger));

  app.use(
    API_ROUTES.HEALTH_BASE,
    createHealthRouter({
      serviceName: env.appName,
      environment: env.nodeEnv,
      checkMongoHealth,
      checkRedisHealth,
    }),
  );

  if (authRouter) {
    app.use(API_ROUTES.AUTH_BASE, authRouter);
  }

  if (roomsRouter) {
    app.use(API_ROUTES.ROOMS_BASE, roomsRouter);
  }

  if (pollsRouter) {
    app.use(API_ROUTES.ROOMS_BASE, pollsRouter);
  }

  if (votesRouter) {
    app.use(API_ROUTES.ROOMS_BASE, votesRouter);
  }

  if (chatRouter) {
    app.use(API_ROUTES.ROOMS_BASE, chatRouter);
  }

  if (configureExtraRoutes) {
    configureExtraRoutes(app);
  }

  app.use(notFoundHandler);
  app.use(
    createErrorHandler({
      logger,
      isProduction: env.nodeEnv === 'production',
    }),
  );

  return app;
}
