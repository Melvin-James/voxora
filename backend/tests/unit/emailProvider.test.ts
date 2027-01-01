import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import {
  BREVO_TRANSACTIONAL_EMAIL_API_URL,
  BrevoHttpEmailProvider,
  type FetchFn,
} from '../../src/infrastructure/email/brevoHttpEmailProvider.js';
import { EmailProviderError } from '../../src/infrastructure/email/email.types.js';
import { MockEmailProvider } from '../../src/infrastructure/email/mockEmailProvider.js';
import {
  renderPasswordResetOtpEmailTemplate,
  renderRegistrationOtpEmailTemplate,
} from '../../src/infrastructure/email/otpEmailTemplate.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';

const testEmailConfig = {
  brevoApiKey: 'xkeysib-test-brevo-api-key-never-log',
  fromName: 'Voxora',
  fromAddress: 'anti26886@gmail.com',
  requestTimeoutMs: 5000,
};

function createJsonResponse(body: unknown, status = 201): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('Email Template, BrevoHttpEmailProvider, and MockEmailProvider', () => {
  it('renders professional HTML and plain-text OTP email templates and escapes HTML in displayName', () => {
    const rendered = renderRegistrationOtpEmailTemplate({
      displayName: '<script>alert("xss")</script> Alex',
      otp: '482910',
      expiresInMinutes: 10,
    });

    expect(rendered.subject).toBe('Verify your Voxora email address');
    expect(rendered.text).toContain('482910');
    expect(rendered.text).toContain('10 minutes');
    expect(rendered.html).toContain('482910');
    expect(rendered.html).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; Alex');
    expect(rendered.html).not.toContain('<script>');

    const resetRendered = renderPasswordResetOtpEmailTemplate({
      displayName: 'Alex',
      otp: '918273',
      expiresInMinutes: 10,
    });
    expect(resetRendered.subject).toBe('Password reset for Voxora');
    expect(resetRendered.text).toContain('918273');
    expect(resetRendered.text).toContain('10 minutes');
    expect(resetRendered.text).toMatch(/ignore this email/i);
    expect(resetRendered.html).toContain('918273');
  });

  it('dispatches registration and password-reset OTP emails via Brevo HTTPS API without logging secrets or OTPs', async () => {
    const logger = createLogger({ appName: 'voxora-email-test', level: 'silent' });
    const infoSpy = vi.spyOn(logger, 'info');

    const fetchFn = vi
      .fn<FetchFn>()
      .mockResolvedValueOnce(createJsonResponse({ messageId: '<brevo-reg-123@brevo.test>' }, 201))
      .mockResolvedValueOnce(createJsonResponse({ messageId: '<brevo-reset-456@brevo.test>' }, 201))
      .mockResolvedValueOnce(
        createJsonResponse({ messageId: '<brevo-noname-789@brevo.test>' }, 201),
      );

    const provider = new BrevoHttpEmailProvider({
      config: testEmailConfig,
      logger,
      fetchFn,
    });

    const regResult = await provider.sendRegistrationOtpEmail({
      to: 'user@example.com',
      displayName: 'Alex Rivera',
      otp: '739201',
      expiresInMinutes: 10,
    });

    expect(regResult).toEqual({
      messageId: '<brevo-reg-123@brevo.test>',
      provider: 'brevo-http',
    });

    const [regUrl, regInit] = fetchFn.mock.calls[0]!;
    expect(regUrl).toBe(BREVO_TRANSACTIONAL_EMAIL_API_URL);
    expect(regInit?.method).toBe('POST');
    expect(regInit?.redirect).toBe('error');
    expect(regInit?.headers).toEqual({
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'api-key': testEmailConfig.brevoApiKey,
    });
    expect(regInit?.signal).toBeInstanceOf(AbortSignal);
    const regBody = JSON.parse(String(regInit?.body)) as Record<string, unknown>;
    expect(regBody).toEqual({
      sender: {
        email: 'anti26886@gmail.com',
        name: 'Voxora',
      },
      to: [
        {
          email: 'user@example.com',
          name: 'Alex Rivera',
        },
      ],
      subject: 'Verify your Voxora email address',
      htmlContent: expect.stringContaining('739201'),
      textContent: expect.stringContaining('739201'),
    });

    const resetResult = await provider.sendPasswordResetOtpEmail({
      to: 'user@example.com',
      displayName: 'Alex Rivera',
      otp: '551199',
      expiresInMinutes: 10,
    });

    expect(resetResult).toEqual({
      messageId: '<brevo-reset-456@brevo.test>',
      provider: 'brevo-http',
    });
    const resetBody = JSON.parse(String(fetchFn.mock.calls[1]?.[1]?.body)) as Record<
      string,
      unknown
    >;
    expect(resetBody).toEqual({
      sender: {
        email: 'anti26886@gmail.com',
        name: 'Voxora',
      },
      to: [
        {
          email: 'user@example.com',
          name: 'Alex Rivera',
        },
      ],
      subject: 'Password reset for Voxora',
      htmlContent: expect.stringContaining('551199'),
      textContent: expect.stringContaining('551199'),
    });

    // Recipient display name is omitted when unavailable/blank
    await provider.sendRegistrationOtpEmail({
      to: 'noname@example.com',
      displayName: '   ',
      otp: '223344',
      expiresInMinutes: 10,
    });
    const noNameBody = JSON.parse(String(fetchFn.mock.calls[2]?.[1]?.body)) as Record<
      string,
      unknown
    >;
    expect(noNameBody.to).toEqual([{ email: 'noname@example.com' }]);

    const serializedLogs = JSON.stringify(infoSpy.mock.calls);
    expect(serializedLogs).toContain('brevo-http');
    expect(serializedLogs).not.toContain('739201');
    expect(serializedLogs).not.toContain('551199');
    expect(serializedLogs).not.toContain('223344');
    expect(serializedLogs).not.toContain(testEmailConfig.brevoApiKey);
  });

  it('rejects missing API key, missing sender address, and non-HTTPS endpoints as invalid_configuration without calling fetch', async () => {
    const logger = createLogger({ appName: 'voxora-email-test', level: 'silent' });
    const errorSpy = vi.spyOn(logger, 'error');
    const fetchFn = vi.fn<FetchFn>();

    const missingKeyProvider = new BrevoHttpEmailProvider({
      config: { ...testEmailConfig, brevoApiKey: '   ' },
      logger,
      fetchFn,
    });

    await expect(
      missingKeyProvider.sendRegistrationOtpEmail({
        to: 'user@example.com',
        displayName: 'Alex',
        otp: '123456',
        expiresInMinutes: 10,
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.EMAIL_DELIVERY_FAILED,
      category: 'invalid_configuration',
      details: undefined,
    });

    const insecureEndpointProvider = new BrevoHttpEmailProvider({
      config: testEmailConfig,
      logger,
      fetchFn,
      endpointUrl: 'http://api.brevo.com/v3/smtp/email',
    });

    await expect(
      insecureEndpointProvider.sendPasswordResetOtpEmail({
        to: 'user@example.com',
        displayName: 'Alex',
        otp: '123456',
        expiresInMinutes: 10,
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.EMAIL_DELIVERY_FAILED,
      category: 'invalid_configuration',
    });

    expect(fetchFn).not.toHaveBeenCalled();

    const serializedErrors = JSON.stringify(errorSpy.mock.calls);
    expect(serializedErrors).toContain('invalid_configuration');
    expect(serializedErrors).not.toContain('123456');
    expect(serializedErrors).not.toContain(testEmailConfig.brevoApiKey);
  });

  it('classifies HTTP 400, 401/403, 429, and 5xx Brevo responses accurately without leaking secrets or internal messages', async () => {
    const logger = createLogger({ appName: 'voxora-email-test', level: 'silent' });
    const errorSpy = vi.spyOn(logger, 'error');

    const scenarios: Array<{
      status: number;
      body: unknown;
      expectedCategory: string;
    }> = [
      {
        status: 400,
        body: { code: 'invalid_parameter', message: 'Internal Brevo detail: bad sender' },
        expectedCategory: 'bad_request',
      },
      {
        status: 401,
        body: { code: 'unauthorized', message: 'Key not found in Brevo' },
        expectedCategory: 'authentication_failed',
      },
      {
        status: 403,
        body: { code: 'permission_denied', message: 'IP not whitelisted' },
        expectedCategory: 'authentication_failed',
      },
      {
        status: 429,
        body: { code: 'too_many_requests', message: 'Quota exceeded' },
        expectedCategory: 'rate_limited',
      },
      {
        status: 502,
        body: { code: 'bad_gateway', message: 'Upstream failure' },
        expectedCategory: 'provider_error',
      },
    ];

    for (const scenario of scenarios) {
      const fetchFn = vi
        .fn<FetchFn>()
        .mockResolvedValueOnce(createJsonResponse(scenario.body, scenario.status));
      const provider = new BrevoHttpEmailProvider({
        config: testEmailConfig,
        logger,
        fetchFn,
      });

      let caught: unknown;
      try {
        await provider.sendRegistrationOtpEmail({
          to: 'user@example.com',
          displayName: 'Alex',
          otp: '654321',
          expiresInMinutes: 10,
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(EmailProviderError);
      expect(caught).toMatchObject({
        statusCode: 503,
        code: ERROR_CODES.EMAIL_DELIVERY_FAILED,
        category: scenario.expectedCategory,
        providerStatusCode: scenario.status,
        details: undefined,
      });
      expect((caught as EmailProviderError).message).toBe('Unable to deliver verification email');
      expect((caught as EmailProviderError).message).not.toContain('Internal Brevo detail');
      expect((caught as EmailProviderError).message).not.toContain('Key not found');
    }

    const serializedErrors = JSON.stringify(errorSpy.mock.calls);
    expect(serializedErrors).not.toContain('654321');
    expect(serializedErrors).not.toContain(testEmailConfig.brevoApiKey);
    expect(serializedErrors).not.toContain('Internal Brevo detail');
  });

  it('handles network failures, AbortSignal timeouts, and malformed 2xx API responses cleanly', async () => {
    const logger = createLogger({ appName: 'voxora-email-test', level: 'silent' });
    const errorSpy = vi.spyOn(logger, 'error');

    // 1. Network failure (wrapped TypeError with cause.code like Node native fetch)
    const networkFetch = vi.fn<FetchFn>().mockRejectedValueOnce(
      new TypeError('fetch failed', {
        cause: Object.assign(new Error('connect ECONNREFUSED 1.2.3.4:443'), {
          code: 'ECONNREFUSED',
        }),
      }),
    );
    const networkProvider = new BrevoHttpEmailProvider({
      config: testEmailConfig,
      logger,
      fetchFn: networkFetch,
    });
    await expect(
      networkProvider.sendRegistrationOtpEmail({
        to: 'user@example.com',
        displayName: 'Alex',
        otp: '998877',
        expiresInMinutes: 10,
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.EMAIL_DELIVERY_FAILED,
      category: 'network_error',
    });

    // 2. Real AbortSignal.timeout triggered on a stalled request
    const hangingFetch = vi.fn<FetchFn>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => {
              reject(init.signal?.reason ?? new DOMException('Aborted', 'TimeoutError'));
            },
            { once: true },
          );
        }),
    );
    const timeoutProvider = new BrevoHttpEmailProvider({
      config: { ...testEmailConfig, requestTimeoutMs: 25 },
      logger,
      fetchFn: hangingFetch,
    });
    await expect(
      timeoutProvider.sendPasswordResetOtpEmail({
        to: 'user@example.com',
        displayName: 'Alex',
        otp: '445566',
        expiresInMinutes: 10,
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.EMAIL_DELIVERY_FAILED,
      category: 'timeout',
    });

    // 3. Successful HTTP 201 headers followed by response-body timeout -> timeout (not invalid_response)
    const bodyTimeoutStreamFetch = vi.fn<FetchFn>(async (_url, init) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          init?.signal?.addEventListener(
            'abort',
            () => {
              controller.error(init.signal?.reason ?? new DOMException('Aborted', 'TimeoutError'));
            },
            { once: true },
          );
        },
      });
      return new Response(stream, {
        status: 201,
        headers: { 'content-type': 'application/json' },
      });
    });
    const bodyTimeoutProvider = new BrevoHttpEmailProvider({
      config: { ...testEmailConfig, requestTimeoutMs: 25 },
      logger,
      fetchFn: bodyTimeoutStreamFetch,
    });
    await expect(
      bodyTimeoutProvider.sendRegistrationOtpEmail({
        to: 'user@example.com',
        displayName: 'Alex',
        otp: '112244',
        expiresInMinutes: 10,
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.EMAIL_DELIVERY_FAILED,
      category: 'timeout',
      providerStatusCode: 201,
    });

    // 4. Response-body stream/network failure after 201 headers -> network_error (not invalid_response)
    const bodyNetworkFetch = vi.fn<FetchFn>().mockResolvedValueOnce({
      ok: true,
      status: 201,
      text: vi.fn().mockRejectedValueOnce(
        new TypeError('terminated', {
          cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
        }),
      ),
    } as unknown as Response);
    const bodyNetworkProvider = new BrevoHttpEmailProvider({
      config: testEmailConfig,
      logger,
      fetchFn: bodyNetworkFetch,
    });
    await expect(
      bodyNetworkProvider.sendRegistrationOtpEmail({
        to: 'user@example.com',
        displayName: 'Alex',
        otp: '224466',
        expiresInMinutes: 10,
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.EMAIL_DELIVERY_FAILED,
      category: 'network_error',
      providerStatusCode: 201,
    });

    // 5. Malformed / non-JSON / missing-messageId 201 responses -> invalid_response
    const malformedFetch = vi
      .fn<FetchFn>()
      .mockResolvedValueOnce(new Response('<html>unexpected html</html>', { status: 201 }))
      .mockResolvedValueOnce(new Response('', { status: 201 }))
      .mockResolvedValueOnce(createJsonResponse({ ok: true }, 201))
      .mockResolvedValueOnce(createJsonResponse({ messageId: '   ' }, 201));

    const malformedProvider = new BrevoHttpEmailProvider({
      config: testEmailConfig,
      logger,
      fetchFn: malformedFetch,
    });

    for (let i = 0; i < 4; i += 1) {
      await expect(
        malformedProvider.sendRegistrationOtpEmail({
          to: 'user@example.com',
          displayName: 'Alex',
          otp: '334455',
          expiresInMinutes: 10,
        }),
      ).rejects.toMatchObject({
        statusCode: 503,
        code: ERROR_CODES.EMAIL_DELIVERY_FAILED,
        category: 'invalid_response',
      });
    }

    const serializedErrors = JSON.stringify(errorSpy.mock.calls);
    expect(serializedErrors).toContain('ECONNREFUSED');
    expect(serializedErrors).toContain('ECONNRESET');
    expect(serializedErrors).toContain('timeout');
    expect(serializedErrors).toContain('invalid_response');
    expect(serializedErrors).not.toContain('998877');
    expect(serializedErrors).not.toContain('445566');
    expect(serializedErrors).not.toContain('112244');
    expect(serializedErrors).not.toContain('224466');
    expect(serializedErrors).not.toContain('334455');
    expect(serializedErrors).not.toContain(testEmailConfig.brevoApiKey);
  });

  it('captures messages and simulates failures cleanly in MockEmailProvider', async () => {
    const mockProvider = new MockEmailProvider();

    await mockProvider.sendRegistrationOtpEmail({
      to: 'Alice@Example.com',
      displayName: 'Alice',
      otp: '112233',
      expiresInMinutes: 10,
    });
    await mockProvider.sendPasswordResetOtpEmail({
      to: 'Alice@Example.com',
      displayName: 'Alice',
      otp: '778899',
      expiresInMinutes: 10,
    });

    const capturedReg = mockProvider.getLatestForEmail('alice@example.com', 'registration');
    expect(capturedReg?.otp).toBe('112233');
    const capturedReset = mockProvider.getLatestForEmail('alice@example.com', 'password_reset');
    expect(capturedReset?.otp).toBe('778899');

    mockProvider.failNextWith('Simulated Brevo outage');
    await expect(
      mockProvider.sendRegistrationOtpEmail({
        to: 'alice@example.com',
        displayName: 'Alice',
        otp: '445566',
        expiresInMinutes: 10,
      }),
    ).rejects.toBeInstanceOf(EmailProviderError);
  });
});
