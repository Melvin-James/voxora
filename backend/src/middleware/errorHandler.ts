import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { ERROR_CODES } from '../common/constants/errorCodes.js';
import { HTTP_STATUS } from '../common/constants/httpStatus.js';
import { AppError, TooManyRequestsError } from '../common/errors/AppError.js';
import { sendError } from '../common/responses/apiResponse.js';
import { formatZodIssues } from '../common/validation/formatZodIssues.js';
import type { AppLogger } from '../infrastructure/logger/logger.js';

interface ErrorHandlerOptions {
  logger: AppLogger;
  isProduction: boolean;
}

function isMalformedJsonError(error: unknown): error is SyntaxError & { status?: number } {
  return error instanceof SyntaxError && 'status' in error && error.status === 400;
}

function isPayloadTooLargeError(
  error: unknown,
): error is Error & { status?: number; statusCode?: number; type?: string } {
  if (!(error instanceof Error)) {
    return false;
  }
  const candidate = error as Error & { status?: number; statusCode?: number; type?: string };
  return (
    candidate.status === HTTP_STATUS.PAYLOAD_TOO_LARGE ||
    candidate.statusCode === HTTP_STATUS.PAYLOAD_TOO_LARGE ||
    candidate.type === 'entity.too.large'
  );
}

export function createErrorHandler({
  logger,
  isProduction,
}: ErrorHandlerOptions): ErrorRequestHandler {
  return (err, req, res, _next) => {
    if (err instanceof AppError) {
      if (!err.isOperational || err.statusCode >= HTTP_STATUS.INTERNAL_SERVER_ERROR) {
        logger.error({ err, path: req.originalUrl, method: req.method }, err.message);
      } else {
        logger.warn({ code: err.code, path: req.originalUrl, method: req.method }, err.message);
      }

      if (err instanceof TooManyRequestsError) {
        res.setHeader('Retry-After', String(err.retryAfterSeconds));
      }

      sendError(res, {
        statusCode: err.statusCode,
        message: err.message,
        code: err.code,
        details:
          isProduction && err.statusCode >= HTTP_STATUS.INTERNAL_SERVER_ERROR
            ? undefined
            : err.details,
      });
      return;
    }

    if (err instanceof ZodError) {
      sendError(res, {
        statusCode: HTTP_STATUS.BAD_REQUEST,
        message: 'Validation failed',
        code: ERROR_CODES.VALIDATION_ERROR,
        details: formatZodIssues(err),
      });
      return;
    }

    if (isMalformedJsonError(err)) {
      sendError(res, {
        statusCode: HTTP_STATUS.BAD_REQUEST,
        message: 'Malformed JSON request body',
        code: ERROR_CODES.INVALID_JSON,
      });
      return;
    }

    if (isPayloadTooLargeError(err)) {
      sendError(res, {
        statusCode: HTTP_STATUS.PAYLOAD_TOO_LARGE,
        message: 'Request payload exceeds maximum allowed size',
        code: ERROR_CODES.PAYLOAD_TOO_LARGE,
      });
      return;
    }

    logger.error({ err, path: req.originalUrl, method: req.method }, 'Unhandled server error');

    sendError(res, {
      statusCode: HTTP_STATUS.INTERNAL_SERVER_ERROR,
      message: 'An unexpected error occurred',
      code: ERROR_CODES.INTERNAL_SERVER_ERROR,
      details:
        !isProduction && err instanceof Error
          ? { name: err.name, message: err.message }
          : undefined,
    });
  };
}
