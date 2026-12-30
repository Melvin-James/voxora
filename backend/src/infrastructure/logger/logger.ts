import pino, { type Logger } from 'pino';

export interface LoggerOptions {
  appName: string;
  level: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
}

export function createLogger(options: LoggerOptions): Logger {
  return pino({
    name: options.appName,
    level: options.level,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-csrf-token"]',
        'req.headers["x-api-key"]',
        'res.headers["set-cookie"]',
        '*.password',
        '*.passwordHash',
        '*.token',
        '*.accessToken',
        '*.refreshToken',
        '*.refreshTokenHash',
        '*.secret',
        '*.mongodbUri',
        '*.redisUrl',
      ],
      censor: '[REDACTED]',
    },
  });
}

export type AppLogger = Logger;
