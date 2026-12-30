import { describe, expect, it } from 'vitest';
import { EnvValidationError, validateEnv } from '../../src/config/env.js';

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
      trustProxy: false,
      corsOrigins: ['http://localhost:5173'],
      mongodbUri: undefined,
      redisUrl: undefined,
    });
  });

  it('parses multiple CORS origins, TRUST_PROXY, and database URIs in development', () => {
    const env = validateEnv({
      NODE_ENV: 'development',
      PORT: '5000',
      CORS_ORIGIN: 'http://localhost:5173, https://preview.voxora.example',
      TRUST_PROXY: '1',
      MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/voxora_dev',
      REDIS_URL: 'rediss://default:secret@redis.example.com:6379',
    });

    expect(env.port).toBe(5000);
    expect(env.trustProxy).toBe(1);
    expect(env.corsOrigins).toEqual(['http://localhost:5173', 'https://preview.voxora.example']);
    expect(env.mongodbUri).toBe('mongodb+srv://user:pass@cluster.mongodb.net/voxora_dev');
    expect(env.redisUrl).toBe('rediss://default:secret@redis.example.com:6379');
  });

  it('parses boolean TRUST_PROXY values', () => {
    const env = validateEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      CORS_ORIGIN: 'http://localhost:5173',
      TRUST_PROXY: 'true',
    });

    expect(env.trustProxy).toBe(true);
  });

  it('rejects wildcard and non-http CORS origins', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        PORT: '4000',
        CORS_ORIGIN: '*',
      }),
    ).toThrow(/CORS_ORIGIN/);

    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        PORT: '4000',
        CORS_ORIGIN: 'ftp://localhost:5173',
      }),
    ).toThrow(/CORS_ORIGIN/);
  });

  it('requires PORT, CORS_ORIGIN, and MONGODB_URI together in development', () => {
    let caught: unknown;
    try {
      validateEnv({
        NODE_ENV: 'development',
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(EnvValidationError);
    const message = (caught as EnvValidationError).message;
    expect(message).toMatch(/PORT/);
    expect(message).toMatch(/CORS_ORIGIN/);
    expect(message).toMatch(/MONGODB_URI/);
  });

  it('requires MONGODB_URI and REDIS_URL in production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        PORT: '4000',
        CORS_ORIGIN: 'https://voxora.example.com',
      }),
    ).toThrow(/MONGODB_URI.*REDIS_URL|REDIS_URL.*MONGODB_URI/);
  });

  it('rejects invalid PORT and TRUST_PROXY values', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        PORT: '70000',
        CORS_ORIGIN: 'http://localhost:5173',
      }),
    ).toThrow(/PORT/);

    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        PORT: '4000',
        CORS_ORIGIN: 'http://localhost:5173',
        TRUST_PROXY: 'invalid',
      }),
    ).toThrow(/TRUST_PROXY/);
  });

  it('rejects invalid URI schemes without exposing secret values in the error message', () => {
    const secretMongo = 'http://user:supersecretpassword@bad-host/db';
    const secretRedis = 'http://default:supersecretredis@bad-host:6379';

    let caught: unknown;
    try {
      validateEnv({
        NODE_ENV: 'test',
        PORT: '4000',
        CORS_ORIGIN: 'http://localhost:5173',
        MONGODB_URI: secretMongo,
        REDIS_URL: secretRedis,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(EnvValidationError);
    const message = (caught as EnvValidationError).message;
    expect(message).toMatch(/MONGODB_URI/);
    expect(message).toMatch(/REDIS_URL/);
    expect(message).not.toContain('supersecretpassword');
    expect(message).not.toContain('supersecretredis');
  });
});
