import { z } from 'zod';

const TEST_ONLY_JWT_SECRET = 'test-only-jwt-access-secret-minimum-32-chars';
const TEST_ONLY_REFRESH_SECRET = 'test-only-refresh-hmac-secret-minimum-32-ch';
const TEST_ONLY_OTP_SECRET = 'test-only-otp-hmac-secret-minimum-32-chars-key';
const TEST_ONLY_CSRF_SECRET = 'test-only-csrf-hmac-secret-minimum-32-chars-key';

const optionalNonEmptyString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().min(1).optional(),
);

function createPositiveIntSchema(name: string, min: number, max: number, defaultValue?: number) {
  return z
    .unknown()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value === null || String(value).trim() === '') {
        if (defaultValue !== undefined) {
          return defaultValue;
        }
        ctx.addIssue({ code: 'custom', message: `${name} is required` });
        return z.NEVER;
      }

      const parsed = Number(String(value).trim());
      if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
        ctx.addIssue({
          code: 'custom',
          message: `${name} must be an integer between ${min} and ${max}`,
        });
        return z.NEVER;
      }

      return parsed;
    });
}

const optionalPortSchema = z
  .unknown()
  .optional()
  .transform((value, ctx) => {
    if (value === undefined || value === null || String(value).trim() === '') {
      return undefined;
    }

    const parsed = Number(String(value).trim());
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
      ctx.addIssue({
        code: 'custom',
        message: 'SMTP_PORT must be an integer between 1 and 65535',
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

const optionalSecretSchema = (name: string) =>
  z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().min(32, `${name} must be at least 32 characters`).optional(),
  );

const smtpHostSchema = optionalNonEmptyString.refine((host) => {
  if (!host) {
    return true;
  }
  const normalized = host.toLowerCase();
  return !normalized.includes('gmail.com') && !normalized.includes('googlemail.com');
}, 'SMTP_HOST must not use Gmail SMTP; use Brevo SMTP relay (smtp-relay.brevo.com)');

const emailFromAddressSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().email('EMAIL_FROM_ADDRESS must be a valid email address').optional(),
);

const optionalCookieSameSiteSchema = z.preprocess(
  (value) =>
    typeof value === 'string' && value.trim() === ''
      ? undefined
      : value?.toString().trim().toLowerCase(),
  z.enum(['lax', 'none', 'strict']).optional(),
);

const rateLimitFailModeSchema = z.preprocess(
  (value) =>
    typeof value === 'string' && value.trim() === ''
      ? undefined
      : value?.toString().trim().toLowerCase(),
  z.enum(['closed', 'memory_fallback']).default('closed'),
);

const rawEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_NAME: z.string().trim().min(1).default('voxora-backend'),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: createPositiveIntSchema('PORT', 1, 65535),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  SHUTDOWN_TIMEOUT_MS: createPositiveIntSchema('SHUTDOWN_TIMEOUT_MS', 500, 60000, 10000),
  TRUST_PROXY: trustProxySchema,
  CORS_ORIGIN: corsOriginsSchema,
  MONGODB_URI: mongoUriSchema,
  REDIS_URL: redisUrlSchema,

  JWT_ACCESS_SECRET: optionalSecretSchema('JWT_ACCESS_SECRET'),
  JWT_ACCESS_TTL_SECONDS: createPositiveIntSchema('JWT_ACCESS_TTL_SECONDS', 60, 3600, 900),
  JWT_ISSUER: z.string().trim().min(1).default('voxora-api'),
  JWT_AUDIENCE: z.string().trim().min(1).default('voxora-client'),

  REFRESH_TOKEN_HMAC_SECRET: optionalSecretSchema('REFRESH_TOKEN_HMAC_SECRET'),
  REFRESH_TOKEN_TTL_SECONDS: createPositiveIntSchema(
    'REFRESH_TOKEN_TTL_SECONDS',
    300,
    2592000,
    604800,
  ),

  OTP_HMAC_SECRET: optionalSecretSchema('OTP_HMAC_SECRET'),
  OTP_TTL_SECONDS: createPositiveIntSchema('OTP_TTL_SECONDS', 60, 3600, 600),
  OTP_MAX_ATTEMPTS: createPositiveIntSchema('OTP_MAX_ATTEMPTS', 1, 20, 5),
  OTP_RESEND_COOLDOWN_SECONDS: createPositiveIntSchema('OTP_RESEND_COOLDOWN_SECONDS', 10, 600, 60),
  OTP_MAX_RESENDS: createPositiveIntSchema('OTP_MAX_RESENDS', 1, 20, 5),

  CSRF_HMAC_SECRET: optionalSecretSchema('CSRF_HMAC_SECRET'),
  COOKIE_SAME_SITE: optionalCookieSameSiteSchema,
  COOKIE_DOMAIN: optionalNonEmptyString,

  SMTP_HOST: smtpHostSchema,
  SMTP_PORT: optionalPortSchema,
  SMTP_USER: optionalNonEmptyString,
  SMTP_PASS: optionalNonEmptyString,
  EMAIL_FROM_NAME: optionalNonEmptyString,
  EMAIL_FROM_ADDRESS: emailFromAddressSchema,
  SMTP_CONNECTION_TIMEOUT_MS: createPositiveIntSchema(
    'SMTP_CONNECTION_TIMEOUT_MS',
    1000,
    60000,
    10000,
  ),
  SMTP_SOCKET_TIMEOUT_MS: createPositiveIntSchema('SMTP_SOCKET_TIMEOUT_MS', 1000, 60000, 15000),

  RATE_LIMIT_FAIL_MODE: rateLimitFailModeSchema,
  RATE_LIMIT_REGISTER_IP_MAX: createPositiveIntSchema('RATE_LIMIT_REGISTER_IP_MAX', 1, 1000, 5),
  RATE_LIMIT_REGISTER_IP_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_REGISTER_IP_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_REGISTER_EMAIL_MAX: createPositiveIntSchema(
    'RATE_LIMIT_REGISTER_EMAIL_MAX',
    1,
    1000,
    3,
  ),
  RATE_LIMIT_REGISTER_EMAIL_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_REGISTER_EMAIL_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_LOGIN_IP_MAX: createPositiveIntSchema('RATE_LIMIT_LOGIN_IP_MAX', 1, 1000, 10),
  RATE_LIMIT_LOGIN_IP_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_LOGIN_IP_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_LOGIN_EMAIL_MAX: createPositiveIntSchema('RATE_LIMIT_LOGIN_EMAIL_MAX', 1, 1000, 5),
  RATE_LIMIT_LOGIN_EMAIL_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_LOGIN_EMAIL_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_VERIFY_OTP_IP_MAX: createPositiveIntSchema(
    'RATE_LIMIT_VERIFY_OTP_IP_MAX',
    1,
    1000,
    20,
  ),
  RATE_LIMIT_VERIFY_OTP_IP_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_VERIFY_OTP_IP_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_VERIFY_OTP_EMAIL_MAX: createPositiveIntSchema(
    'RATE_LIMIT_VERIFY_OTP_EMAIL_MAX',
    1,
    1000,
    10,
  ),
  RATE_LIMIT_VERIFY_OTP_EMAIL_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_VERIFY_OTP_EMAIL_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_RESEND_OTP_IP_MAX: createPositiveIntSchema('RATE_LIMIT_RESEND_OTP_IP_MAX', 1, 1000, 5),
  RATE_LIMIT_RESEND_OTP_IP_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_RESEND_OTP_IP_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_RESEND_OTP_EMAIL_MAX: createPositiveIntSchema(
    'RATE_LIMIT_RESEND_OTP_EMAIL_MAX',
    1,
    1000,
    3,
  ),
  RATE_LIMIT_RESEND_OTP_EMAIL_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_RESEND_OTP_EMAIL_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_REFRESH_IP_MAX: createPositiveIntSchema('RATE_LIMIT_REFRESH_IP_MAX', 1, 1000, 30),
  RATE_LIMIT_REFRESH_IP_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_REFRESH_IP_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_SENSITIVE_AUTH_MAX: createPositiveIntSchema(
    'RATE_LIMIT_SENSITIVE_AUTH_MAX',
    1,
    1000,
    30,
  ),
  RATE_LIMIT_SENSITIVE_AUTH_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_SENSITIVE_AUTH_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_SOCKET_HANDSHAKE_IP_MAX: createPositiveIntSchema(
    'RATE_LIMIT_SOCKET_HANDSHAKE_IP_MAX',
    1,
    1000,
    20,
  ),
  RATE_LIMIT_SOCKET_HANDSHAKE_IP_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_SOCKET_HANDSHAKE_IP_WINDOW_SECONDS',
    1,
    3600,
    60,
  ),
  RATE_LIMIT_SOCKET_USER_EVENT_MAX: createPositiveIntSchema(
    'RATE_LIMIT_SOCKET_USER_EVENT_MAX',
    1,
    10000,
    60,
  ),
  RATE_LIMIT_SOCKET_USER_EVENT_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_SOCKET_USER_EVENT_WINDOW_SECONDS',
    1,
    3600,
    10,
  ),
  RATE_LIMIT_SOCKET_CONNECTION_EVENT_MAX: createPositiveIntSchema(
    'RATE_LIMIT_SOCKET_CONNECTION_EVENT_MAX',
    1,
    10000,
    30,
  ),
  RATE_LIMIT_SOCKET_CONNECTION_EVENT_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_SOCKET_CONNECTION_EVENT_WINDOW_SECONDS',
    1,
    3600,
    10,
  ),
  RATE_LIMIT_ROOM_CREATE_IP_MAX: createPositiveIntSchema(
    'RATE_LIMIT_ROOM_CREATE_IP_MAX',
    1,
    1000,
    20,
  ),
  RATE_LIMIT_ROOM_CREATE_IP_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_ROOM_CREATE_IP_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_ROOM_CREATE_USER_MAX: createPositiveIntSchema(
    'RATE_LIMIT_ROOM_CREATE_USER_MAX',
    1,
    1000,
    10,
  ),
  RATE_LIMIT_ROOM_CREATE_USER_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_ROOM_CREATE_USER_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_ROOM_JOIN_IP_MAX: createPositiveIntSchema('RATE_LIMIT_ROOM_JOIN_IP_MAX', 1, 1000, 20),
  RATE_LIMIT_ROOM_JOIN_IP_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_ROOM_JOIN_IP_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_ROOM_JOIN_USER_MAX: createPositiveIntSchema(
    'RATE_LIMIT_ROOM_JOIN_USER_MAX',
    1,
    1000,
    15,
  ),
  RATE_LIMIT_ROOM_JOIN_USER_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_ROOM_JOIN_USER_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_POLL_CREATE_IP_MAX: createPositiveIntSchema(
    'RATE_LIMIT_POLL_CREATE_IP_MAX',
    1,
    1000,
    30,
  ),
  RATE_LIMIT_POLL_CREATE_IP_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_POLL_CREATE_IP_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_POLL_CREATE_USER_MAX: createPositiveIntSchema(
    'RATE_LIMIT_POLL_CREATE_USER_MAX',
    1,
    1000,
    20,
  ),
  RATE_LIMIT_POLL_CREATE_USER_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_POLL_CREATE_USER_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_POLL_MUTATION_USER_MAX: createPositiveIntSchema(
    'RATE_LIMIT_POLL_MUTATION_USER_MAX',
    1,
    1000,
    40,
  ),
  RATE_LIMIT_POLL_MUTATION_USER_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_POLL_MUTATION_USER_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_VOTE_SUBMIT_IP_MAX: createPositiveIntSchema(
    'RATE_LIMIT_VOTE_SUBMIT_IP_MAX',
    1,
    5000,
    120,
  ),
  RATE_LIMIT_VOTE_SUBMIT_IP_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_VOTE_SUBMIT_IP_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_VOTE_SUBMIT_USER_MAX: createPositiveIntSchema(
    'RATE_LIMIT_VOTE_SUBMIT_USER_MAX',
    1,
    5000,
    60,
  ),
  RATE_LIMIT_VOTE_SUBMIT_USER_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_VOTE_SUBMIT_USER_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_POLL_RESULTS_IP_MAX: createPositiveIntSchema(
    'RATE_LIMIT_POLL_RESULTS_IP_MAX',
    1,
    5000,
    300,
  ),
  RATE_LIMIT_POLL_RESULTS_IP_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_POLL_RESULTS_IP_WINDOW_SECONDS',
    1,
    86400,
    900,
  ),
  RATE_LIMIT_CHAT_SEND_IP_MAX: createPositiveIntSchema('RATE_LIMIT_CHAT_SEND_IP_MAX', 1, 5000, 60),
  RATE_LIMIT_CHAT_SEND_IP_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_CHAT_SEND_IP_WINDOW_SECONDS',
    1,
    86400,
    60,
  ),
  RATE_LIMIT_CHAT_SEND_USER_MAX: createPositiveIntSchema(
    'RATE_LIMIT_CHAT_SEND_USER_MAX',
    1,
    5000,
    30,
  ),
  RATE_LIMIT_CHAT_SEND_USER_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_CHAT_SEND_USER_WINDOW_SECONDS',
    1,
    86400,
    60,
  ),
  RATE_LIMIT_CHAT_READ_IP_MAX: createPositiveIntSchema('RATE_LIMIT_CHAT_READ_IP_MAX', 1, 5000, 120),
  RATE_LIMIT_CHAT_READ_IP_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_CHAT_READ_IP_WINDOW_SECONDS',
    1,
    86400,
    60,
  ),
  RATE_LIMIT_CHAT_MUTATION_USER_MAX: createPositiveIntSchema(
    'RATE_LIMIT_CHAT_MUTATION_USER_MAX',
    1,
    5000,
    30,
  ),
  RATE_LIMIT_CHAT_MUTATION_USER_WINDOW_SECONDS: createPositiveIntSchema(
    'RATE_LIMIT_CHAT_MUTATION_USER_WINDOW_SECONDS',
    1,
    86400,
    60,
  ),
});

