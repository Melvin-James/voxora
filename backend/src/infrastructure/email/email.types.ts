import { ERROR_CODES } from '../../common/constants/errorCodes.js';
import { ServiceUnavailableError } from '../../common/errors/AppError.js';

export interface SendOtpEmailInput {
  to: string;
  displayName: string;
  otp: string;
  expiresInMinutes: number;
}

export type SendRegistrationOtpEmailInput = SendOtpEmailInput;
export type SendPasswordResetOtpEmailInput = SendOtpEmailInput;

export interface EmailDeliveryResult {
  messageId: string;
  provider: string;
}

export interface EmailProvider {
  sendRegistrationOtpEmail(input: SendRegistrationOtpEmailInput): Promise<EmailDeliveryResult>;
  sendPasswordResetOtpEmail(input: SendPasswordResetOtpEmailInput): Promise<EmailDeliveryResult>;
  verifyConnection?(): Promise<void>;
}

export type EmailProviderErrorCategory =
  | 'invalid_configuration'
  | 'authentication_failed'
  | 'bad_request'
  | 'rate_limited'
  | 'provider_error'
  | 'network_error'
  | 'timeout'
  | 'invalid_response';

export interface EmailProviderErrorMetadata {
  category?: EmailProviderErrorCategory;
  providerStatusCode?: number;
  cause?: unknown;
}

function isEmailProviderErrorMetadata(value: unknown): value is EmailProviderErrorMetadata {
  if (!value || typeof value !== 'object' || value instanceof Error) {
    return false;
  }
  return 'category' in value || 'providerStatusCode' in value || 'cause' in value;
}

export class EmailProviderError extends ServiceUnavailableError {
  public readonly category: EmailProviderErrorCategory;
  public readonly providerStatusCode?: number;

  constructor(message = 'Unable to send verification email at this time', causeOrMeta?: unknown) {
    super(message, undefined, ERROR_CODES.EMAIL_DELIVERY_FAILED);
    if (isEmailProviderErrorMetadata(causeOrMeta)) {
      this.category = causeOrMeta.category ?? 'provider_error';
      this.providerStatusCode = causeOrMeta.providerStatusCode;
      if (causeOrMeta.cause !== undefined) {
        this.cause = causeOrMeta.cause;
      }
    } else {
      this.category = 'provider_error';
      if (causeOrMeta !== undefined) {
        this.cause = causeOrMeta;
      }
    }
  }
}
