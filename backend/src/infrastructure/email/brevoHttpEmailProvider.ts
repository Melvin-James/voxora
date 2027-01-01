import type { EmailEnvConfig } from '../../config/env.js';
import type { AppLogger } from '../logger/logger.js';
import {
  EmailProviderError,
  type EmailDeliveryResult,
  type EmailProvider,
  type EmailProviderErrorCategory,
  type SendPasswordResetOtpEmailInput,
  type SendRegistrationOtpEmailInput,
} from './email.types.js';
import {
  renderPasswordResetOtpEmailTemplate,
  renderRegistrationOtpEmailTemplate,
  type RenderedOtpEmail,
} from './otpEmailTemplate.js';

export const BREVO_TRANSACTIONAL_EMAIL_API_URL = 'https://api.brevo.com/v3/smtp/email';
export const DEFAULT_BREVO_REQUEST_TIMEOUT_MS = 10_000;

export type FetchFn = typeof fetch;

export interface BrevoHttpEmailProviderOptions {
  config: EmailEnvConfig;
  logger: AppLogger;
  fetchFn?: FetchFn;
  endpointUrl?: string;
}

interface BrevoEmailAddress {
  email: string;
  name?: string;
}

interface BrevoTransactionalEmailPayload {
  sender: BrevoEmailAddress;
  to: BrevoEmailAddress[];
  subject: string;
  htmlContent: string;
  textContent?: string;
}

type ResponseBodyResult =
  | { kind: 'text'; text: string }
  | { kind: 'json'; data: unknown }
  | { kind: 'empty' }
  | { kind: 'read_error'; error: unknown }
  | { kind: 'parse_error' };

const TIMEOUT_ERROR_NAMES = new Set(['TimeoutError', 'AbortError']);
const TIMEOUT_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function extractErrorName(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error && typeof error.name === 'string') {
    return error.name;
  }
  return 'UnknownError';
}

function extractErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') {
    return undefined;
  }

  if ('code' in error && typeof error.code === 'string' && error.code.trim().length > 0) {
    return error.code.trim();
  }

  if ('cause' in error && error.cause && typeof error.cause === 'object') {
    if (
      'code' in error.cause &&
      typeof error.cause.code === 'string' &&
      error.cause.code.trim().length > 0
    ) {
      return error.cause.code.trim();
    }
  }

  return undefined;
}

function isTimeoutError(error: unknown, errName: string, errCode?: string): boolean {
  if (TIMEOUT_ERROR_NAMES.has(errName)) {
    return true;
  }
  if (errCode && TIMEOUT_ERROR_CODES.has(errCode)) {
    return true;
  }
  if (error && typeof error === 'object' && 'cause' in error && error.cause) {
    return TIMEOUT_ERROR_NAMES.has(extractErrorName(error.cause));
  }
  return false;
}

function isBodyReadFailure(error: unknown): boolean {
  if (error instanceof SyntaxError) {
    return false;
  }
  const errName = extractErrorName(error);
  const errCode = extractErrorCode(error);
  return isTimeoutError(error, errName, errCode) || Boolean(errCode) || error instanceof TypeError;
}

/**
 * Strips arbitrary properties (such as HTTP client headers or request config)
 * before attaching an error cause to EmailProviderError.
 */
function sanitizeCauseError(error: unknown): Error | undefined {
  if (!(error instanceof Error) && (!error || typeof error !== 'object' || !('name' in error))) {
    return undefined;
  }

  const name = extractErrorName(error);
  const message =
    error instanceof Error
      ? error.message
      : 'message' in error && typeof error.message === 'string'
        ? error.message
        : 'Email request failed';
  const sanitized = new Error(message);
  sanitized.name = name;
  const code = extractErrorCode(error);
  if (code) {
    (sanitized as Error & { code?: string }).code = code;
  }
  return sanitized;
}

