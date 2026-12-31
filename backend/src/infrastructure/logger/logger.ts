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
        'req.body.password',
        'req.body.confirmPassword',
        'req.body.otp',
        'req.body.resetToken',
        'res.headers["set-cookie"]',
        '*.password',
        '*.confirmPassword',
        '*.passwordHash',
        '*.otp',
        '*.otpCode',
        '*.otpHash',
        '*.resetToken',
        '*.resetTokenHash',
        '*.token',
        '*.accessToken',
        '*.refreshToken',
        '*.refreshTokenHash',
        '*.csrfToken',
        '*.secret',
        '*.smtpPass',
        '*.pass',
        '*.mongodbUri',
        '*.redisUrl',
      ],
      censor: '[REDACTED]',
    },
  });
}

export type AppLogger = Logger;
