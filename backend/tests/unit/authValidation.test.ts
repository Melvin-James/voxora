import { describe, expect, it } from 'vitest';
import {
  forgotPasswordBodySchema,
  loginBodySchema,
  registerBodySchema,
  resendPasswordResetOtpBodySchema,
  resendVerificationBodySchema,
  resetPasswordBodySchema,
  verifyEmailBodySchema,
  verifyPasswordResetOtpBodySchema,
} from '../../src/modules/auth/auth.validators.js';

describe('Auth Zod Validation Schemas', () => {
  it('validates and normalizes registration inputs and rejects weak passwords or extra fields', () => {
    const valid = registerBodySchema.safeParse({
      displayName: '  Alex Rivera  ',
      email: '  Alex.Rivera+test@Example.COM  ',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
    });

    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.displayName).toBe('Alex Rivera');
      expect(valid.data.email).toBe('alex.rivera+test@example.com');
    }

    const mismatch = registerBodySchema.safeParse({
      displayName: 'Alex',
      email: 'alex@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'DifferentPassword!1',
    });
    expect(mismatch.success).toBe(false);
    if (!mismatch.success) {
      expect(mismatch.error.issues[0]?.path).toEqual(['confirmPassword']);
    }

    const weakCases = [
      'Short!1', // < 8 chars
      'lowercaseonly!1', // no uppercase
      'UPPERCASEONLY!1', // no lowercase
      'NoDigitsHere!', // no digit
      'NoSpecialChar1', // no special character
    ];
    for (const badPassword of weakCases) {
      const res = registerBodySchema.safeParse({
        displayName: 'Alex',
        email: 'alex@example.com',
        password: badPassword,
        confirmPassword: badPassword,
      });
      expect(res.success).toBe(false);
    }

    const extraField = registerBodySchema.safeParse({
      displayName: 'Alex',
      email: 'alex@example.com',
      password: 'StrongPassword!1',
      confirmPassword: 'StrongPassword!1',
      role: 'admin',
    });
    expect(extraField.success).toBe(false);
  });

  it('enforces displayName length boundaries and OTP 6-digit format', () => {
    expect(
      registerBodySchema.safeParse({
        displayName: 'A',
        email: 'alex@example.com',
        password: 'StrongPassword!1',
        confirmPassword: 'StrongPassword!1',
      }).success,
    ).toBe(false);

    expect(
      registerBodySchema.safeParse({
        displayName: 'A'.repeat(51),
        email: 'alex@example.com',
        password: 'StrongPassword!1',
        confirmPassword: 'StrongPassword!1',
      }).success,
    ).toBe(false);

    expect(
      verifyEmailBodySchema.safeParse({
        email: '  USER@Example.COM ',
        otp: ' 012345 ',
      }),
    ).toMatchObject({
      success: true,
      data: { email: 'user@example.com', otp: '012345' },
    });

    for (const badOtp of ['12345', '1234567', '12a456', '']) {
      expect(
        verifyEmailBodySchema.safeParse({
          email: 'user@example.com',
          otp: badOtp,
        }).success,
      ).toBe(false);
    }
  });

  it('validates login and resend schemas strictly', () => {
    expect(
      loginBodySchema.safeParse({
        email: '  USER@Example.com ',
        password: 'anything',
      }),
    ).toMatchObject({
      success: true,
      data: { email: 'user@example.com', password: 'anything' },
    });

    expect(
      resendVerificationBodySchema.safeParse({
        email: 'user@example.com',
        injected: true,
      }).success,
    ).toBe(false);
  });

  it('validates forgot-password, reset-otp, and reset-password schemas strictly', () => {
    expect(forgotPasswordBodySchema.safeParse({ email: '  USER@Example.com ' })).toMatchObject({
      success: true,
      data: { email: 'user@example.com' },
    });
    expect(
      resendPasswordResetOtpBodySchema.safeParse({ email: 'user@example.com', extra: 1 }).success,
    ).toBe(false);

    expect(
      verifyPasswordResetOtpBodySchema.safeParse({
        email: '  USER@Example.com ',
        otp: ' 654321 ',
      }),
    ).toMatchObject({
      success: true,
      data: { email: 'user@example.com', otp: '654321' },
    });

    const mismatch = resetPasswordBodySchema.safeParse({
      email: 'user@example.com',
      resetToken: 'opaque-reset-token',
      password: 'NewStrongPassword!1',
      confirmPassword: 'DifferentPassword!1',
    });
    expect(mismatch.success).toBe(false);
    if (!mismatch.success) {
      expect(mismatch.error.issues[0]?.path).toEqual(['confirmPassword']);
    }

    const validReset = resetPasswordBodySchema.safeParse({
      email: '  USER@Example.com ',
      resetToken: '  opaque-reset-token  ',
      password: 'NewStrongPassword!1',
      confirmPassword: 'NewStrongPassword!1',
    });
    expect(validReset).toMatchObject({
      success: true,
      data: {
        email: 'user@example.com',
        resetToken: 'opaque-reset-token',
        password: 'NewStrongPassword!1',
        confirmPassword: 'NewStrongPassword!1',
      },
    });
  });
});