async function readResponseBody(response: Response): Promise<ResponseBodyResult> {
  if (typeof response.text === 'function') {
    let rawText: string;
    try {
      rawText = await response.text();
    } catch (error) {
      return { kind: 'read_error', error };
    }

    if (rawText.trim().length === 0) {
      return { kind: 'empty' };
    }

    return { kind: 'text', text: rawText };
  }

  if (typeof response.json === 'function') {
    try {
      const data = (await response.json()) as unknown;
      return { kind: 'json', data };
    } catch (error) {
      if (isBodyReadFailure(error)) {
        return { kind: 'read_error', error };
      }
      return { kind: 'parse_error' };
    }
  }

  return { kind: 'empty' };
}

function parseResponseJson(body: ResponseBodyResult): { ok: true; data: unknown } | { ok: false } {
  if (body.kind === 'json') {
    return { ok: true, data: body.data };
  }
  if (body.kind !== 'text') {
    return { ok: false };
  }

  try {
    return { ok: true, data: JSON.parse(body.text) as unknown };
  } catch {
    return { ok: false };
  }
}

async function readSafeProviderErrorCode(response: Response): Promise<string | undefined> {
  const body = await readResponseBody(response);
  const parsed = parseResponseJson(body);
  if (!parsed.ok || !isRecord(parsed.data)) {
    return undefined;
  }
  const code = parsed.data.code;
  if (typeof code === 'string' && code.trim().length > 0) {
    return code.trim().slice(0, 64);
  }
  return undefined;
}

function classifyHttpErrorStatus(status: number): EmailProviderErrorCategory {
  if (status === 401 || status === 403) {
    return 'authentication_failed';
  }
  if (status === 429) {
    return 'rate_limited';
  }
  if (status >= 400 && status < 500) {
    return 'bad_request';
  }
  if (status >= 500) {
    return 'provider_error';
  }
  return 'invalid_response';
}

function isValidBrevoSuccessPayload(data: unknown): data is { messageId: string } {
  return isRecord(data) && typeof data.messageId === 'string' && data.messageId.trim().length > 0;
}

