import { validateEnv, type AppEnv } from '../../src/config/env.js';

export function createTestEnv(overrides: Partial<AppEnv> = {}): AppEnv {
  const base = validateEnv({
    NODE_ENV: 'test',
    APP_NAME: 'voxora-backend-test',
    HOST: '127.0.0.1',
    PORT: '4000',
    LOG_LEVEL: 'silent',
    SHUTDOWN_TIMEOUT_MS: '5000',
    TRUST_PROXY: 'false',
    CORS_ORIGIN: 'http://localhost:5173',
  });

  return {
    ...base,
    ...overrides,
    auth: {
      ...base.auth,
      ...overrides.auth,
    },
    rateLimit: {
      ...base.rateLimit,
      ...overrides.rateLimit,
    },
  };
}
