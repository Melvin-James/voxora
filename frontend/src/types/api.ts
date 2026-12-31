export interface ApiSuccessResponse<T> {
  success: true;
  message: string;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiValidationDetail {
  location?: 'body' | 'params' | 'query';
  path: string;
  message: string;
}

export interface ApiErrorResponse {
  success: false;
  message: string;
  error: {
    code: string;
    details?: unknown;
  };
}

export interface HealthStatusData {
  status: 'ok';
  service: string;
  environment: string;
  uptimeSeconds: number;
  timestamp: string;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  status: 'pending_verification' | 'active' | 'suspended';
  createdAt: string;
}

export interface RegisterResponseData {
  email: string;
  maskedEmail: string;
  expiresInSeconds: number;
  resendCooldownSeconds: number;
}

export interface ResendVerificationResponseData {
  sent: boolean;
  resendCooldownSeconds: number;
}

export interface AuthSessionResponseData {
  user: AuthUser;
  accessToken: string;
  csrfToken: string;
}

export interface CsrfTokenResponseData {
  csrfToken: string;
}

export interface MeResponseData {
  user: AuthUser;
}

export interface LogoutResponseData {
  loggedOut: boolean;
}

export interface LogoutAllResponseData {
  revokedCount: number;
}

export interface ForgotPasswordResponseData {
  expiresInSeconds: number;
  resendCooldownSeconds: number;
}

export interface VerifyPasswordResetOtpResponseData {
  resetToken: string;
  expiresInSeconds: number;
}

export interface ResetPasswordResponseData {
  reset: boolean;
}
