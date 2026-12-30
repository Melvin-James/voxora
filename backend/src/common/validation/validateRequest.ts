import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { z, ZodType } from 'zod';
import { ERROR_CODES } from '../constants/errorCodes.js';
import { AppError, ValidationError } from '../errors/AppError.js';
import type { ValidationErrorDetailDto } from '../types/api.js';
import { formatZodIssues, type ValidationTarget } from './formatZodIssues.js';

export interface RequestValidationSchemas<
  TBody extends ZodType = ZodType,
  TParams extends ZodType = ZodType,
  TQuery extends ZodType = ZodType,
> {
  body?: TBody;
  params?: TParams;
  query?: TQuery;
}

export interface ValidatedRequestData<TBody = unknown, TParams = unknown, TQuery = unknown> {
  body: TBody;
  params: TParams;
  query: TQuery;
}

export type InferValidatedRequest<TSchemas extends RequestValidationSchemas> = ValidatedRequestData<
  TSchemas['body'] extends ZodType ? z.infer<TSchemas['body']> : undefined,
  TSchemas['params'] extends ZodType ? z.infer<TSchemas['params']> : undefined,
  TSchemas['query'] extends ZodType ? z.infer<TSchemas['query']> : undefined
>;

/**
 * Validates untrusted request params, query, and body using Zod schemas and stores
 * the parsed DTOs on res.locals.validated (avoiding Express 5's read-only req.query).
 */
export function validateRequest<TSchemas extends RequestValidationSchemas>(
  schemas: TSchemas,
): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const details: ValidationErrorDetailDto[] = [];
      const validated: ValidatedRequestData<unknown, unknown, unknown> = {
        body: undefined,
        params: undefined,
        query: undefined,
      };

      const targets: ReadonlyArray<{
        target: ValidationTarget;
        schema: ZodType | undefined;
        rawValue: unknown;
      }> = [
        { target: 'params', schema: schemas.params, rawValue: req.params },
        { target: 'query', schema: schemas.query, rawValue: req.query },
        { target: 'body', schema: schemas.body, rawValue: req.body },
      ];

      for (const { target, schema, rawValue } of targets) {
        if (!schema) {
          continue;
        }

        const result = await schema.safeParseAsync(rawValue);
        if (!result.success) {
          details.push(...formatZodIssues(result.error, target));
          continue;
        }

        validated[target] = result.data;
      }

      if (details.length > 0) {
        next(new ValidationError('Request validation failed', details));
        return;
      }

      res.locals.validated = validated;
      next();
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Retrieves validated request DTOs produced by validateRequest middleware.
 */
export function getValidatedRequest<TBody = undefined, TParams = undefined, TQuery = undefined>(
  res: Response,
): ValidatedRequestData<TBody, TParams, TQuery> {
  const validated = res.locals.validated as
    ValidatedRequestData<TBody, TParams, TQuery> | undefined;

  if (!validated) {
    throw new AppError('Validated request data is unavailable', {
      code: ERROR_CODES.INTERNAL_SERVER_ERROR,
      isOperational: false,
    });
  }

  return validated;
}
