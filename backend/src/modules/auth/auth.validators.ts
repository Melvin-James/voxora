import { z } from 'zod';
import { normalizeEmail } from '../../common/utils/email.js';

export const AUTH_VALIDATION_RULES = {
  DISPLAY_NAME_MIN_LENGTH: 2,
  DISPLAY_NAME_MAX_LENGTH: 50,
  EMAIL_MAX_LENGTH: 254,
  PASSWORD_MIN_LENGTH: 8,
  PASSWORD_MAX_LENGTH: 128,
  OTP_LENGTH: 6,
} as const;

export const emailSchema = z
  .string({ error: 'Email is required' })
  .trim()
  .min(1, 'Email is required')
  .max(
    AUTH_VALIDATION_RULES.EMAIL_MAX_LENGTH,
    `Email must be at most ${AUTH_VALIDATION_RULES.EMAIL_MAX_LENGTH} characters`,
  )
  .email('Enter a valid email address')
  .transform((value) => normalizeEmail(value));

export const displayNameSchema = z
  .string({ error: 'Display name is required' })
  .trim()
  .min(
    AUTH_VALIDATION_RULES.DISPLAY_NAME_MIN_LENGTH,
    `Display name must be at least ${AUTH_VALIDATION_RULES.DISPLAY_NAME_MIN_LENGTH} characters`,
  )
  .max(
    AUTH_VALIDATION_RULES.DISPLAY_NAME_MAX_LENGTH,
    `Display name must be at most ${AUTH_VALIDATION_RULES.DISPLAY_NAME_MAX_LENGTH} characters`,
  );

export const passwordPolicySchema = z
  .string({ error: 'Password is required' })
  .min(
    AUTH_VALIDATION_RULES.PASSWORD_MIN_LENGTH,
    `Password must be at least ${AUTH_VALIDATION_RULES.PASSWORD_MIN_LENGTH} characters`,
  )
  .max(
    AUTH_VALIDATION_RULES.PASSWORD_MAX_LENGTH,
    `Password must be at most ${AUTH_VALIDATION_RULES.PASSWORD_MAX_LENGTH} characters`,
  )
  .regex(/[A-Z]/, 'Password must include at least one uppercase letter')
  .regex(/[a-z]/, 'Password must include at least one lowercase letter')
  .regex(/[0-9]/, 'Password must include at least one number')
  .regex(/[^A-Za-z0-9]/, 'Password must include at least one special character');

export const otpCodeSchema = z
  .string({ error: 'Verification code is required' })
  .trim()
  .regex(/^\d{6}$/, 'Verification code must be a 6-digit number');

const confirmPasswordSchema = z
  .string({ error: 'Password confirmation is required' })
  .min(1, 'Please confirm your password');

export const registerBodySchema = z
  .strictObject({
    displayName: displayNameSchema,
    email: emailSchema,
    password: passwordPolicySchema,
    confirmPassword: confirmPasswordSchema,
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });

export const verifyEmailBodySchema = z.strictObject({
  email: emailSchema,
  otp: otpCodeSchema,
});

export const resendVerificationBodySchema = z.strictObject({
  email: emailSchema,
});

export const loginBodySchema = z.strictObject({
  email: emailSchema,
  password: z
    .string({ error: 'Password is required' })
    .min(1, 'Password is required')
    .max(
      AUTH_VALIDATION_RULES.PASSWORD_MAX_LENGTH,
      `Password must be at most ${AUTH_VALIDATION_RULES.PASSWORD_MAX_LENGTH} characters`,
    ),
});

export const forgotPasswordBodySchema = z.strictObject({
  email: emailSchema,
});

export const verifyPasswordResetOtpBodySchema = z.strictObject({
  email: emailSchema,
  otp: otpCodeSchema,
});

export const resendPasswordResetOtpBodySchema = z.strictObject({
  email: emailSchema,
});

export const resetPasswordBodySchema = z
  .strictObject({
    email: emailSchema,
    resetToken: z
      .string({ error: 'Reset token is required' })
      .trim()
      .min(1, 'Reset token is required')
      .max(512, 'Reset token is invalid'),
    password: passwordPolicySchema,
    confirmPassword: confirmPasswordSchema,
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });

export type RegisterRequestDto = z.infer<typeof registerBodySchema>;
export type VerifyEmailRequestDto = z.infer<typeof verifyEmailBodySchema>;
export type ResendVerificationRequestDto = z.infer<typeof resendVerificationBodySchema>;
export type LoginRequestDto = z.infer<typeof loginBodySchema>;
export type ForgotPasswordRequestDto = z.infer<typeof forgotPasswordBodySchema>;
export type VerifyPasswordResetOtpRequestDto = z.infer<typeof verifyPasswordResetOtpBodySchema>;
export type ResendPasswordResetOtpRequestDto = z.infer<typeof resendPasswordResetOtpBodySchema>;
export type ResetPasswordRequestDto = z.infer<typeof resetPasswordBodySchema>;
