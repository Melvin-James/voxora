import { z } from 'zod';

const optionalNonEmptyString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().min(1).optional(),
);

const portSchema = z
  .unknown()
  .optional()
  .transform((value, ctx) => {
    if (value === undefined || value === null || String(value).trim() === '') {
      ctx.addIssue({ code: 'custom', message: 'PORT is required' });
      return z.NEVER;
    }

    const parsed = Number(String(value).trim());
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      ctx.addIssue({
        code: 'custom',
        message: 'PORT must be an integer between 1 and 65535',
      });
      return z.NEVER;
    }

    return parsed;
  });

const trustProxySchema = z
  .unknown()
  .optional()
  .transform((value, ctx): boolean | number => {
    if (value === undefined || value === null || String(value).trim() === '') {
      return false;
    }

    const normalized = String(value).trim().toLowerCase();
    if (normalized === 'true') {
      return true;
    }
    if (normalized === 'false') {
      return false;
    }

    const hops = Number(normalized);
    if (Number.isInteger(hops) && hops >= 0) {
      return hops;
    }

    ctx.addIssue({
      code: 'custom',
      message: 'TRUST_PROXY must be "true", "false", or a non-negative integer',
    });
    return z.NEVER;
  });

const corsOriginsSchema = z
  .string({ error: 'CORS_ORIGIN is required' })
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

const mongoUriSchema = optionalNonEmptyString.refine(
  (uri) => !uri || uri.startsWith('mongodb://') || uri.startsWith('mongodb+srv://'),
  'MONGODB_URI must use the mongodb:// or mongodb+srv:// scheme',
);

const redisUrlSchema = optionalNonEmptyString.refine(
  (url) => !url || url.startsWith('redis://') || url.startsWith('rediss://'),
  'REDIS_URL must use the redis:// or rediss:// scheme',
);

const rawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_NAME: z.string().trim().min(1).default('voxora-backend'),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: portSchema,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(10000),
  TRUST_PROXY: trustProxySchema,
  CORS_ORIGIN: corsOriginsSchema,
  MONGODB_URI: mongoUriSchema,
  REDIS_URL: redisUrlSchema,
});

function hasNonEmptyValue(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

function collectConditionalEnvIssues(
  rawEnv: Record<string, string | undefined>,
): EnvValidationIssue[] {
  const issues: EnvValidationIssue[] = [];
  const rawNodeEnv = rawEnv.NODE_ENV?.trim() || 'development';

  if (
    (rawNodeEnv === 'development' || rawNodeEnv === 'production') &&
    !hasNonEmptyValue(rawEnv.MONGODB_URI)
  ) {
    issues.push({
      variable: 'MONGODB_URI',
      message: 'MONGODB_URI is required when NODE_ENV is development or production',
    });
  }

  if (rawNodeEnv === 'production' && !hasNonEmptyValue(rawEnv.REDIS_URL)) {
    issues.push({
      variable: 'REDIS_URL',
      message: 'REDIS_URL is required in production',
    });
  }

  return issues;
}

export interface EnvValidationIssue {
  variable: string;
  message: string;
}

/**
 * Reports missing or invalid environment variables without exposing secret values.
 */
export class EnvValidationError extends Error {
  public readonly issues: ReadonlyArray<EnvValidationIssue>;

  constructor(issues: ReadonlyArray<EnvValidationIssue>) {
    const formatted = issues.map((issue) => `${issue.variable}: ${issue.message}`).join('; ');
    super(`Invalid environment configuration: ${formatted}`);
    this.name = 'EnvValidationError';
    this.issues = issues;
  }
}

export interface AppEnv {
  nodeEnv: 'development' | 'test' | 'production';
  appName: string;
  host: string;
  port: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  shutdownTimeoutMs: number;
  trustProxy: boolean | number;
  corsOrigins: string[];
  mongodbUri?: string;
  redisUrl?: string;
}

export function validateEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const result = rawEnvSchema.safeParse(rawEnv);
  const conditionalIssues = collectConditionalEnvIssues(rawEnv);

  if (!result.success || conditionalIssues.length > 0) {
    const schemaIssues: EnvValidationIssue[] = result.success
      ? []
      : result.error.issues.map((issue) => ({
          variable: issue.path.length > 0 ? issue.path.join('.') : 'ENV',
          message: issue.message,
        }));

    throw new EnvValidationError([...schemaIssues, ...conditionalIssues]);
  }

  const parsed = result.data;

  return {
    nodeEnv: parsed.NODE_ENV,
    appName: parsed.APP_NAME,
    host: parsed.HOST,
    port: parsed.PORT,
    logLevel: parsed.LOG_LEVEL,
    shutdownTimeoutMs: parsed.SHUTDOWN_TIMEOUT_MS,
    trustProxy: parsed.TRUST_PROXY,
    corsOrigins: parsed.CORS_ORIGIN,
    mongodbUri: parsed.MONGODB_URI,
    redisUrl: parsed.REDIS_URL,
  };
}
