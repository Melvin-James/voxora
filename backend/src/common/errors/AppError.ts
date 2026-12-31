import { ERROR_CODES } from '../constants/errorCodes.js';
import { HTTP_STATUS, type HttpStatusCode } from '../constants/httpStatus.js';

export interface AppErrorOptions {
  statusCode?: HttpStatusCode;
  code?: string;
  details?: unknown;
  isOperational?: boolean;
  cause?: unknown;
}

export class AppError extends Error {
  public readonly statusCode: HttpStatusCode;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly isOperational: boolean;

  constructor(message: string, options: AppErrorOptions = {}) {
    super(message, { cause: options.cause });
    this.name = new.target.name;
    this.statusCode = options.statusCode ?? HTTP_STATUS.INTERNAL_SERVER_ERROR;
    this.code = options.code ?? ERROR_CODES.INTERNAL_ERROR;
    this.details = options.details;
    this.isOperational = options.isOperational ?? true;
  }
}

export class BadRequestError extends AppError {
  constructor(message = 'Bad request', details?: unknown, code: string = ERROR_CODES.BAD_REQUEST) {
    super(message, {
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code,
      details,
    });
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Validation failed', details?: unknown) {
    super(message, {
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      details,
    });
  }
}

export class UnauthorizedError extends AppError {
  constructor(
    message = 'Authentication required',
    code: string = ERROR_CODES.UNAUTHORIZED,
    details?: unknown,
  ) {
    super(message, {
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code,
      details,
    });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'Access denied', code: string = ERROR_CODES.FORBIDDEN, details?: unknown) {
    super(message, {
      statusCode: HTTP_STATUS.FORBIDDEN,
      code,
      details,
    });
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found', code: string = ERROR_CODES.NOT_FOUND) {
    super(message, {
      statusCode: HTTP_STATUS.NOT_FOUND,
      code,
    });
  }
}

export class ConflictError extends AppError {
  constructor(
    message = 'Resource conflict',
    code: string = ERROR_CODES.CONFLICT,
    details?: unknown,
  ) {
    super(message, {
      statusCode: HTTP_STATUS.CONFLICT,
      code,
      details,
    });
  }
}

export class TooManyRequestsError extends AppError {
  public readonly retryAfterSeconds: number;

  constructor(
    message = 'Too many requests. Please try again later.',
    retryAfterSeconds = 60,
    code: string = ERROR_CODES.TOO_MANY_REQUESTS,
    details?: unknown,
  ) {
    const normalizedRetryAfter = Math.max(1, Math.ceil(retryAfterSeconds));
    super(message, {
      statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
      code,
      details: details ?? { retryAfterSeconds: normalizedRetryAfter },
    });
    this.retryAfterSeconds = normalizedRetryAfter;
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(
    message = 'Service temporarily unavailable',
    details?: unknown,
    code: string = ERROR_CODES.SERVICE_UNAVAILABLE,
  ) {
    super(message, {
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code,
      details,
    });
  }
}
