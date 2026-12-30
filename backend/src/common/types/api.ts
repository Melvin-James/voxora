export interface ValidationErrorDetailDto {
  location?: 'body' | 'params' | 'query';
  path: string;
  message: string;
}

export interface ApiSuccessResponseDto<T, TMeta = Record<string, unknown>> {
  success: true;
  message: string;
  data: T;
  meta?: TMeta;
}

export interface ApiErrorResponseDto {
  success: false;
  message: string;
  error: {
    code: string;
    details?: unknown;
  };
}

export type ApiSuccessBody<T> = ApiSuccessResponseDto<T>;
export type ApiErrorBody = ApiErrorResponseDto;

export type DependencyState = 'up' | 'down' | 'not_configured';

export interface DependencyStatus {
  status: DependencyState;
  detail?: string;
}
