import { randomUUID } from 'node:crypto';
import {
  EmailProviderError,
  type EmailDeliveryResult,
  type EmailProvider,
  type SendRegistrationOtpEmailInput,
} from './email.types.js';
import { renderRegistrationOtpEmailTemplate } from './otpEmailTemplate.js';

export interface CapturedEmailMessage {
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

  public failNextWith(message = 'Simulated SMTP delivery failure'): void {
    this.failureMessage = message;
  }

  public clearFailure(): void {
    this.failureMessage = null;
  }

  public clear(): void {
    this.sentEmails.length = 0;
    this.failureMessage = null;
  }

  public getLatestForEmail(email: string): CapturedEmailMessage | undefined {
    const normalized = email.trim().toLowerCase();
    for (let i = this.sentEmails.length - 1; i >= 0; i -= 1) {
      const entry = this.sentEmails[i];
      if (entry && entry.to.trim().toLowerCase() === normalized) {
        return entry;
      }
    }
    return undefined;
  }

  public async sendRegistrationOtpEmail(
    input: SendRegistrationOtpEmailInput,
  ): Promise<EmailDeliveryResult> {
    if (this.failureMessage) {
      const message = this.failureMessage;
      this.failureMessage = null;
      throw new EmailProviderError(message);
    }

    const rendered = renderRegistrationOtpEmailTemplate({
      displayName: input.displayName,
      otp: input.otp,
      expiresInMinutes: input.expiresInMinutes,
    });

    const messageId = `mock-${randomUUID()}`;
    this.sentEmails.push({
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
