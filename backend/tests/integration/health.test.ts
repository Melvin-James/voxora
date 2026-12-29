import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { DependencyStatus } from '../../src/common/types/api.js';
import type { AppEnv } from '../../src/config/env.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';

const baseTestEnv: AppEnv = {
  nodeEnv: 'test',
  appName: 'voxora-backend-test',
  host: '127.0.0.1',
  port: 4000,
  logLevel: 'silent',
  shutdownTimeoutMs: 5000,
  corsOrigins: ['http://localhost:5173'],
};

function buildTestApp(
  mongoStatus: DependencyStatus = { status: 'up' },
  redisStatus: DependencyStatus = { status: 'up' },
) {
  const logger = createLogger({ appName: baseTestEnv.appName, level: baseTestEnv.logLevel });
  return createApp({
    env: baseTestEnv,
    logger,
    checkMongoHealth: async () => mongoStatus,
    checkRedisHealth: async () => redisStatus,
  });
}

describe('Health & Not-Found HTTP Integration', () => {
  it('GET /api/v1/health returns liveness envelope', async () => {
    const app = buildTestApp({ status: 'not_configured' }, { status: 'not_configured' });

    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      status: 'ok',
      service: 'voxora-backend-test',
      environment: 'test',
    });
    expect(typeof res.body.data.uptimeSeconds).toBe('number');
    expect(typeof res.body.data.timestamp).toBe('string');
  });

  it('GET /api/v1/health/ready returns 200 only when both MongoDB and Redis report up', async () => {
    const app = buildTestApp({ status: 'up' }, { status: 'up' });

    const res = await request(app).get('/api/v1/health/ready');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      status: 'ready',
      dependencies: {
        mongodb: { status: 'up' },
        redis: { status: 'up' },
      },
    });
  });

  it('GET /api/v1/health/ready returns 503 when a dependency is down or unconfigured', async () => {
    const app = buildTestApp({ status: 'up' }, { status: 'down', detail: 'Redis ping timed out' });

    const res = await request(app).get('/api/v1/health/ready');

    expect(res.status).toBe(503);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      status: 'not_ready',
      dependencies: {
        mongodb: { status: 'up' },
        redis: { status: 'down', detail: 'Redis ping timed out' },
      },
    });
  });

  it('returns standardized 404 envelope for unknown routes', async () => {
    const app = buildTestApp();

    const res = await request(app).get('/api/v1/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      message: 'Route not found: GET /api/v1/does-not-exist',
      error: {
        code: 'NOT_FOUND',
      },
    });
  });
});