const EMAIL_REQUIRED_KEYS = [
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASS',
  'EMAIL_FROM_NAME',
  'EMAIL_FROM_ADDRESS',
] as const;

const AUTH_SECRET_KEYS = [
  'JWT_ACCESS_SECRET',
  'REFRESH_TOKEN_HMAC_SECRET',
  'OTP_HMAC_SECRET',
  'CSRF_HMAC_SECRET',
] as const;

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

  if (rawNodeEnv === 'development' || rawNodeEnv === 'production') {
    for (const key of AUTH_SECRET_KEYS) {
      if (!hasNonEmptyValue(rawEnv[key])) {
        issues.push({
          variable: key,
          message: `${key} is required when NODE_ENV is development or production`,
        });
      }
    }

    for (const key of EMAIL_REQUIRED_KEYS) {
      if (!hasNonEmptyValue(rawEnv[key])) {
        issues.push({
          variable: key,
          message: `${key} is required when NODE_ENV is development or production`,
        });
      }
    }
  } else {
    const providedEmailKeys = EMAIL_REQUIRED_KEYS.filter((key) => hasNonEmptyValue(rawEnv[key]));
    if (providedEmailKeys.length > 0 && providedEmailKeys.length < EMAIL_REQUIRED_KEYS.length) {
      for (const key of EMAIL_REQUIRED_KEYS) {
        if (!hasNonEmptyValue(rawEnv[key])) {
          issues.push({
            variable: key,
            message: `${key} is required when partial SMTP email configuration is provided`,
          });
        }
      }
    }
  }

  if (
    rawNodeEnv === 'production' &&
    rawEnv.RATE_LIMIT_FAIL_MODE?.trim().toLowerCase() === 'memory_fallback'
  ) {
    issues.push({
      variable: 'RATE_LIMIT_FAIL_MODE',
      message: 'RATE_LIMIT_FAIL_MODE cannot be set to memory_fallback in production',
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

export interface EmailEnvConfig {
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  fromName: string;
  fromAddress: string;
  connectionTimeoutMs: number;
  socketTimeoutMs: number;
}

export interface RateLimitRuleConfig {
  max: number;
  windowSeconds: number;
}

export interface RateLimitEnvConfig {
  failMode: 'closed' | 'memory_fallback';
  registerIp: RateLimitRuleConfig;
  registerEmail: RateLimitRuleConfig;
  loginIp: RateLimitRuleConfig;
  loginEmail: RateLimitRuleConfig;
  verifyOtpIp: RateLimitRuleConfig;
  verifyOtpEmail: RateLimitRuleConfig;
  resendOtpIp: RateLimitRuleConfig;
  resendOtpEmail: RateLimitRuleConfig;
  refreshIp: RateLimitRuleConfig;
  sensitiveAuth: RateLimitRuleConfig;
  socketHandshakeIp: RateLimitRuleConfig;
  socketUserEvent: RateLimitRuleConfig;
  socketConnectionEvent: RateLimitRuleConfig;
  roomCreateIp: RateLimitRuleConfig;
  roomCreateUser: RateLimitRuleConfig;
  roomJoinIp: RateLimitRuleConfig;
  roomJoinUser: RateLimitRuleConfig;
  pollCreateIp: RateLimitRuleConfig;
  pollCreateUser: RateLimitRuleConfig;
  pollMutationUser: RateLimitRuleConfig;
  voteSubmitIp: RateLimitRuleConfig;
  voteSubmitUser: RateLimitRuleConfig;
  pollResultsIp: RateLimitRuleConfig;
  chatSendIp: RateLimitRuleConfig;
  chatSendUser: RateLimitRuleConfig;
  chatReadIp: RateLimitRuleConfig;
  chatMutationUser: RateLimitRuleConfig;
}

export interface AuthEnvConfig {
  jwtAccessSecret: string;
  jwtAccessTtlSeconds: number;
  jwtIssuer: string;
  jwtAudience: string;
  refreshTokenHmacSecret: string;
  refreshTokenTtlSeconds: number;
  otpHmacSecret: string;
  otpTtlSeconds: number;
  otpMaxAttempts: number;
  otpResendCooldownSeconds: number;
  otpMaxResends: number;
  passwordResetGrantTtlSeconds: number;
  csrfHmacSecret: string;
  cookieSameSite: 'lax' | 'none' | 'strict';
  cookieSecure: boolean;
  cookieDomain?: string;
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
  auth: AuthEnvConfig;
  email?: EmailEnvConfig;
  rateLimit: RateLimitEnvConfig;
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
  const isProd = parsed.NODE_ENV === 'production';

  const hasAllEmailConfig =
    parsed.SMTP_HOST &&
    parsed.SMTP_PORT !== undefined &&
    parsed.SMTP_USER &&
    parsed.SMTP_PASS &&
    parsed.EMAIL_FROM_NAME &&
    parsed.EMAIL_FROM_ADDRESS;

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
    auth: {
      jwtAccessSecret: parsed.JWT_ACCESS_SECRET ?? TEST_ONLY_JWT_SECRET,
      jwtAccessTtlSeconds: parsed.JWT_ACCESS_TTL_SECONDS,
      jwtIssuer: parsed.JWT_ISSUER,
      jwtAudience: parsed.JWT_AUDIENCE,
      refreshTokenHmacSecret: parsed.REFRESH_TOKEN_HMAC_SECRET ?? TEST_ONLY_REFRESH_SECRET,
      refreshTokenTtlSeconds: parsed.REFRESH_TOKEN_TTL_SECONDS,
      otpHmacSecret: parsed.OTP_HMAC_SECRET ?? TEST_ONLY_OTP_SECRET,
      otpTtlSeconds: parsed.OTP_TTL_SECONDS,
      otpMaxAttempts: parsed.OTP_MAX_ATTEMPTS,
      otpResendCooldownSeconds: parsed.OTP_RESEND_COOLDOWN_SECONDS,
      otpMaxResends: parsed.OTP_MAX_RESENDS,
      passwordResetGrantTtlSeconds: 300,
      csrfHmacSecret: parsed.CSRF_HMAC_SECRET ?? TEST_ONLY_CSRF_SECRET,
      cookieSameSite: parsed.COOKIE_SAME_SITE ?? (isProd ? 'none' : 'lax'),
      cookieSecure: isProd,
      ...(parsed.COOKIE_DOMAIN ? { cookieDomain: parsed.COOKIE_DOMAIN } : {}),
    },
    ...(hasAllEmailConfig
      ? {
          email: {
            smtpHost: parsed.SMTP_HOST!,
            smtpPort: parsed.SMTP_PORT!,
            smtpUser: parsed.SMTP_USER!,
            smtpPass: parsed.SMTP_PASS!,
            fromName: parsed.EMAIL_FROM_NAME!,
            fromAddress: parsed.EMAIL_FROM_ADDRESS!,
            connectionTimeoutMs: parsed.SMTP_CONNECTION_TIMEOUT_MS,
            socketTimeoutMs: parsed.SMTP_SOCKET_TIMEOUT_MS,
          },
        }
      : {}),
    rateLimit: {
      failMode: parsed.RATE_LIMIT_FAIL_MODE,
      registerIp: {
        max: parsed.RATE_LIMIT_REGISTER_IP_MAX,
        windowSeconds: parsed.RATE_LIMIT_REGISTER_IP_WINDOW_SECONDS,
      },
      registerEmail: {
        max: parsed.RATE_LIMIT_REGISTER_EMAIL_MAX,
        windowSeconds: parsed.RATE_LIMIT_REGISTER_EMAIL_WINDOW_SECONDS,
      },
      loginIp: {
        max: parsed.RATE_LIMIT_LOGIN_IP_MAX,
        windowSeconds: parsed.RATE_LIMIT_LOGIN_IP_WINDOW_SECONDS,
      },
      loginEmail: {
        max: parsed.RATE_LIMIT_LOGIN_EMAIL_MAX,
        windowSeconds: parsed.RATE_LIMIT_LOGIN_EMAIL_WINDOW_SECONDS,
      },
      verifyOtpIp: {
        max: parsed.RATE_LIMIT_VERIFY_OTP_IP_MAX,
        windowSeconds: parsed.RATE_LIMIT_VERIFY_OTP_IP_WINDOW_SECONDS,
      },
      verifyOtpEmail: {
        max: parsed.RATE_LIMIT_VERIFY_OTP_EMAIL_MAX,
        windowSeconds: parsed.RATE_LIMIT_VERIFY_OTP_EMAIL_WINDOW_SECONDS,
      },
      resendOtpIp: {
        max: parsed.RATE_LIMIT_RESEND_OTP_IP_MAX,
        windowSeconds: parsed.RATE_LIMIT_RESEND_OTP_IP_WINDOW_SECONDS,
      },
      resendOtpEmail: {
        max: parsed.RATE_LIMIT_RESEND_OTP_EMAIL_MAX,
        windowSeconds: parsed.RATE_LIMIT_RESEND_OTP_EMAIL_WINDOW_SECONDS,
      },
      refreshIp: {
        max: parsed.RATE_LIMIT_REFRESH_IP_MAX,
        windowSeconds: parsed.RATE_LIMIT_REFRESH_IP_WINDOW_SECONDS,
      },
      sensitiveAuth: {
        max: parsed.RATE_LIMIT_SENSITIVE_AUTH_MAX,
        windowSeconds: parsed.RATE_LIMIT_SENSITIVE_AUTH_WINDOW_SECONDS,
      },
      socketHandshakeIp: {
        max: parsed.RATE_LIMIT_SOCKET_HANDSHAKE_IP_MAX,
        windowSeconds: parsed.RATE_LIMIT_SOCKET_HANDSHAKE_IP_WINDOW_SECONDS,
      },
      socketUserEvent: {
        max: parsed.RATE_LIMIT_SOCKET_USER_EVENT_MAX,
        windowSeconds: parsed.RATE_LIMIT_SOCKET_USER_EVENT_WINDOW_SECONDS,
      },
      socketConnectionEvent: {
        max: parsed.RATE_LIMIT_SOCKET_CONNECTION_EVENT_MAX,
        windowSeconds: parsed.RATE_LIMIT_SOCKET_CONNECTION_EVENT_WINDOW_SECONDS,
      },
      roomCreateIp: {
        max: parsed.RATE_LIMIT_ROOM_CREATE_IP_MAX,
        windowSeconds: parsed.RATE_LIMIT_ROOM_CREATE_IP_WINDOW_SECONDS,
      },
      roomCreateUser: {
        max: parsed.RATE_LIMIT_ROOM_CREATE_USER_MAX,
        windowSeconds: parsed.RATE_LIMIT_ROOM_CREATE_USER_WINDOW_SECONDS,
      },
      roomJoinIp: {
        max: parsed.RATE_LIMIT_ROOM_JOIN_IP_MAX,
        windowSeconds: parsed.RATE_LIMIT_ROOM_JOIN_IP_WINDOW_SECONDS,
      },
      roomJoinUser: {
        max: parsed.RATE_LIMIT_ROOM_JOIN_USER_MAX,
        windowSeconds: parsed.RATE_LIMIT_ROOM_JOIN_USER_WINDOW_SECONDS,
      },
      pollCreateIp: {
        max: parsed.RATE_LIMIT_POLL_CREATE_IP_MAX,
        windowSeconds: parsed.RATE_LIMIT_POLL_CREATE_IP_WINDOW_SECONDS,
      },
      pollCreateUser: {
        max: parsed.RATE_LIMIT_POLL_CREATE_USER_MAX,
        windowSeconds: parsed.RATE_LIMIT_POLL_CREATE_USER_WINDOW_SECONDS,
      },
      pollMutationUser: {
        max: parsed.RATE_LIMIT_POLL_MUTATION_USER_MAX,
        windowSeconds: parsed.RATE_LIMIT_POLL_MUTATION_USER_WINDOW_SECONDS,
      },
      voteSubmitIp: {
        max: parsed.RATE_LIMIT_VOTE_SUBMIT_IP_MAX,
        windowSeconds: parsed.RATE_LIMIT_VOTE_SUBMIT_IP_WINDOW_SECONDS,
      },
      voteSubmitUser: {
        max: parsed.RATE_LIMIT_VOTE_SUBMIT_USER_MAX,
        windowSeconds: parsed.RATE_LIMIT_VOTE_SUBMIT_USER_WINDOW_SECONDS,
      },
      pollResultsIp: {
        max: parsed.RATE_LIMIT_POLL_RESULTS_IP_MAX,
        windowSeconds: parsed.RATE_LIMIT_POLL_RESULTS_IP_WINDOW_SECONDS,
      },
      chatSendIp: {
        max: parsed.RATE_LIMIT_CHAT_SEND_IP_MAX,
        windowSeconds: parsed.RATE_LIMIT_CHAT_SEND_IP_WINDOW_SECONDS,
      },
      chatSendUser: {
        max: parsed.RATE_LIMIT_CHAT_SEND_USER_MAX,
        windowSeconds: parsed.RATE_LIMIT_CHAT_SEND_USER_WINDOW_SECONDS,
      },
      chatReadIp: {
        max: parsed.RATE_LIMIT_CHAT_READ_IP_MAX,
        windowSeconds: parsed.RATE_LIMIT_CHAT_READ_IP_WINDOW_SECONDS,
      },
      chatMutationUser: {
        max: parsed.RATE_LIMIT_CHAT_MUTATION_USER_MAX,
        windowSeconds: parsed.RATE_LIMIT_CHAT_MUTATION_USER_WINDOW_SECONDS,
      },
    },
  };
}
