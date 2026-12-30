import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../src/app.js';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { HTTP_STATUS } from '../../src/common/constants/httpStatus.js';
import { sendSuccess } from '../../src/common/responses/apiResponse.js';
import {
  getValidatedRequest,
  validateRequest,
} from '../../src/common/validation/validateRequest.js';
import type { AppEnv } from '../../src/config/env.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';

const testEnv: AppEnv = {
  nodeEnv: 'test',
  appName: 'voxora-validation-test',
  host: '127.0.0.1',
  port: 4000,
  logLevel: 'silent',
  shutdownTimeoutMs: 5000,
  trustProxy: false,
  corsOrigins: ['http://localhost:5173'],
};

const sampleParamsSchema = z.strictObject({
  itemId: z.string().regex(/^[a-z0-9-]+$/, 'itemId must be alphanumeric'),
});

const sampleQuerySchema = z.strictObject({
  includeMeta: z.enum(['true', 'false']).default('false'),
});

const sampleBodySchema = z.strictObject({
  label: z.string().trim().min(2).max(50),
});

function buildValidationTestApp() {
  return createApp({
    env: testEnv,
    logger: createLogger({ appName: testEnv.appName, level: testEnv.logLevel }),
    checkMongoHealth: async () => ({ status: 'up' }),
    checkRedisHealth: async () => ({ status: 'up' }),
    configureExtraRoutes: (app) => {
      app.post(
        '/test/items/:itemId',
        validateRequest({
          params: sampleParamsSchema,
          query: sampleQuerySchema,
          body: sampleBodySchema,
        }),
        (_req, res) => {
          const validated = getValidatedRequest<
            z.infer<typeof sampleBodySchema>,
            z.infer<typeof sampleParamsSchema>,
            z.infer<typeof sampleQuerySchema>
          >(res);

          sendSuccess(res, {
            statusCode: HTTP_STATUS.OK,
            message: 'Validated request processed',
            data: {
              itemId: validated.params.itemId,
              includeMeta: validated.query.includeMeta === 'true',
              label: validated.body.label,
            },
          });
        },
      );
    },
  });
}

describe('Request Validation Middleware HTTP Integration', () => {
  it('passes validated params, query, and body DTOs to the route handler', async () => {
    const app = buildValidationTestApp();

    const res = await request(app)
      .post('/test/items/item-42?includeMeta=true')
      .send({ label: '  Primary Option  ' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      message: 'Validated request processed',
      data: {
        itemId: 'item-42',
        includeMeta: true,
        label: 'Primary Option',
      },
    });
  });

  it('returns 400 VALIDATION_ERROR when params, query, or body fail Zod validation', async () => {
    const app = buildValidationTestApp();

    const res = await request(app)
      .post('/test/items/BAD!ID?unknownQuery=1')
      .send({ label: 'a', injectedRole: 'admin' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe(ERROR_CODES.VALIDATION_ERROR);
    expect(res.body.error.details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ location: 'params', path: 'itemId' }),
        expect.objectContaining({ location: 'query' }),
        expect.objectContaining({ location: 'body', path: 'label' }),
      ]),
    );
  });
});
