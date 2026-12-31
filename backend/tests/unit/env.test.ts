import { describe, expect, it } from 'vitest';
import { EnvValidationError, validateEnv } from '../../src/config/env.js';

const validAuthSecrets = {
  JWT_ACCESS_SECRET: 'jwt-access-secret-for-testing-at-least-32-chars',
  REFRESH_TOKEN_HMAC_SECRET: 'refresh-hmac-secret-for-testing-at-least-32-ch',
  OTP_HMAC_SECRET: 'otp-hmac-secret-for-testing-at-least-32-chars-key',
  CSRF_HMAC_SECRET: 'csrf-hmac-secret-for-testing-at-least-32-chars-key',
};

const validBrevoEmailConfig = {
  SMTP_HOST: 'smtp-relay.brevo.com',
  SMTP_PORT: '587',
  SMTP_USER: 'brevo-login@smtp-brevo.com',
  SMTP_PASS: 'xsmtpsib-test-smtp-key-value',
  EMAIL_FROM_NAME: 'Voxora',
  EMAIL_FROM_ADDRESS: 'anti26886@gmail.com',
};

describe('validateEnv', () => {
  it('parses valid test environment variables without requiring DB, Redis, or SMTP in test mode', () => {
    const env = validateEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      CORS_ORIGIN: 'http://localhost:5173',
      LOG_LEVEL: 'silent',
    });

    expect(env.nodeEnv).toBe('test');
    expect(env.appName).toBe('voxora-backend');
    expect(env.host).toBe('127.0.0.1');
    expect(env.port).toBe(4000);
    expect(env.logLevel).toBe('silent');
    expect(env.corsOrigins).toEqual(['http://localhost:5173']);
    expect(env.mongodbUri).toBeUndefined();
    expect(env.redisUrl).toBeUndefined();
    expect(env.email).toBeUndefined();
    expect(env.auth.cookieSameSite).toBe('lax');
    expect(env.auth.cookieSecure).toBe(false);
    expect(env.rateLimit.failMode).toBe('closed');
  });

  it('parses development config with auth secrets, Brevo SMTP config, and database URIs', () => {
    const env = validateEnv({
      NODE_ENV: 'development',
      PORT: '5000',
      CORS_ORIGIN: 'http://localhost:5173, https://preview.voxora.example',
      TRUST_PROXY: '1',
      MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/voxora_dev',
      REDIS_URL: 'rediss://default:secret@redis.example.com:6379',
      ...validAuthSecrets,
      ...validBrevoEmailConfig,
    });

    expect(env.port).toBe(5000);
    expect(env.trustProxy).toBe(1);
    expect(env.corsOrigins).toEqual(['http://localhost:5173', 'https://preview.voxora.example']);
    expect(env.email).toEqual({
      smtpHost: 'smtp-relay.brevo.com',
      smtpPort: 587,
      smtpUser: 'brevo-login@smtp-brevo.com',
      smtpPass: 'xsmtpsib-test-smtp-key-value',
      fromName: 'Voxora',
      fromAddress: 'anti26886@gmail.com',
      connectionTimeoutMs: 10000,
      socketTimeoutMs: 15000,
    });
  });

  it('sets Secure and SameSite=None defaults in production and rejects memory_fallback rate limit mode', () => {
    const prodEnv = validateEnv({
      NODE_ENV: 'production',
      PORT: '4000',
      CORS_ORIGIN: 'https://voxora.vercel.app',
      MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/voxora_prod',
      REDIS_URL: 'rediss://default:secret@upstash.example.com:6379',
      ...validAuthSecrets,
      ...validBrevoEmailConfig,
    });

    expect(prodEnv.auth.cookieSecure).toBe(true);
    expect(prodEnv.auth.cookieSameSite).toBe('none');
    expect(prodEnv.rateLimit.failMode).toBe('closed');

    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        PORT: '4000',
        CORS_ORIGIN: 'https://voxora.vercel.app',
        MONGODB_URI: 'mongodb+srv://user:pass@cluster.mongodb.net/voxora_prod',
        REDIS_URL: 'rediss://default:secret@upstash.example.com:6379',
        RATE_LIMIT_FAIL_MODE: 'memory_fallback',
        ...validAuthSecrets,
        ...validBrevoEmailConfig,
      }),
    ).toThrow(/RATE_LIMIT_FAIL_MODE/);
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

  it('requires PORT, CORS_ORIGIN, MONGODB_URI, auth secrets, and SMTP config in development', () => {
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
    expect(message).toMatch(/JWT_ACCESS_SECRET/);
    expect(message).toMatch(/SMTP_HOST/);
    expect(message).toMatch(/EMAIL_FROM_ADDRESS/);
  });

  it('requires MONGODB_URI and REDIS_URL in production', () => {
    expect(() =>
      validateEnv({
        NODE_ENV: 'production',
        PORT: '4000',
        CORS_ORIGIN: 'https://voxora.example.com',
        ...validAuthSecrets,
        ...validBrevoEmailConfig,
      }),
    ).toThrow(/MONGODB_URI.*REDIS_URL|REDIS_URL.*MONGODB_URI/);
  });

  it('rejects Gmail SMTP host, partial SMTP config, invalid SMTP port, and invalid email address without leaking SMTP_PASS', () => {
    const secretSmtpPass = 'super-secret-smtp-password-never-expose';
    let caught: unknown;

    try {
      validateEnv({
        NODE_ENV: 'test',
        PORT: '4000',
        CORS_ORIGIN: 'http://localhost:5173',
        SMTP_HOST: 'smtp.gmail.com',
        SMTP_PORT: '99999',
        SMTP_USER: 'someone@gmail.com',
        SMTP_PASS: secretSmtpPass,
        EMAIL_FROM_NAME: 'Voxora',
        EMAIL_FROM_ADDRESS: 'not-an-email',
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(EnvValidationError);
    const message = (caught as EnvValidationError).message;
    expect(message).toMatch(/SMTP_HOST/);
    expect(message).toMatch(/SMTP_PORT/);
    expect(message).toMatch(/EMAIL_FROM_ADDRESS/);
    expect(message).not.toContain(secretSmtpPass);

    expect(() =>
      validateEnv({
        NODE_ENV: 'test',
        PORT: '4000',
        CORS_ORIGIN: 'http://localhost:5173',
        SMTP_HOST: 'smtp-relay.brevo.com',
      }),
    ).toThrow(/SMTP_PORT/);
  });

  it('rejects short auth secrets and invalid URI schemes without exposing secret values', () => {
    const secretMongo = 'http://user:supersecretpassword@bad-host/db';
    const secretRedis = 'http://default:supersecretredis@bad-host:6379';
    const shortJwt = 'too-short-secret-value';

    let caught: unknown;
    try {
      validateEnv({
        NODE_ENV: 'test',
        PORT: '4000',
        CORS_ORIGIN: 'http://localhost:5173',
        MONGODB_URI: secretMongo,
        REDIS_URL: secretRedis,
        JWT_ACCESS_SECRET: shortJwt,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(EnvValidationError);
    const message = (caught as EnvValidationError).message;
    expect(message).toMatch(/MONGODB_URI/);
    expect(message).toMatch(/REDIS_URL/);
    expect(message).toMatch(/JWT_ACCESS_SECRET/);
    expect(message).not.toContain('supersecretpassword');
    expect(message).not.toContain('supersecretredis');
    expect(message).not.toContain(shortJwt);
  });
});
