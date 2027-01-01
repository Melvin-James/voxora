import type { DestinationStream } from 'pino';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/infrastructure/logger/logger.js';

describe('Pino Logger Redaction', () => {
  it('redacts top-level and nested sensitive email/API fields while preserving diagnostic fields', () => {
    const chunks: string[] = [];
    const destination: DestinationStream = {
      write(chunk: string) {
        chunks.push(chunk);
      },
    };

    const logger = createLogger({
      appName: 'voxora-logger-test',
      level: 'info',
      destination,
    });

    const topApiKey = 'xkeysib-top-level-secret-key';
    const topBrevoKey = 'xkeysib-top-level-brevo-key';
    const topHtml = '<p>Top secret OTP 123456</p>';
    const topText = 'Top secret OTP 123456';

    const nestedApiKey = 'xkeysib-nested-secret-key';
    const nestedBrevoKey = 'xkeysib-nested-brevo-key';
    const nestedHeaderKey = 'xkeysib-nested-header-key';
    const reqHeaderKey = 'xkeysib-req-header-key';
    const nestedHtml = '<p>Nested OTP 654321</p>';
    const nestedText = 'Nested OTP 654321';

    logger.info(
      {
        provider: 'brevo-http',
        purpose: 'registration',
        apiKey: topApiKey,
        brevoApiKey: topBrevoKey,
        htmlContent: topHtml,
        textContent: topText,
        nested: {
          apiKey: nestedApiKey,
          brevoApiKey: nestedBrevoKey,
          htmlContent: nestedHtml,
          textContent: nestedText,
          headers: {
            'api-key': nestedHeaderKey,
          },
        },
        req: {
          headers: {
            'api-key': reqHeaderKey,
            authorization: 'Bearer top-secret-jwt',
          },
        },
      },
      'Redaction verification entry',
    );

    expect(chunks).toHaveLength(1);
    const rawLine = chunks[0]!;

    expect(rawLine).not.toContain(topApiKey);
    expect(rawLine).not.toContain(topBrevoKey);
    expect(rawLine).not.toContain(topHtml);
    expect(rawLine).not.toContain(topText);
    expect(rawLine).not.toContain(nestedApiKey);
    expect(rawLine).not.toContain(nestedBrevoKey);
    expect(rawLine).not.toContain(nestedHeaderKey);
    expect(rawLine).not.toContain(reqHeaderKey);
    expect(rawLine).not.toContain(nestedHtml);
    expect(rawLine).not.toContain(nestedText);
    expect(rawLine).not.toContain('Bearer top-secret-jwt');

    const parsed = JSON.parse(rawLine) as {
      provider: string;
      purpose: string;
      apiKey: string;
      brevoApiKey: string;
      htmlContent: string;
      textContent: string;
      nested: {
        apiKey: string;
        brevoApiKey: string;
        htmlContent: string;
        textContent: string;
        headers: Record<string, string>;
      };
      req: {
        headers: Record<string, string>;
      };
    };

    expect(parsed.provider).toBe('brevo-http');
    expect(parsed.purpose).toBe('registration');

    expect(parsed.apiKey).toBe('[REDACTED]');
    expect(parsed.brevoApiKey).toBe('[REDACTED]');
    expect(parsed.htmlContent).toBe('[REDACTED]');
    expect(parsed.textContent).toBe('[REDACTED]');

    expect(parsed.nested.apiKey).toBe('[REDACTED]');
    expect(parsed.nested.brevoApiKey).toBe('[REDACTED]');
    expect(parsed.nested.htmlContent).toBe('[REDACTED]');
    expect(parsed.nested.textContent).toBe('[REDACTED]');
    expect(parsed.nested.headers['api-key']).toBe('[REDACTED]');

    expect(parsed.req.headers['api-key']).toBe('[REDACTED]');
    expect(parsed.req.headers.authorization).toBe('[REDACTED]');
  });
});
