import { expect, test } from '@playwright/test';

const BACKEND_BASE = `http://localhost:${process.env.E2E_BACKEND_PORT || '4000'}`;

async function fetchLatestOtp(email: string): Promise<string> {
  const response = await fetch(
    `${BACKEND_BASE}/__test/latest-otp?email=${encodeURIComponent(email)}`,
  );
  if (!response.ok) {
    throw new Error(`Failed to fetch test OTP for ${email}: ${response.status}`);
  }
  const body = (await response.json()) as { otp: string };
  return body.otp;
}

test.describe('Authentication & Email OTP Verification E2E Journeys', () => {
  test.beforeEach(async () => {
    const resetRes = await fetch(`${BACKEND_BASE}/__test/reset`, { method: 'POST' });
    expect(resetRes.ok).toBe(true);
  });

  test('completes full registration -> OTP verification -> protected dashboard -> reload session restoration -> logout -> protected guard', async ({
    page,
  }) => {
    // 1. Unauthenticated visitor cannot access protected dashboard
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: /Sign in to Voxora/i })).toBeVisible();

    // 2. Navigate to registration
    await page.getByRole('link', { name: /Create an account/i }).click();
    await expect(page).toHaveURL(/\/register$/);

    // 3. Negative registration validation
    await page.getByRole('button', { name: /Create account/i }).click();
    await expect(page.getByText(/Display name must be at least 2 characters/i)).toBeVisible();

    // 4. Submit valid registration details
    const email = 'e2e.user@example.com';
    await page.getByLabel(/Display name/i).fill('E2E User');
    await page.getByLabel(/Email address/i).fill(email);
    await page.getByLabel(/^Password/i).fill('StrongPassword!1');
    await page.getByLabel(/Confirm password/i).fill('StrongPassword!1');
    await page.getByRole('button', { name: /Create account/i }).click();

    // 5. Reaches OTP verification screen with toast & masked email
    await expect(page).toHaveURL(/\/verify-email$/);
    await expect(page.getByRole('heading', { name: /Enter verification code/i })).toBeVisible();
    await expect(page.getByText(/e2\*\*\*@example\.com/i)).toBeVisible();

    // 6. Negative OTP scenario: wrong OTP fails cleanly
    const realOtp = await fetchLatestOtp(email);
    const wrongOtp = realOtp === '000000' ? '111111' : '000000';
    await page.getByLabel(/6-digit verification code/i).fill(wrongOtp);
    await page.getByRole('button', { name: /Verify & continue/i }).click();
    await expect(page.getByRole('alert')).toContainText(/Invalid verification code/i);

    // 7. Enter valid OTP -> verified -> authenticated session on /dashboard
    await page.getByLabel(/6-digit verification code/i).fill(realOtp);
    await page.getByRole('button', { name: /Verify & continue/i }).click();

    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: /Welcome, E2E User/i })).toBeVisible();
    await expect(page.getByText(email)).toBeVisible();
    await expect(page.getByText('connected', { exact: true })).toBeVisible();

    // Verify no secrets/tokens persisted in localStorage or sessionStorage
    const storageSizes = await page.evaluate(() => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length,
    }));
    expect(storageSizes).toEqual({ local: 0, session: 0 });

    // 8. Reload browser -> session restored automatically via HttpOnly refresh cookie
    await page.reload();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: /Welcome, E2E User/i })).toBeVisible();
    await expect(page.getByText('connected', { exact: true })).toBeVisible();

    // 9. Logout -> redirected to /login and protected page is no longer accessible
    await page
      .getByRole('button', { name: /^Sign out$/i })
      .first()
      .click();
    await expect(page).toHaveURL(/\/login$/);

    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login$/);
  });

  test('handles expired OTP, resend recovery, and invalid login credentials', async ({ page }) => {
    const email = 'expiry.e2e@example.com';

    await page.goto('/register');
    await page.getByLabel(/Display name/i).fill('Expiry Tester');
    await page.getByLabel(/Email address/i).fill(email);
    await page.getByLabel(/^Password/i).fill('StrongPassword!1');
    await page.getByLabel(/Confirm password/i).fill('StrongPassword!1');
    await page.getByRole('button', { name: /Create account/i }).click();

    await expect(page).toHaveURL(/\/verify-email$/);
    const firstOtp = await fetchLatestOtp(email);

    // Advance test server clock past 10-minute OTP expiry
    const advanceRes = await fetch(`${BACKEND_BASE}/__test/advance-time`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ seconds: 605 }),
    });
    expect(advanceRes.ok).toBe(true);

    await page.getByLabel(/6-digit verification code/i).fill(firstOtp);
    await page.getByRole('button', { name: /Verify & continue/i }).click();
    await expect(page.getByRole('alert')).toContainText(/expired/i);

    // Request a new OTP -> verify -> sign out -> test invalid login
    await page.getByRole('button', { name: /Resend code/i }).click();
    await expect(page.getByText(/A new verification code has been sent/i)).toBeVisible();

    const secondOtp = await fetchLatestOtp(email);
    await page.getByLabel(/6-digit verification code/i).fill(secondOtp);
    await page.getByRole('button', { name: /Verify & continue/i }).click();
    await expect(page).toHaveURL(/\/dashboard$/);

    await page
      .getByRole('button', { name: /^Sign out$/i })
      .first()
      .click();
    await expect(page).toHaveURL(/\/login$/);

    await page.getByLabel(/Email address/i).fill(email);
    await page.getByLabel(/^Password/i).fill('WrongPassword!1');
    await page.getByRole('button', { name: /Sign in/i }).click();
    await expect(page.getByRole('alert')).toContainText(/Invalid email or password/i);

    await page.getByLabel(/^Password/i).fill('StrongPassword!1');
    await page.getByRole('button', { name: /Sign in/i }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('completes full forgot-password -> OTP verify -> password reset -> rejects old password -> signs in with new password', async ({
    page,
  }) => {
    const email = 'reset.e2e@example.com';

    // 1. Register and verify an account first, then sign out to /login
    await page.goto('/register');
    await page.getByLabel(/Display name/i).fill('Reset E2E User');
    await page.getByLabel(/Email address/i).fill(email);
    await page.getByLabel(/^Password/i).fill('OldPassword!1');
    await page.getByLabel(/Confirm password/i).fill('OldPassword!1');
    await page.getByRole('button', { name: /Create account/i }).click();

    await expect(page).toHaveURL(/\/verify-email$/);
    const regOtp = await fetchLatestOtp(email);
    await page.getByLabel(/6-digit verification code/i).fill(regOtp);
    await page.getByRole('button', { name: /Verify & continue/i }).click();
    await expect(page).toHaveURL(/\/dashboard$/);

    await page
      .getByRole('button', { name: /^Sign out$/i })
      .first()
      .click();
    await expect(page).toHaveURL(/\/login$/);

    // 2. Open Forgot password? from Login
    await page.getByRole('link', { name: /Forgot password\?/i }).click();
    await expect(page).toHaveURL(/\/forgot-password$/);

    // 3. Submit registered email to request reset OTP
    await page.getByLabel(/Email address/i).fill(email);
    await page.getByRole('button', { name: /Send reset code/i }).click();
    await expect(page.getByRole('heading', { name: /Enter reset code/i })).toBeVisible();

    // 4. Invalid OTP fails inline cleanly
    const resetOtp = await fetchLatestOtp(email);
    const wrongOtp = resetOtp === '000000' ? '111111' : '000000';
    await page.getByLabel(/6-digit verification code/i).fill(wrongOtp);
    await page.getByRole('button', { name: /Verify code/i }).click();
    await expect(page.getByRole('alert')).toContainText(/Invalid verification code/i);

    // 5. Valid OTP authorizes password reset step
    await page.getByLabel(/6-digit verification code/i).fill(resetOtp);
    await page.getByRole('button', { name: /Verify code/i }).click();
    await expect(page.getByRole('heading', { name: /Set new password/i })).toBeVisible();

    // 6. Mismatched confirm password fails inline
    await page.getByLabel(/^New password/i).fill('NewPassword!2');
    await page.getByLabel(/Confirm new password/i).fill('Mismatch!2');
    await page.getByRole('button', { name: /Reset password/i }).click();
    await expect(page.getByText(/Passwords do not match/i)).toBeVisible();

    // 7. Confirm matching strong password -> resets and redirects to /login
    await page.getByLabel(/Confirm new password/i).fill('NewPassword!2');
    await page.getByRole('button', { name: /Reset password/i }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByText(/Password reset successful/i)).toBeVisible();

    // Reset grant must never touch localStorage or sessionStorage
    const storageSizes = await page.evaluate(() => ({
      local: window.localStorage.length,
      session: window.sessionStorage.length,
    }));
    expect(storageSizes).toEqual({ local: 0, session: 0 });

    // 8. Old password is rejected
    await page.getByLabel(/Email address/i).fill(email);
    await page.getByLabel(/^Password/i).fill('OldPassword!1');
    await page.getByRole('button', { name: /Sign in/i }).click();
    await expect(page.getByRole('alert')).toContainText(/Invalid email or password/i);

    // 9. New password signs in cleanly
    await page.getByLabel(/^Password/i).fill('NewPassword!2');
    await page.getByRole('button', { name: /Sign in/i }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: /Welcome, Reset E2E User/i })).toBeVisible();
  });
});
