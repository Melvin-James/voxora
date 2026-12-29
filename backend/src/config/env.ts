import { z } from 'zod';

const optionalNonEmptyString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().min(1).optional(),
);

const corsOriginsSchema = z
  .string()
  .trim()
  .min(1, 'CORS_ORIGIN is required')
  .transform((raw) =>
    raw
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  )
  .refine((origins) => origins.length > 0, 'CORS_ORIGIN must include at least one origin')
  .refine(
    (origins) =>
      origins.every((origin) => {
        if (origin === '*') {
          return false;
        }
        try {
          const parsed = new URL(origin);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      }),
    'CORS_ORIGIN entries must be valid http/https origins and must not use wildcard "*"',
  );

const rawEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    APP_NAME: z.string().trim().min(1).default('voxora-backend'),
    HOST: z.string().trim().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65535),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(10000),
    CORS_ORIGIN: corsOriginsSchema,
    MONGODB_URI: optionalNonEmptyString,
    REDIS_URL: optionalNonEmptyString,
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production') {
      if (!env.MONGODB_URI) {
        ctx.addIssue({
          code: 'custom',
          path: ['MONGODB_URI'],
          message: 'MONGODB_URI is required in production',
        });
      }
      if (!env.REDIS_URL) {
        ctx.addIssue({
          code: 'custom',
          path: ['REDIS_URL'],
          message: 'REDIS_URL is required in production',
        });
      }
    }
  });

export interface AppEnv {
  nodeEnv: 'development' | 'test' | 'production';
  appName: string;
  host: string;
  port: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  shutdownTimeoutMs: number;
  corsOrigins: string[];
  mongodbUri?: string;
  redisUrl?: string;
}

export function validateEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const parsed = rawEnvSchema.parse(rawEnv);

  return {
    nodeEnv: parsed.NODE_ENV,
    appName: parsed.APP_NAME,
    host: parsed.HOST,
    port: parsed.PORT,
    logLevel: parsed.LOG_LEVEL,
    shutdownTimeoutMs: parsed.SHUTDOWN_TIMEOUT_MS,
    corsOrigins: parsed.CORS_ORIGIN,
    mongodbUri: parsed.MONGODB_URI,
    redisUrl: parsed.REDIS_URL,
  };
}
