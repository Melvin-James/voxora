import pino, { type DestinationStream, type Logger } from 'pino';

export interface LoggerOptions {
  appName: string;
  level: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  destination?: DestinationStream;
}

export function createLogger(options: LoggerOptions): Logger {
  const pinoOptions: pino.LoggerOptions = {
    name: options.appName,
    level: options.level,
    redact: {
      paths: [
        'apiKey',
        'brevoApiKey',
        'htmlContent',
        'textContent',
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["x-csrf-token"]',
        'req.headers["x-api-key"]',
        'req.headers["api-key"]',
        'req.body.password',
        'req.body.confirmPassword',
        'req.body.otp',
        'req.body.resetToken',
        'req.body.content',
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
        '*.apiKey',
        '*.brevoApiKey',
        '*.headers["api-key"]',
        '*.htmlContent',
        '*.textContent',
        '*.pass',
        '*.mongodbUri',
        '*.redisUrl',
        '*.content',
        '*.messageContent',
      ],
      censor: '[REDACTED]',
    },
  };

  return options.destination ? pino(pinoOptions, options.destination) : pino(pinoOptions);
}

export type AppLogger = Logger;
