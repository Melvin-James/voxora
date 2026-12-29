import type { Response } from 'express';
import { HTTP_STATUS, type HttpStatusCode } from '../constants/httpStatus.js';
import type { ApiErrorBody, ApiSuccessBody } from '../types/api.js';

export interface SuccessResponseOptions<T> {
  statusCode?: HttpStatusCode;
  message: string;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ErrorResponseOptions {
  statusCode?: HttpStatusCode;
  message: string;
  code: string;
  details?: unknown;
}

export function sendSuccess<T>(res: Response, options: SuccessResponseOptions<T>): Response {
  const body: ApiSuccessBody<T> = {
    success: true,
    message: options.message,
    data: options.data,
    ...(options.meta !== undefined ? { meta: options.meta } : {}),
  };

  return res.status(options.statusCode ?? HTTP_STATUS.OK).json(body);
}

export function sendError(res: Response, options: ErrorResponseOptions): Response {
  const body: ApiErrorBody = {
    success: false,
    message: options.message,
    error: {
      code: options.code,
      ...(options.details !== undefined ? { details: options.details } : {}),
    },
  };

  return res.status(options.statusCode ?? HTTP_STATUS.INTERNAL_SERVER_ERROR).json(body);
}
