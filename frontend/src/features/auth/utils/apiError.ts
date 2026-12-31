import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import type { ApiErrorResponse, ApiValidationDetail } from '@/types/api';

export interface ParsedApiError {
  status?: number;
  code?: string;
  message: string;
  details?: unknown;
  fieldErrors: Array<{ field: string; message: string }>;
}

const DEFAULT_FALLBACK_MESSAGE = 'Something went wrong. Please try again.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object');
}

function isValidationDetail(item: unknown): item is ApiValidationDetail {
  return isRecord(item) && typeof item.path === 'string' && typeof item.message === 'string';
}

export function maskEmailAddress(email: string): string {
  const normalized = email.trim().toLowerCase();
  const atIndex = normalized.indexOf('@');
  if (atIndex <= 0) {
    return '***';
  }
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  if (local.length <= 2) {
    return `${local[0] ?? '*'}***@${domain}`;
  }
  return `${local.slice(0, 2)}***@${domain}`;
}

export function parseApiError(
  error: unknown,
  fallbackMessage = DEFAULT_FALLBACK_MESSAGE,
): ParsedApiError {
  if (isRecord(error) && 'status' in error) {
    const status = typeof error.status === 'number' ? error.status : undefined;
    const data = 'data' in error ? error.data : undefined;

    if (isRecord(data) && data.success === false && isRecord(data.error)) {
      const apiErr = data as unknown as ApiErrorResponse;
      const rawDetails = apiErr.error.details;
      const fieldErrors: Array<{ field: string; message: string }> = [];

      if (Array.isArray(rawDetails)) {
        for (const entry of rawDetails) {
          if (isValidationDetail(entry) && entry.path && entry.path !== '_root') {
            fieldErrors.push({
              field: entry.path,
              message: entry.message,
            });
          }
        }
      }

      return {
        status,
        code: apiErr.error.code,
        message: apiErr.message || fallbackMessage,
        details: rawDetails,
        fieldErrors,
      };
    }

    if (error.status === 'FETCH_ERROR') {
      return {
        code: 'NETWORK_ERROR',
        message: 'Unable to reach the server. Check your connection and try again.',
        fieldErrors: [],
      };
    }

    if (error.status === 'TIMEOUT_ERROR') {
      return {
        code: 'TIMEOUT_ERROR',
        message: 'The request timed out. Please try again.',
        fieldErrors: [],
      };
    }
  }

  return {
    message: fallbackMessage,
    fieldErrors: [],
  };
}

export function mapValidationErrorsToForm<TFieldValues extends FieldValues>(
  parsedError: ParsedApiError,
  setError: UseFormSetError<TFieldValues>,
  allowedFields: ReadonlyArray<Path<TFieldValues>>,
): boolean {
  let mappedAny = false;

  for (const item of parsedError.fieldErrors) {
    const targetField = allowedFields.find((field) => field === item.field);
    if (targetField) {
      setError(targetField, {
        type: 'server',
        message: item.message,
      });
      mappedAny = true;
    }
  }

  return mappedAny;
}
