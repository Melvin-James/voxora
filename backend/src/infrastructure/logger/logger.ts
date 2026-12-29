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
        'res.headers["set-cookie"]',
        '*.password',
        '*.token',
        '*.refreshToken',
      ],
      censor: '[REDACTED]',
    },
  });
}

export type AppLogger = Logger;
