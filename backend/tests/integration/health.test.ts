import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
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
  trustProxy: false,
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
  it('GET /api/v1/health and GET /api/v1/health/live return liveness DTO even when dependencies are down', async () => {
    const app = buildTestApp({ status: 'down', detail: 'MongoDB unreachable' }, { status: 'down' });

    for (const path of ['/api/v1/health', '/api/v1/health/live']) {
      const res = await request(app).get(path);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toBe('Service is healthy');
      expect(res.body.data).toMatchObject({
        status: 'ok',
        service: 'voxora-backend-test',
        environment: 'test',
      });
      expect(typeof res.body.data.uptimeSeconds).toBe('number');
      expect(typeof res.body.data.timestamp).toBe('string');
      expect(Object.keys(res.body.data).sort()).toEqual([
        'environment',
        'service',
        'status',
        'timestamp',
        'uptimeSeconds',
      ]);
    }
  });

  it('GET /api/v1/health/ready returns 200 and HealthReadinessResponseDto when both MongoDB and Redis report up', async () => {
    const app = buildTestApp({ status: 'up' }, { status: 'up' });

    const res = await request(app).get('/api/v1/health/ready');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.message).toBe('Service dependencies are ready');
    expect(res.body.data).toMatchObject({
      status: 'ready',
      service: 'voxora-backend-test',
      environment: 'test',
      dependencies: {
        mongodb: { status: 'up' },
        redis: { status: 'up' },
      },
    });
  });

  it('GET /api/v1/health/ready returns 503 when MongoDB is unavailable', async () => {
    const app = buildTestApp(
      { status: 'down', detail: 'Mongoose readyState is 0' },
      { status: 'up' },
    );

    const res = await request(app).get('/api/v1/health/ready');

    expect(res.status).toBe(503);
    expect(res.body.success).toBe(true);
    expect(res.body.message).toBe('Service dependencies are not ready');
    expect(res.body.data).toMatchObject({
      status: 'not_ready',
      dependencies: {
        mongodb: { status: 'down', detail: 'Mongoose readyState is 0' },
        redis: { status: 'up' },
      },
    });
  });

  it('GET /api/v1/health/ready returns 503 when Redis is down or unconfigured', async () => {
    const app = buildTestApp(
      { status: 'up' },
      { status: 'not_configured', detail: 'REDIS_URL is not configured' },
    );

    const res = await request(app).get('/api/v1/health/ready');

    expect(res.status).toBe(503);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      status: 'not_ready',
      dependencies: {
        mongodb: { status: 'up' },
        redis: { status: 'not_configured', detail: 'REDIS_URL is not configured' },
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
        code: ERROR_CODES.NOT_FOUND,
      },
    });
  });
});
