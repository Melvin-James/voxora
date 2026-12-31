import { ERROR_CODES } from '../../common/constants/errorCodes.js';
import { ServiceUnavailableError } from '../../common/errors/AppError.js';

export interface SendRegistrationOtpEmailInput {
  to: string;
  displayName: string;
  otp: string;
  expiresInMinutes: number;
}

export interface EmailDeliveryResult {
  messageId: string;
  provider: string;
}

export interface EmailProvider {
  sendRegistrationOtpEmail(input: SendRegistrationOtpEmailInput): Promise<EmailDeliveryResult>;
  verifyConnection?(): Promise<void>;
}

export class EmailProviderError extends ServiceUnavailableError {
  constructor(message = 'Unable to send verification email at this time', cause?: unknown) {
    super(message, undefined, ERROR_CODES.EMAIL_DELIVERY_FAILED);
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}
