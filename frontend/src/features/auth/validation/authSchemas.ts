import { z } from 'zod';

export const AUTH_VALIDATION_RULES = {
  DISPLAY_NAME_MIN_LENGTH: 2,
  DISPLAY_NAME_MAX_LENGTH: 50,
  EMAIL_MAX_LENGTH: 254,
  PASSWORD_MIN_LENGTH: 8,
  PASSWORD_MAX_LENGTH: 128,
  OTP_LENGTH: 6,
} as const;

export const emailSchema = z
  .string()
  .trim()
  .min(1, 'Email is required')
  .max(
    AUTH_VALIDATION_RULES.EMAIL_MAX_LENGTH,
    `Email must be at most ${AUTH_VALIDATION_RULES.EMAIL_MAX_LENGTH} characters`,
  )
  .email('Enter a valid email address')
  .transform((value) => value.toLowerCase());

export const displayNameSchema = z
  .string()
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
  .string()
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
  .string()
  .trim()
  .regex(/^\d{6}$/, 'Verification code must be a 6-digit number');

const confirmPasswordSchema = z.string().min(1, 'Please confirm your password');

export const registerFormSchema = z
  .object({
    displayName: displayNameSchema,
    email: emailSchema,
    password: passwordPolicySchema,
    confirmPassword: confirmPasswordSchema,
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });

export const verifyEmailFormSchema = z.object({
  email: emailSchema,
  otp: otpCodeSchema,
});

export const loginFormSchema = z.object({
  email: emailSchema,
  password: z
    .string()
    .min(1, 'Password is required')
    .max(
      AUTH_VALIDATION_RULES.PASSWORD_MAX_LENGTH,
      `Password must be at most ${AUTH_VALIDATION_RULES.PASSWORD_MAX_LENGTH} characters`,
    ),
});

export const forgotPasswordFormSchema = z.object({
  email: emailSchema,
});

export const verifyPasswordResetOtpFormSchema = z.object({
  otp: otpCodeSchema,
});

export const resetPasswordFormSchema = z
  .object({
    password: passwordPolicySchema,
    confirmPassword: confirmPasswordSchema,
  })
  .refine((data) => data.password === data.confirmPassword, {
    path: ['confirmPassword'],
    message: 'Passwords do not match',
  });

export type RegisterFormValues = z.infer<typeof registerFormSchema>;
export type VerifyEmailFormValues = z.infer<typeof verifyEmailFormSchema>;
export type LoginFormValues = z.infer<typeof loginFormSchema>;
export type ForgotPasswordFormValues = z.infer<typeof forgotPasswordFormSchema>;
export type VerifyPasswordResetOtpFormValues = z.infer<typeof verifyPasswordResetOtpFormSchema>;
export type ResetPasswordFormValues = z.infer<typeof resetPasswordFormSchema>;
