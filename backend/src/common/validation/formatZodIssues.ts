import type { ZodError } from 'zod';
import type { ValidationErrorDetailDto } from '../types/api.js';

export type ValidationTarget = 'body' | 'params' | 'query';

/**
 * Maps Zod validation issues to the shared API validation error detail DTO shape.
 */
export function formatZodIssues(
  error: ZodError,
  location?: ValidationTarget,
): ValidationErrorDetailDto[] {
  return error.issues.map((issue) => ({
    ...(location ? { location } : {}),
    path: issue.path.length > 0 ? issue.path.join('.') : '_root',
    message: issue.message,
  }));
}
