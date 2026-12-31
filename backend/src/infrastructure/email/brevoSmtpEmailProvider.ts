import nodemailer, { type Transporter } from 'nodemailer';
import type { EmailEnvConfig } from '../../config/env.js';
import type { AppLogger } from '../logger/logger.js';
import {
  EmailProviderError,
  type EmailDeliveryResult,
  type EmailProvider,
  type SendPasswordResetOtpEmailInput,
  type SendRegistrationOtpEmailInput,
} from './email.types.js';
import {
  renderPasswordResetOtpEmailTemplate,
  renderRegistrationOtpEmailTemplate,
  type RenderedOtpEmail,
} from './otpEmailTemplate.js';

export interface BrevoSmtpEmailProviderOptions {
  config: EmailEnvConfig;
  logger: AppLogger;
  transporter?: Transporter;
}

export function createBrevoSmtpTransporter(config: EmailEnvConfig): Transporter {
  return nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpPort === 465,
    requireTLS: config.smtpPort === 587,
    auth: {
      user: config.smtpUser,
      pass: config.smtpPass,
    },
    connectionTimeout: config.connectionTimeoutMs,
    greetingTimeout: config.connectionTimeoutMs,
    socketTimeout: config.socketTimeoutMs,
  });
}

export class BrevoSmtpEmailProvider implements EmailProvider {
  private readonly transporter: Transporter;
  private readonly config: EmailEnvConfig;
  private readonly logger: AppLogger;

  constructor(options: BrevoSmtpEmailProviderOptions) {
    this.config = options.config;
    this.logger = options.logger;
    this.transporter = options.transporter ?? createBrevoSmtpTransporter(options.config);
  }

  public async verifyConnection(): Promise<void> {
    try {
      await this.transporter.verify();
      this.logger.info(
        { smtpHost: this.config.smtpHost, smtpPort: this.config.smtpPort },
        'Brevo SMTP transporter verified',
      );
    } catch (error) {
      this.logger.error(
        {
          smtpHost: this.config.smtpHost,
          smtpPort: this.config.smtpPort,
          errName: error instanceof Error ? error.name : 'UnknownError',
          errCode:
            error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined,
        },
        'Brevo SMTP transporter verification failed',
      );
      throw new EmailProviderError('SMTP provider verification failed', error);
    }
  }

  public async sendRegistrationOtpEmail(
    input: SendRegistrationOtpEmailInput,
  ): Promise<EmailDeliveryResult> {
    const rendered = renderRegistrationOtpEmailTemplate({
      displayName: input.displayName,
      otp: input.otp,
      expiresInMinutes: input.expiresInMinutes,
    });
    return this.dispatchOtpEmail(input.to, rendered, 'registration');
  }

  public async sendPasswordResetOtpEmail(
    input: SendPasswordResetOtpEmailInput,
  ): Promise<EmailDeliveryResult> {
    const rendered = renderPasswordResetOtpEmailTemplate({
      displayName: input.displayName,
      otp: input.otp,
      expiresInMinutes: input.expiresInMinutes,
    });
    return this.dispatchOtpEmail(input.to, rendered, 'password_reset');
  }

  private async dispatchOtpEmail(
    to: string,
    rendered: RenderedOtpEmail,
    purpose: 'registration' | 'password_reset',
  ): Promise<EmailDeliveryResult> {
    try {
      const info = await this.transporter.sendMail({
        from: {
          name: this.config.fromName,
          address: this.config.fromAddress,
        },
        to,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
      });

      this.logger.info(
        {
          provider: 'brevo-smtp',
          purpose,
          messageId: info.messageId,
        },
        'OTP email dispatched',
      );

      return {
        messageId: info.messageId || 'brevo-dispatched',
        provider: 'brevo-smtp',
      };
    } catch (error) {
      this.logger.error(
        {
          provider: 'brevo-smtp',
          purpose,
          smtpHost: this.config.smtpHost,
          smtpPort: this.config.smtpPort,
          errName: error instanceof Error ? error.name : 'UnknownError',
          errCode:
            error && typeof error === 'object' && 'code' in error ? String(error.code) : undefined,
        },
        'Failed to dispatch OTP email via Brevo SMTP',
      );
      throw new EmailProviderError('Unable to deliver verification email', error);
    }
  }
}
