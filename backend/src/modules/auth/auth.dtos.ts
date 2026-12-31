import type { UserAccountStatus, UserEntity } from './auth.types.js';

export interface UserResponseDto {
  id: string;
  email: string;
  displayName: string;
  emailVerified: boolean;
  status: UserAccountStatus;
  createdAt: string;
}

export interface RegisterResponseDto {
  email: string;
  maskedEmail: string;
  expiresInSeconds: number;
  resendCooldownSeconds: number;
}

export interface ResendVerificationResponseDto {
  sent: boolean;
  resendCooldownSeconds: number;
}

export interface AuthSessionResponseDto {
  user: UserResponseDto;
  accessToken: string;
  csrfToken: string;
}

export interface CsrfTokenResponseDto {
  csrfToken: string;
}

export interface MeResponseDto {
  user: UserResponseDto;
}

export interface LogoutResponseDto {
  loggedOut: boolean;
}

export interface LogoutAllResponseDto {
  revokedCount: number;
}

export interface ForgotPasswordResponseDto {
  expiresInSeconds: number;
  resendCooldownSeconds: number;
}

export interface VerifyPasswordResetOtpResponseDto {
  resetToken: string;
  expiresInSeconds: number;
}

export interface ResetPasswordResponseDto {
  reset: boolean;
}

export function toUserResponseDto(user: UserEntity): UserResponseDto {
  return {
    id: user.id,
    email: user.normalizedEmail,
    displayName: user.displayName,
    emailVerified: user.emailVerified,
    status: user.status,
    createdAt: user.createdAt.toISOString(),
  };
}