function isValidHttpsEndpoint(endpointUrl: string): boolean {
  try {
    const parsed = new URL(endpointUrl);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export class BrevoHttpEmailProvider implements EmailProvider {
  private readonly config: EmailEnvConfig;
  private readonly logger: AppLogger;
  private readonly fetchFn: FetchFn;
  private readonly endpointUrl: string;

  constructor(options: BrevoHttpEmailProviderOptions) {
    this.config = options.config;
    this.logger = options.logger;
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.endpointUrl = options.endpointUrl ?? BREVO_TRANSACTIONAL_EMAIL_API_URL;
  }

  public async sendRegistrationOtpEmail(
    input: SendRegistrationOtpEmailInput,
  ): Promise<EmailDeliveryResult> {
    const rendered = renderRegistrationOtpEmailTemplate({
      displayName: input.displayName,
      otp: input.otp,
      expiresInMinutes: input.expiresInMinutes,
    });
    return this.dispatchOtpEmail(input.to, input.displayName, rendered, 'registration');
  }

  public async sendPasswordResetOtpEmail(
    input: SendPasswordResetOtpEmailInput,
  ): Promise<EmailDeliveryResult> {
    const rendered = renderPasswordResetOtpEmailTemplate({
      displayName: input.displayName,
      otp: input.otp,
      expiresInMinutes: input.expiresInMinutes,
    });
    return this.dispatchOtpEmail(input.to, input.displayName, rendered, 'password_reset');
  }

  private validateConfiguration(purpose: 'registration' | 'password_reset'): {
    apiKey: string;
    fromAddress: string;
    fromName: string;
    timeoutMs: number;
  } {
    const apiKey =
      typeof this.config.brevoApiKey === 'string' ? this.config.brevoApiKey.trim() : '';
    const fromAddress =
      typeof this.config.fromAddress === 'string' ? this.config.fromAddress.trim() : '';
    const fromName = typeof this.config.fromName === 'string' ? this.config.fromName.trim() : '';
    const timeoutMs = this.config.requestTimeoutMs ?? DEFAULT_BREVO_REQUEST_TIMEOUT_MS;

    if (
      !apiKey ||
      !fromAddress ||
      !fromAddress.includes('@') ||
      !isValidHttpsEndpoint(this.endpointUrl) ||
      !Number.isFinite(timeoutMs) ||
      timeoutMs <= 0
    ) {
      this.logger.error(
        {
          provider: 'brevo-http',
          purpose,
          errorCategory: 'invalid_configuration',
          errName: 'EmailConfigurationError',
        },
        'Brevo HTTP email provider configuration is invalid',
      );
      throw new EmailProviderError('Unable to deliver verification email', {
        category: 'invalid_configuration',
      });
    }

    return { apiKey, fromAddress, fromName, timeoutMs };
  }

  private handleTransportError(
    error: unknown,
    purpose: 'registration' | 'password_reset',
    httpStatus?: number,
  ): never {
    const errName = extractErrorName(error);
    const errCode = extractErrorCode(error);
    const isTimeout = isTimeoutError(error, errName, errCode);
    const category: EmailProviderErrorCategory = isTimeout ? 'timeout' : 'network_error';

    this.logger.error(
      {
        provider: 'brevo-http',
        purpose,
        ...(httpStatus !== undefined ? { httpStatus } : {}),
        errorCategory: category,
        errName,
        ...(errCode ? { errCode } : {}),
      },
      isTimeout
        ? 'Brevo HTTP email request timed out'
        : 'Failed to dispatch OTP email via Brevo HTTP API',
    );

    throw new EmailProviderError('Unable to deliver verification email', {
      category,
      ...(httpStatus !== undefined ? { providerStatusCode: httpStatus } : {}),
      cause: sanitizeCauseError(error),
    });
  }

  private throwInvalidResponse(
    purpose: 'registration' | 'password_reset',
    httpStatus: number,
  ): never {
    this.logger.error(
      {
        provider: 'brevo-http',
        purpose,
        httpStatus,
        errorCategory: 'invalid_response',
      },
      'Brevo HTTP email API returned unexpected or malformed response',
    );

    throw new EmailProviderError('Unable to deliver verification email', {
      category: 'invalid_response',
      providerStatusCode: httpStatus,
    });
  }

  private async dispatchOtpEmail(
    to: string,
    displayName: string,
    rendered: RenderedOtpEmail,
    purpose: 'registration' | 'password_reset',
  ): Promise<EmailDeliveryResult> {
    const { apiKey, fromAddress, fromName, timeoutMs } = this.validateConfiguration(purpose);

    const recipientEmail = to.trim();
    const recipientName = displayName.trim();

    const payload: BrevoTransactionalEmailPayload = {
      sender: {
        email: fromAddress,
        ...(fromName ? { name: fromName } : {}),
      },
      to: [
        {
          email: recipientEmail,
          ...(recipientName ? { name: recipientName } : {}),
        },
      ],
      subject: rendered.subject,
      htmlContent: rendered.html,
      ...(rendered.text ? { textContent: rendered.text } : {}),
    };

    let response: Response;
    try {
      response = await this.fetchFn(this.endpointUrl, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'api-key': apiKey,
        },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      this.handleTransportError(error, purpose);
    }

    if (!response.ok) {
      const category = classifyHttpErrorStatus(response.status);
      const providerErrorCode = await readSafeProviderErrorCode(response);

      this.logger.error(
        {
          provider: 'brevo-http',
          purpose,
          httpStatus: response.status,
          errorCategory: category,
          ...(providerErrorCode ? { providerErrorCode } : {}),
        },
        'Brevo HTTP email API returned non-success status',
      );

      throw new EmailProviderError('Unable to deliver verification email', {
        category,
        providerStatusCode: response.status,
      });
    }

    const bodyResult = await readResponseBody(response);
    if (bodyResult.kind === 'read_error') {
      this.handleTransportError(bodyResult.error, purpose, response.status);
    }

    const parsedResponse = parseResponseJson(bodyResult);
    if (!parsedResponse.ok || !isValidBrevoSuccessPayload(parsedResponse.data)) {
      this.throwInvalidResponse(purpose, response.status);
    }

    const messageId = parsedResponse.data.messageId.trim();

    this.logger.info(
      {
        provider: 'brevo-http',
        purpose,
        httpStatus: response.status,
        messageId,
      },
      'OTP email dispatched',
    );

    return {
      messageId,
      provider: 'brevo-http',
    };
  }
}
