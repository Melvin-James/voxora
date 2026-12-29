export interface ApiSuccessBody<T> {
  success: true;
  message: string;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiErrorBody {
  success: false;
  message: string;
  error: {
    code: string;
    details?: unknown;
  };
}

export type DependencyState = 'up' | 'down' | 'not_configured';

export interface DependencyStatus {
  status: DependencyState;
  detail?: string;
}
