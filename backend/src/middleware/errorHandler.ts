import type { ErrorRequestHandler } from 'express';
import { ZodError } from 'zod';
import { HTTP_STATUS } from '../common/constants/httpStatus.js';
import { AppError } from '../common/errors/AppError.js';
import { sendError } from '../common/responses/apiResponse.js';
import type { AppLogger } from '../infrastructure/logger/logger.js';

interface ErrorHandlerOptions {
  logger: AppLogger;
  isProduction: boolean;
}

function isMalformedJsonError(error: unknown): error is SyntaxError & { status?: number } {
  return error instanceof SyntaxError && 'status' in error && error.status === 400;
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
        code: 'VALIDATION_ERROR',
        details: err.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      });
      return;
    }

    if (isMalformedJsonError(err)) {
      sendError(res, {
        statusCode: HTTP_STATUS.BAD_REQUEST,
        message: 'Malformed JSON request body',
        code: 'INVALID_JSON',
      });
      return;
    }

    logger.error({ err, path: req.originalUrl, method: req.method }, 'Unhandled server error');

    sendError(res, {
      statusCode: HTTP_STATUS.INTERNAL_SERVER_ERROR,
      message: 'An unexpected error occurred',
      code: 'INTERNAL_SERVER_ERROR',
      details:
        !isProduction && err instanceof Error
          ? { name: err.name, message: err.message }
          : undefined,
    });
  };
}
