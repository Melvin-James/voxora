import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '@/app/providers/AppProviders';
import { routes } from '@/app/router/router';
import { setupStore } from '@/app/store/store';
import { setPendingVerification } from '@/features/auth/authSlice';
import { API_BASE, mockAuthenticatedUser } from '../mocks/handlers';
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

describe('Frontend Authentication Forms, Validation & Toast Notifications', () => {
  it('validates registration form fields inline, blocks invalid submission, handles 409, and completes registration flow', async () => {
    const user = userEvent.setup();
    renderAppAt(['/register']);

    expect(await screen.findByRole('heading', { name: /Join Voxora/i })).toBeInTheDocument();

    // Submit empty invalid form -> inline field errors appear, no success toast
    await user.click(screen.getByRole('button', { name: /Create account/i }));
    expect(
      await screen.findByText(/Display name must be at least 2 characters/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Email is required/i)).toBeInTheDocument();
    expect(screen.getByText(/Password must be at least 8 characters/i)).toBeInTheDocument();

    // Mismatched confirmation password
    await user.type(screen.getByLabelText(/Display name/i), 'Alex Rivera');
    await user.type(screen.getByLabelText(/Email address/i), 'alex@example.com');
    await user.type(screen.getByLabelText(/^Password/i), 'StrongPassword!1');
    await user.type(screen.getByLabelText(/Confirm password/i), 'Mismatch!1');
    await user.click(screen.getByRole('button', { name: /Create account/i }));
    expect(await screen.findByText(/Passwords do not match/i)).toBeInTheDocument();

    // Server 409 conflict displays inline error alert
    server.use(
      http.post(`${API_BASE}/auth/register`, () => {
        return HttpResponse.json(
          {
            success: false,
            message: 'An account with this email already exists',
            error: { code: 'EMAIL_ALREADY_REGISTERED' },
          },
          { status: 409 },
        );
      }),
    );

    const confirmInput = screen.getByLabelText(/Confirm password/i);
    await user.clear(confirmInput);
    await user.type(confirmInput, 'StrongPassword!1');
    await user.click(screen.getByRole('button', { name: /Create account/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /An account with this email already exists/i,
    );

    // Successful registration -> toast shown, navigated to /verify-email, NOT authenticated
    server.use(
      http.post(`${API_BASE}/auth/register`, () => {
        return HttpResponse.json(
          {
            success: true,
            message: 'Registration initiated',
            data: {
              email: 'alex@example.com',
              maskedEmail: 'al***@example.com',
              expiresInSeconds: 600,
              resendCooldownSeconds: 60,
            },
          },
          { status: 201 },
        );
      }),
    );

    await user.click(screen.getByRole('button', { name: /Create account/i }));

    expect(
      await screen.findByRole('heading', { name: /Enter verification code/i }),
    ).toBeInTheDocument();
    expect(screen.getByText(/al\*\*\*@example\.com/i)).toBeInTheDocument();
    expect(await screen.findByText(/Verification code sent/i)).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('supports OTP validation, paste, resend cooldown, error states, and successful verification', async () => {
    const user = userEvent.setup();
    const { store } = renderAppAt(['/verify-email']);

    store.dispatch(
      setPendingVerification({
        email: 'alex@example.com',
        maskedEmail: 'al***@example.com',
        expiresAtMs: Date.now() + 600_000,
        resendAvailableAtMs: Date.now() - 1000,
      }),
    );

    expect(
      await screen.findByRole('heading', { name: /Enter verification code/i }),
    ).toBeInTheDocument();

    const otpInput = screen.getByLabelText(/6-digit verification code/i);
    await user.type(otpInput, '123');
    await user.click(screen.getByRole('button', { name: /Verify & continue/i }));
    expect(
      await screen.findByText(/Verification code must be a 6-digit number/i),
    ).toBeInTheDocument();

    // Resend OTP works and disables button during cooldown
    server.use(
      http.post(`${API_BASE}/auth/resend-verification`, () => {
        return HttpResponse.json({
          success: true,
          message: 'Resent',
          data: { sent: true, resendCooldownSeconds: 60 },
        });
      }),
    );
    await user.click(screen.getByRole('button', { name: /Resend code/i }));
    expect(await screen.findByText(/A new verification code has been sent/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Resend in/i })).toBeDisabled();

    // Invalid OTP error from backend
    server.use(
      http.post(`${API_BASE}/auth/verify-email`, () => {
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

    await user.click(screen.getByRole('button', { name: /Verify & continue/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Invalid verification code/i);

    // Valid OTP verification establishes session and redirects to /dashboard
    server.use(
      http.post(`${API_BASE}/auth/verify-email`, () => {
        return HttpResponse.json({
          success: true,
          message: 'Email verified successfully',
          data: {
            user: mockAuthenticatedUser,
            accessToken: 'jwt-access-token',
            csrfToken: 'csrf-token-1',
          },
        });
      }),
    );

    await user.click(screen.getByRole('button', { name: /Verify & continue/i }));
    expect(
      await screen.findByRole('heading', { name: /Welcome, Alex Rivera/i }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/Email verified\. Welcome to Voxora!/i)).toBeInTheDocument();
    expect(store.getState().auth.accessToken).toBe('jwt-access-token');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('validates login form, handles invalid credentials and unverified accounts, and logs in successfully', async () => {
    const user = userEvent.setup();
    const { store } = renderAppAt(['/login']);

    expect(await screen.findByRole('heading', { name: /Sign in to Voxora/i })).toBeInTheDocument();

    // Password visibility toggle works accessibly
    const passwordInput = screen.getByLabelText(/^Password/i);
    expect(passwordInput).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', { name: /Show password/i }));
    expect(passwordInput).toHaveAttribute('type', 'text');

    // Invalid credentials show inline error
    server.use(
      http.post(`${API_BASE}/auth/login`, () => {
        return HttpResponse.json(
          {
            success: false,
            message: 'Invalid email or password',
            error: { code: 'INVALID_CREDENTIALS' },
          },
          { status: 401 },
        );
      }),
    );

    await user.type(screen.getByLabelText(/Email address/i), 'alex@example.com');
    await user.type(passwordInput, 'WrongPass!1');
    await user.click(screen.getByRole('button', { name: /Sign in/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Invalid email or password/i);

    // Unverified email redirects to /verify-email
    server.use(
      http.post(`${API_BASE}/auth/login`, () => {
        return HttpResponse.json(
          {
            success: false,
            message: 'Please verify your email address before signing in',
            error: {
              code: 'EMAIL_NOT_VERIFIED',
              details: { email: 'alex@example.com', maskedEmail: 'al***@example.com' },
            },
          },
          { status: 403 },
        );
      }),
    );

    await user.click(screen.getByRole('button', { name: /Sign in/i }));
    expect(
      await screen.findByRole('heading', { name: /Enter verification code/i }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText(/Please verify your email address to continue/i),
    ).toBeInTheDocument();

    // Navigate back to login and succeed
    await user.click(screen.getByRole('link', { name: /Sign in/i }));
    server.use(
      http.post(`${API_BASE}/auth/login`, () => {
        return HttpResponse.json({
          success: true,
          message: 'Logged in successfully',
          data: {
            user: mockAuthenticatedUser,
            accessToken: 'login-access-token',
            csrfToken: 'login-csrf-token',
          },
        });
      }),
    );

    await user.type(screen.getByLabelText(/Email address/i), 'alex@example.com');
    await user.type(screen.getByLabelText(/^Password/i), 'StrongPassword!1');
    await user.click(screen.getByRole('button', { name: /Sign in/i }));

    await waitFor(() => {
      expect(store.getState().auth.status).toBe('authenticated');
    });
    expect(
      await screen.findByRole('heading', { name: /Welcome, Alex Rivera/i }),
    ).toBeInTheDocument();
    expect(await screen.findByText(/Signed in successfully/i)).toBeInTheDocument();
  });
});
