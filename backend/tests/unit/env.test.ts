import { describe, expect, it } from 'vitest';
import { validateEnv } from '../../src/config/env.js';

describe('validateEnv', () => {
  it('parses valid test environment variables without requiring DB URIs in test mode', () => {
    const env = validateEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      CORS_ORIGIN: 'http://localhost:5173',
      LOG_LEVEL: 'silent',
    });

    expect(env).toEqual({
      nodeEnv: 'test',
      appName: 'voxora-backend',
      host: '127.0.0.1',
      port: 4000,
      logLevel: 'silent',
      shutdownTimeoutMs: 10000,
      corsOrigins: ['http://localhost:5173'],
      mongodbUri: undefined,
      redisUrl: undefined,
    });
  });

  it('rejects wildcard CORS origins', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'development',
        PORT: '4000',
        CORS_ORIGIN: '*',
      }),
    ).toThrow(/CORS_ORIGIN/);
  });

  it('requires MONGODB_URI and REDIS_URL in production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        PORT: '4000',
        CORS_ORIGIN: 'https://voxora.example.com',
      }),
    ).toThrow(/MONGODB_URI|REDIS_URL/);
  });
});
