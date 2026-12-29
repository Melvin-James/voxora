import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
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
  configureExtraRoutes?: (app: Express) => void;
}

export function createApp(options: CreateAppOptions): Express {
  const { env, logger, checkMongoHealth, checkRedisHealth, configureExtraRoutes } = options;
  const app = express();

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
            code: 'CORS_FORBIDDEN',
          }),
        );
      },
      credentials: true,
    }),
  );

  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(createRequestLogger(logger));

  app.use(
    '/api/v1/health',
    createHealthRouter({
      serviceName: env.appName,
      environment: env.nodeEnv,
      checkMongoHealth,
      checkRedisHealth,
    }),
  );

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
