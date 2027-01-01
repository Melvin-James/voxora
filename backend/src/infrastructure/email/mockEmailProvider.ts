import { randomUUID } from 'node:crypto';
import {
  EmailProviderError,
  type EmailDeliveryResult,
  type EmailProvider,
  type SendOtpEmailInput,
  type SendPasswordResetOtpEmailInput,
  type SendRegistrationOtpEmailInput,
} from './email.types.js';
import {
  renderPasswordResetOtpEmailTemplate,
  renderRegistrationOtpEmailTemplate,
  type RenderedOtpEmail,
} from './otpEmailTemplate.js';

export interface CapturedEmailMessage {
  purpose: 'registration' | 'password_reset';
  to: string;
  displayName: string;
  otp: string;
  expiresInMinutes: number;
  subject: string;
  text: string;
  html: string;
  messageId: string;
  sentAt: Date;
}

export class MockEmailProvider implements EmailProvider {
  public readonly sentEmails: CapturedEmailMessage[] = [];
  private failureMessage: string | null = null;

  public failNextWith(message = 'Simulated email delivery failure'): void {
    this.failureMessage = message;
  }

  public clearFailure(): void {
    this.failureMessage = null;
  }

  public clear(): void {
    this.sentEmails.length = 0;
    this.failureMessage = null;
  }

  public getLatestForEmail(
    email: string,
    purpose?: 'registration' | 'password_reset',
  ): CapturedEmailMessage | undefined {
    const normalized = email.trim().toLowerCase();
    for (let i = this.sentEmails.length - 1; i >= 0; i -= 1) {
      const entry = this.sentEmails[i];
      if (
        entry &&
        entry.to.trim().toLowerCase() === normalized &&
        (purpose === undefined || entry.purpose === purpose)
      ) {
        return entry;
      }
    }
    return undefined;
  }

  public async sendRegistrationOtpEmail(
    input: SendRegistrationOtpEmailInput,
  ): Promise<EmailDeliveryResult> {
    return this.captureOtpEmail('registration', input, renderRegistrationOtpEmailTemplate);
  }

  public async sendPasswordResetOtpEmail(
    input: SendPasswordResetOtpEmailInput,
  ): Promise<EmailDeliveryResult> {
    return this.captureOtpEmail('password_reset', input, renderPasswordResetOtpEmailTemplate);
  }

  private captureOtpEmail(
    purpose: 'registration' | 'password_reset',
    input: SendOtpEmailInput,
    renderFn: (params: {
      displayName: string;
      otp: string;
      expiresInMinutes: number;
    }) => RenderedOtpEmail,
  ): EmailDeliveryResult {
    if (this.failureMessage) {
      const message = this.failureMessage;
      this.failureMessage = null;
      throw new EmailProviderError(message);
    }

    const rendered = renderFn({
      displayName: input.displayName,
      otp: input.otp,
      expiresInMinutes: input.expiresInMinutes,
    });

    const messageId = `mock-${randomUUID()}`;
    this.sentEmails.push({
      purpose,
      to: input.to,
      displayName: input.displayName,
      otp: input.otp,
      expiresInMinutes: input.expiresInMinutes,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html,
      messageId,
      sentAt: new Date(),
    });

    return {
      messageId,
      provider: 'mock',
    };
  }
}
