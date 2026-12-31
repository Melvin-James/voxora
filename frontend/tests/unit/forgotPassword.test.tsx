import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { routes } from '@/app/router/router';
import { setupStore } from '@/app/store/store';
import { API_BASE } from '../mocks/handlers';
import { server } from '../setup';

function renderAppAt(initialEntries: string[]) {
  const store = setupStore();
  const router = createMemoryRouter(routes, { initialEntries });

  const view = render(
    <AppProviders store={store}>
      <RouterProvider router={router} />
    </AppProviders>,
  );

  return { store, router, ...view };
}

describe('Forgot Password & Password Reset Flow', () => {
  it('supports login navigation, validation, resend countdown, memory-only reset token, and password reset redirect', async () => {
    const user = userEvent.setup();
    renderAppAt(['/login']);

    // 1. Navigate from Login -> Forgot password?
    const forgotLink = await screen.findByRole('link', { name: /Forgot password\?/i });
    await user.click(forgotLink);
    expect(
      await screen.findByRole('heading', { name: /Reset your password/i }),
    ).toBeInTheDocument();

    // 2. Email validation
    await user.click(screen.getByRole('button', { name: /Send reset code/i }));
    expect(await screen.findByText(/Email is required/i)).toBeInTheDocument();

    await user.type(screen.getByLabelText(/Email address/i), 'bad-email');
    await user.click(screen.getByRole('button', { name: /Send reset code/i }));
    expect(await screen.findByText(/Enter a valid email address/i)).toBeInTheDocument();

    // 3. Submit valid email -> loading state + generic confirmation + Step 2
    let resolveForgot!: () => void;
    server.use(
      http.post(`${API_BASE}/auth/forgot-password`, async () => {
        await new Promise<void>((resolve) => {
          resolveForgot = resolve;
        });
        return HttpResponse.json(
          {
            success: true,
            message:
              'If an account exists for this email, password reset instructions will be sent.',
            data: {
              expiresInSeconds: 600,
              resendCooldownSeconds: 0,
            },
          },
          { status: 202 },
        );
      }),
    );

    const emailInput = screen.getByLabelText(/Email address/i);
    await user.clear(emailInput);
    await user.type(emailInput, 'alex@example.com');
    const sendButton = screen.getByRole('button', { name: /Send reset code/i });
    await user.click(sendButton);

    await waitFor(() => {
      expect(sendButton).toBeDisabled();
    });
    resolveForgot();

    expect(await screen.findByRole('heading', { name: /Enter reset code/i })).toBeInTheDocument();
    expect(screen.getAllByText(/If an account exists for/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('alex@example.com')).toBeInTheDocument();

    // 4. Resend OTP triggers cooldown countdown
    server.use(
      http.post(`${API_BASE}/auth/resend-password-reset-otp`, () => {
        return HttpResponse.json(
          {
            success: true,
            message:
              'If an account exists for this email, password reset instructions will be sent.',
            data: {
              expiresInSeconds: 600,
              resendCooldownSeconds: 60,
            },
          },
          { status: 202 },
        );
      }),
    );
    await user.click(screen.getByRole('button', { name: /Resend code/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Resend in/i })).toBeDisabled();
    });

    // 5. OTP validation, paste, and API error handling
    const otpInput = screen.getByLabelText(/6-digit verification code/i);
    await user.type(otpInput, '123');
    await user.click(screen.getByRole('button', { name: /Verify code/i }));
    expect(
      await screen.findByText(/Verification code must be a 6-digit number/i),
    ).toBeInTheDocument();

    server.use(
      http.post(`${API_BASE}/auth/verify-password-reset-otp`, () => {
        return HttpResponse.json(
          {
            success: false,
            message: 'Invalid verification code. 4 attempts remaining.',
            error: { code: 'OTP_INVALID' },
          },
          { status: 400 },
        );
      }),
    );

    await user.clear(otpInput);
    await user.click(otpInput);
    await user.paste('123 456');
    expect(otpInput).toHaveValue('123456');

    await user.click(screen.getByRole('button', { name: /Verify code/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Invalid verification code/i);

    // 6. Valid OTP -> resetToken returned and stored ONLY in memory
    const issuedResetToken = 'memory-only-reset-grant-token';
    server.use(
      http.post(`${API_BASE}/auth/verify-password-reset-otp`, () => {
        return HttpResponse.json({
          success: true,
          message: 'Verification successful.',
          data: {
            resetToken: issuedResetToken,
            expiresInSeconds: 300,
          },
        });
      }),
    );

    await user.click(screen.getByRole('button', { name: /Verify code/i }));
    expect(await screen.findByRole('heading', { name: /Set new password/i })).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(window.location.search).toBe('');

    // 7. Password policy, show/hide toggle, and mismatch validation
    const newPasswordInput = screen.getByLabelText(/^New password/i);
    const confirmPasswordInput = screen.getByLabelText(/Confirm new password/i);
    expect(newPasswordInput).toHaveAttribute('type', 'password');

    const toggleButtons = screen.getAllByRole('button', { name: /Show password/i });
    await user.click(toggleButtons[0]!);
    expect(newPasswordInput).toHaveAttribute('type', 'text');

    await user.type(newPasswordInput, 'weak');
    await user.click(screen.getByRole('button', { name: /Reset password/i }));
    expect(await screen.findByText(/Password must be at least 8 characters/i)).toBeInTheDocument();

    await user.clear(newPasswordInput);
    await user.type(newPasswordInput, 'NewStrongPass!1');
    await user.type(confirmPasswordInput, 'MismatchPass!1');
    await user.click(screen.getByRole('button', { name: /Reset password/i }));
    expect(await screen.findByText(/Passwords do not match/i)).toBeInTheDocument();

    // 8. Submit valid password reset -> sends resetToken and redirects to /login
    let capturedBody: Record<string, unknown> | null = null;
    server.use(
      http.post(`${API_BASE}/auth/reset-password`, async ({ request }) => {
        capturedBody = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({
          success: true,
          message: 'Password reset successful. Please sign in with your new password.',
          data: { reset: true },
        });
      }),
    );

    await user.clear(confirmPasswordInput);
    await user.type(confirmPasswordInput, 'NewStrongPass!1');
    await user.click(screen.getByRole('button', { name: /Reset password/i }));

    expect(await screen.findByRole('heading', { name: /Sign in to Voxora/i })).toBeInTheDocument();
    expect(
      await screen.findByText(
        /Password reset successful\. Please sign in with your new password\./i,
      ),
    ).toBeInTheDocument();
    expect(capturedBody).toEqual({
      email: 'alex@example.com',
      resetToken: issuedResetToken,
      password: 'NewStrongPass!1',
      confirmPassword: 'NewStrongPass!1',
    });
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('handles rate limit toast and back-to-email navigation cleanly', async () => {
    const user = userEvent.setup();
    renderAppAt(['/forgot-password']);

    expect(
      await screen.findByRole('heading', { name: /Reset your password/i }),
    ).toBeInTheDocument();

    server.use(
      http.post(`${API_BASE}/auth/forgot-password`, () => {
        return HttpResponse.json(
          {
            success: false,
            message: 'Too many requests. Please try again later.',
            error: { code: 'RATE_LIMIT_EXCEEDED' },
          },
          { status: 429 },
        );
      }),
    );

    await user.type(screen.getByLabelText(/Email address/i), 'alex@example.com');
    await user.click(screen.getByRole('button', { name: /Send reset code/i }));
    expect(
      await screen.findByText(/Too many requests\. Please try again later\./i),
    ).toBeInTheDocument();

    // Advance to Step 2 and return via Change email
    server.use(
      http.post(`${API_BASE}/auth/forgot-password`, () => {
        return HttpResponse.json(
          {
            success: true,
            message:
              'If an account exists for this email, password reset instructions will be sent.',
            data: { expiresInSeconds: 600, resendCooldownSeconds: 60 },
          },
          { status: 202 },
        );
      }),
    );

    await user.click(screen.getByRole('button', { name: /Send reset code/i }));
    expect(await screen.findByRole('heading', { name: /Enter reset code/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Change email/i }));
    expect(
      await screen.findByRole('heading', { name: /Reset your password/i }),
    ).toBeInTheDocument();
  });
});
