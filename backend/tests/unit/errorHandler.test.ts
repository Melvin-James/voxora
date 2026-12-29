import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../src/app.js';
import { BadRequestError } from '../../src/common/errors/AppError.js';
import type { AppEnv } from '../../src/config/env.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';

function createTestEnv(nodeEnv: AppEnv['nodeEnv'] = 'test'): AppEnv {
  return {
    nodeEnv,
    appName: 'voxora-backend-test',
    host: '127.0.0.1',
    port: 4000,
    logLevel: 'silent',
    shutdownTimeoutMs: 5000,
    corsOrigins: ['http://localhost:5173'],
  };
}

describe('Centralized Error Handling', () => {
  it('formats operational AppError and ZodError responses consistently', async () => {
    const env = createTestEnv('test');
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
        code: 'BAD_REQUEST',
        details: { field: 'roomId' },
      },
    });

    const zodRes = await request(app).get('/test/zod');
    expect(zodRes.status).toBe(400);
    expect(zodRes.body.success).toBe(false);
    expect(zodRes.body.error.code).toBe('VALIDATION_ERROR');
    expect(Array.isArray(zodRes.body.error.details)).toBe(true);
  });

  it('hides internal error details in production mode for unexpected errors', async () => {
    const env = createTestEnv('production');
    const logger = createLogger({ appName: env.appName, level: 'silent' });

    const app = createApp({
      env,
      logger,
      checkMongoHealth: async () => ({ status: 'up' }),
      checkRedisHealth: async () => ({ status: 'up' }),
      configureExtraRoutes: (expressApp) => {
        expressApp.get('/test/unexpected', () => {
          throw new Error('Sensitive internal connection detail');
        });
      },
    });

    const res = await request(app).get('/test/unexpected');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      success: false,
      message: 'An unexpected error occurred',
      error: {
        code: 'INTERNAL_SERVER_ERROR',
      },
    });
  });
});
