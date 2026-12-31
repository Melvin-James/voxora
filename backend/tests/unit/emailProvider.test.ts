import type { Transporter } from 'nodemailer';
import { describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '../../src/common/constants/errorCodes.js';
import { BrevoSmtpEmailProvider } from '../../src/infrastructure/email/brevoSmtpEmailProvider.js';
import { EmailProviderError } from '../../src/infrastructure/email/email.types.js';
import { MockEmailProvider } from '../../src/infrastructure/email/mockEmailProvider.js';
import {
  renderPasswordResetOtpEmailTemplate,
  renderRegistrationOtpEmailTemplate,
} from '../../src/infrastructure/email/otpEmailTemplate.js';
import { createLogger } from '../../src/infrastructure/logger/logger.js';

const testEmailConfig = {
  smtpHost: 'smtp-relay.brevo.com',
  smtpPort: 587,
  smtpUser: 'brevo-user@smtp-brevo.com',
  smtpPass: 'super-secret-brevo-smtp-key',
  fromName: 'Voxora',
  fromAddress: 'anti26886@gmail.com',
  connectionTimeoutMs: 5000,
  socketTimeoutMs: 10000,
};

describe('Email Template, BrevoSmtpEmailProvider, and MockEmailProvider', () => {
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

  it('dispatches verification emails through Brevo SMTP transporter with Voxora sender and suppresses OTP/pass from logs', async () => {
    const logger = createLogger({ appName: 'voxora-email-test', level: 'silent' });
    const infoSpy = vi.spyOn(logger, 'info');

    const sendMail = vi.fn().mockResolvedValue({ messageId: 'brevo-msg-123' });
    const verify = vi.fn().mockResolvedValue(true);
    const fakeTransporter = { sendMail, verify } as unknown as Transporter;

    const provider = new BrevoSmtpEmailProvider({
      config: testEmailConfig,
      logger,
      transporter: fakeTransporter,
    });

    await provider.verifyConnection();
    expect(verify).toHaveBeenCalledTimes(1);

    const result = await provider.sendRegistrationOtpEmail({
      to: 'user@example.com',
      displayName: 'Alex Rivera',
      otp: '739201',
      expiresInMinutes: 10,
    });

    expect(result).toEqual({
      messageId: 'brevo-msg-123',
      provider: 'brevo-smtp',
    });

    const resetResult = await provider.sendPasswordResetOtpEmail({
      to: 'user@example.com',
      displayName: 'Alex Rivera',
      otp: '551199',
      expiresInMinutes: 10,
    });

    expect(resetResult).toEqual({
      messageId: 'brevo-msg-123',
      provider: 'brevo-smtp',
    });

    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { name: 'Voxora', address: 'anti26886@gmail.com' },
        to: 'user@example.com',
        subject: 'Password reset for Voxora',
        text: expect.stringContaining('551199'),
        html: expect.stringContaining('551199'),
      }),
    );

    const serializedLogs = JSON.stringify(infoSpy.mock.calls);
    expect(serializedLogs).not.toContain('739201');
    expect(serializedLogs).not.toContain('551199');
    expect(serializedLogs).not.toContain(testEmailConfig.smtpPass);
  });

  it('maps SMTP provider errors and timeouts into EmailProviderError without leaking secrets', async () => {
    const logger = createLogger({ appName: 'voxora-email-test', level: 'silent' });
    const errorSpy = vi.spyOn(logger, 'error');

    const fakeTransporter = {
      sendMail: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' })),
      verify: vi.fn().mockRejectedValue(new Error('EAUTH 535 Authentication failed')),
    } as unknown as Transporter;

    const provider = new BrevoSmtpEmailProvider({
      config: testEmailConfig,
      logger,
      transporter: fakeTransporter,
    });

    await expect(provider.verifyConnection()).rejects.toMatchObject({
      statusCode: 503,
      code: ERROR_CODES.EMAIL_DELIVERY_FAILED,
    });

    await expect(
      provider.sendRegistrationOtpEmail({
        to: 'user@example.com',
        displayName: 'Alex',
        otp: '654321',
        expiresInMinutes: 10,
      }),
    ).rejects.toBeInstanceOf(EmailProviderError);

    const serializedErrors = JSON.stringify(errorSpy.mock.calls);
    expect(serializedErrors).not.toContain('654321');
    expect(serializedErrors).not.toContain(testEmailConfig.smtpPass);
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
