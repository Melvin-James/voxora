import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../src/app.js';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import {
  AppError,
  BadRequestError,
  ServiceUnavailableError,
  TooManyRequestsError,
  ValidationError,
} from '../../src/common/errors/AppError.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';
import { createTestEnv } from '../helpers/testEnv.js';

describe('Centralized Error Handling', () => {
  it('formats operational AppError subclasses, TooManyRequestsError Retry-After, and ZodError consistently', async () => {
    const env = createTestEnv({ nodeEnv: 'test' });
    const logger = createLogger({ appName: env.appName, level: env.logLevel });

    const app = createApp({
      env,
      logger,
      checkMongoHealth: async () => ({ status: 'up' }),
      checkRedisHealth: async () => ({ status: 'up' }),
      configureExtraRoutes: (expressApp) => {
        expressApp.get('/test/bad-request', () => {
          throw new BadRequestError('Invalid parameter', { field: 'roomId' });
        });
        expressApp.get('/test/validation-error', () => {
          throw new ValidationError('Invalid input', [{ path: 'name', message: 'Required' }]);
        });
        expressApp.get('/test/too-many', () => {
          throw new TooManyRequestsError('Slow down', 42);
        });
        expressApp.get('/test/unavailable', () => {
          throw new ServiceUnavailableError('Database unreachable');
        });
        expressApp.get('/test/zod', () => {
          z.object({ count: z.number().int() }).parse({ count: 'invalid' });
        });
      },
    });

    const badReqRes = await request(app).get('/test/bad-request');
    expect(badReqRes.status).toBe(400);
    expect(badReqRes.body).toEqual({
      success: false,
      message: 'Invalid parameter',
      error: {
        code: ERROR_CODES.BAD_REQUEST,
        details: { field: 'roomId' },
      },
    });

    const validationRes = await request(app).get('/test/validation-error');
    expect(validationRes.status).toBe(400);
    expect(validationRes.body.error.code).toBe(ERROR_CODES.VALIDATION_ERROR);

    const rateLimitRes = await request(app).get('/test/too-many');
    expect(rateLimitRes.status).toBe(429);
    expect(rateLimitRes.headers['retry-after']).toBe('42');
    expect(rateLimitRes.body.error.code).toBe(ERROR_CODES.TOO_MANY_REQUESTS);

    const unavailableRes = await request(app).get('/test/unavailable');
    expect(unavailableRes.status).toBe(503);
    expect(unavailableRes.body.error.code).toBe(ERROR_CODES.SERVICE_UNAVAILABLE);

    const zodRes = await request(app).get('/test/zod');
    expect(zodRes.status).toBe(400);
    expect(zodRes.body.success).toBe(false);
    expect(zodRes.body.error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(Array.isArray(zodRes.body.error.details)).toBe(true);
  });

  it('formats malformed JSON request bodies with INVALID_JSON error code', async () => {
    const env = createTestEnv({ nodeEnv: 'test' });
    const logger = createLogger({ appName: env.appName, level: env.logLevel });

    const app = createApp({
      env,
      logger,
      checkMongoHealth: async () => ({ status: 'up' }),
      checkRedisHealth: async () => ({ status: 'up' }),
      configureExtraRoutes: (expressApp) => {
        expressApp.post('/test/echo', (_req, res) => {
          res.status(200).json({ ok: true });
        });
      },
    });

    const res = await request(app)
      .post('/test/echo')
      .set('Content-Type', 'application/json')
      .send('{"broken":');

    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      success: false,
      message: 'Malformed JSON request body',
      error: {
        code: ERROR_CODES.INVALID_JSON,
      },
    });
  });

  it('hides internal details in production and includes safe diagnostics in non-production', async () => {
    const prodEnv = createTestEnv({ nodeEnv: 'production' });
    const prodApp = createApp({
      env: prodEnv,
      logger: createLogger({ appName: prodEnv.appName, level: 'silent' }),
      checkMongoHealth: async () => ({ status: 'up' }),
      checkRedisHealth: async () => ({ status: 'up' }),
      configureExtraRoutes: (expressApp) => {
        expressApp.get('/test/unexpected', () => {
          throw new Error('Sensitive internal connection detail');
        });
        expressApp.get('/test/internal-app-error', () => {
          throw new AppError('Internal failure', {
            statusCode: 500,
            code: ERROR_CODES.INTERNAL_SERVER_ERROR,
            details: { connectionString: 'secret' },
            isOperational: false,
          });
        });
      },
    });

    const prodRes = await request(prodApp).get('/test/unexpected');
    expect(prodRes.status).toBe(500);
    expect(prodRes.body).toEqual({
      success: false,
      message: 'An unexpected error occurred',
      error: {
        code: ERROR_CODES.INTERNAL_SERVER_ERROR,
      },
    });

    const prodAppErrRes = await request(prodApp).get('/test/internal-app-error');
    expect(prodAppErrRes.status).toBe(500);
    expect(prodAppErrRes.body.error.details).toBeUndefined();

    const devEnv = createTestEnv({ nodeEnv: 'development' });
    const devApp = createApp({
      env: devEnv,
      logger: createLogger({ appName: devEnv.appName, level: 'silent' }),
      checkMongoHealth: async () => ({ status: 'up' }),
      checkRedisHealth: async () => ({ status: 'up' }),
      configureExtraRoutes: (expressApp) => {
        expressApp.get('/test/unexpected', () => {
          throw new Error('Helpful diagnostic detail');
        });
      },
    });

    const devRes = await request(devApp).get('/test/unexpected');
    expect(devRes.status).toBe(500);
    expect(devRes.body).toEqual({
      success: false,
      message: 'An unexpected error occurred',
      error: {
        code: ERROR_CODES.INTERNAL_SERVER_ERROR,
        details: {
          name: 'Error',
          message: 'Helpful diagnostic detail',
        },
      },
    });
  });
});
