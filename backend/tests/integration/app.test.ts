import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import type { AppEnv } from '../../src/config/env.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';

function createTestEnv(overrides: Partial<AppEnv> = {}): AppEnv {
  return {
    nodeEnv: 'test',
    appName: 'voxora-backend-test',
    host: '127.0.0.1',
    port: 4000,
    logLevel: 'silent',
    shutdownTimeoutMs: 5000,
    trustProxy: false,
    corsOrigins: ['https://app.voxora.test'],
    ...overrides,
  };
}

function buildApp(envOverrides: Partial<AppEnv> = {}) {
  const env = createTestEnv(envOverrides);
  const logger = createLogger({ appName: env.appName, level: env.logLevel });
  return createApp({
    env,
    logger,
    checkMongoHealth: async () => ({ status: 'up' }),
    checkRedisHealth: async () => ({ status: 'up' }),
    configureExtraRoutes: (app) => {
      app.post('/test/payload', (req, res) => {
        res.status(200).json({ received: true, size: JSON.stringify(req.body).length });
      });
      app.get('/test/proxy-info', (req, res) => {
        res.status(200).json({ ip: req.ip, protocol: req.protocol });
      });
    },
  });
}

describe('Express Application Security, Middleware & Proxy Configuration', () => {
  it('applies Helmet security headers, disables x-powered-by, and attaches x-request-id', async () => {
    const app = buildApp();

    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(typeof res.headers['x-request-id']).toBe('string');
    expect(res.headers['x-request-id']?.length).toBeGreaterThan(0);

    const customIdRes = await request(app)
      .get('/api/v1/health')
      .set('x-request-id', 'trace-abc-123');
    expect(customIdRes.headers['x-request-id']).toBe('trace-abc-123');
  });

  it('allows configured CORS origins with credentials and rejects untrusted origins with 403', async () => {
    const app = buildApp();

    const allowedRes = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://app.voxora.test');
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.headers['access-control-allow-origin']).toBe('https://app.voxora.test');
    expect(allowedRes.headers['access-control-allow-credentials']).toBe('true');

    const forbiddenRes = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://evil.example.com');
    expect(forbiddenRes.status).toBe(403);
    expect(forbiddenRes.body).toEqual({
      success: false,
      message: 'Origin not allowed by CORS policy',
      error: {
        code: ERROR_CODES.CORS_FORBIDDEN,
      },
    });
  });

  it('rejects JSON request payloads exceeding the 100kb limit', async () => {
    const app = buildApp();
    const oversizedPayload = { data: 'x'.repeat(110 * 1024) };

    const res = await request(app).post('/test/payload').send(oversizedPayload);
    expect(res.status).toBe(413);
    expect(res.body).toEqual({
      success: false,
      message: 'Request payload exceeds maximum allowed size',
      error: {
        code: ERROR_CODES.PAYLOAD_TOO_LARGE,
      },
    });
  });

  it('respects trustProxy configuration when resolving forwarded headers', async () => {
    const untrustedApp = buildApp({ trustProxy: false });
    const untrustedRes = await request(untrustedApp)
      .get('/test/proxy-info')
      .set('X-Forwarded-Proto', 'https')
      .set('X-Forwarded-For', '203.0.113.10');
    expect(untrustedRes.status).toBe(200);
    expect(untrustedRes.body.protocol).toBe('http');

    const trustedApp = buildApp({ trustProxy: true });
    const trustedRes = await request(trustedApp)
      .get('/test/proxy-info')
      .set('X-Forwarded-Proto', 'https')
      .set('X-Forwarded-For', '203.0.113.10');
    expect(trustedRes.status).toBe(200);
    expect(trustedRes.body.protocol).toBe('https');
    expect(trustedRes.body.ip).toBe('203.0.113.10');
  });
});
