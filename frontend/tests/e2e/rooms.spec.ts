import { expect, test, type Page } from '@playwright/test';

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

async function registerAndVerifyUser(
  page: Page,
  params: { displayName: string; email: string; password: string },
): Promise<void> {
  await page.goto('/register');
  await page.getByLabel(/Display name/i).fill(params.displayName);
  await page.getByLabel(/Email address/i).fill(params.email);
  await page.getByLabel(/^Password/i).fill(params.password);
  await page.getByLabel(/Confirm password/i).fill(params.password);
  await page.getByRole('button', { name: /Create account/i }).click();

  await expect(page).toHaveURL(/\/verify-email$/);
  const otp = await fetchLatestOtp(params.email);
  await page.getByLabel(/6-digit verification code/i).fill(otp);
  await page.getByRole('button', { name: /Verify & continue/i }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

test.describe('Room Management E2E Journey', () => {
  test.beforeEach(async () => {
    const resetRes = await fetch(`${BACKEND_BASE}/__test/reset`, { method: 'POST' });
    expect(resetRes.ok).toBe(true);
  });

  test('supports multi-user create -> join by code -> My Rooms listing -> owner leave block -> member leave', async ({
    browser,
  }) => {
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    try {
      // 1. Authenticate as User A and create a room
      await registerAndVerifyUser(pageA, {
        displayName: 'Alice Host',
        email: 'alice.rooms.e2e@example.com',
        password: 'StrongPassword!1',
      });

      await pageA.getByRole('link', { name: /My Rooms/i }).click();
      await expect(pageA).toHaveURL(/\/rooms$/);
      await expect(pageA.getByRole('heading', { name: /No rooms yet/i })).toBeVisible();

      await pageA.getByRole('button', { name: /Create your first room/i }).click();
      await expect(pageA.getByRole('dialog', { name: /Create a room/i })).toBeVisible();

      await pageA.getByLabel(/Room name/i).fill('Q1 Townhall');
      await pageA.getByLabel(/Description/i).fill('Company updates and live polling');
      await pageA.getByRole('button', { name: /^Create room$/i }).click();

      // 2. Verify backend-generated room code is visible in the dialog and open room details
      const codeEl = pageA.locator('[role="dialog"]').getByText(/^VX-[A-Z0-9]{6}$/);
      await expect(codeEl).toBeVisible();
      const roomCode = (await codeEl.textContent())!.trim();

      await pageA.getByRole('button', { name: /Open room/i }).click();
      await expect(pageA).toHaveURL(/\/rooms\/[a-f0-9]{24}$/);
      await expect(pageA.getByRole('heading', { name: 'Q1 Townhall' })).toBeVisible();
      await expect(pageA.getByText('1 member')).toBeVisible();

      // 3. Authenticate as User B in a separate browser context and join using User A's code
      await registerAndVerifyUser(pageB, {
        displayName: 'Bob Participant',
        email: 'bob.rooms.e2e@example.com',
        password: 'StrongPassword!1',
      });

      await pageB.getByRole('link', { name: /My Rooms/i }).click();
      await expect(pageB).toHaveURL(/\/rooms$/);
      await pageB
        .getByRole('button', { name: /Join with code/i })
        .first()
        .click();

      const joinDialogB = pageB.getByRole('dialog', { name: /Join a room/i });
      await expect(joinDialogB).toBeVisible();
      await joinDialogB.getByLabel(/Room code/i).fill(roomCode.toLowerCase());
      await joinDialogB.getByRole('button', { name: /^Join room$/i }).click();

      await expect(pageB).toHaveURL(/\/rooms\/[a-f0-9]{24}$/);
      await expect(pageB.getByRole('heading', { name: 'Q1 Townhall' })).toBeVisible();
      await expect(pageB.getByText('2 members')).toBeVisible();
      await expect(pageB.getByText('Alice Host')).toBeVisible();

      // 4. Verify room appears in User B's My Rooms list
      await pageB.getByRole('link', { name: /Back to My Rooms/i }).click();
      await expect(pageB).toHaveURL(/\/rooms$/);
      await expect(pageB.getByRole('heading', { name: /Joined Rooms \(1\)/i })).toBeVisible();
      await expect(pageB.getByRole('heading', { name: 'Q1 Townhall' })).toBeVisible();

      // 5. Verify User A sees updated membership state and cannot leave while User B remains
      await pageA.reload();
      await expect(pageA.getByText('2 members')).toBeVisible();
      await expect(
        pageA.getByText(/Owners cannot leave while other members remain in the room/i),
      ).toBeVisible();
      await expect(pageA.getByRole('button', { name: /^Leave room$/i })).toBeDisabled();

      // 6. Verify User B can leave the room cleanly
      await pageB.getByRole('link', { name: /Open room/i }).click();
      await pageB.getByRole('button', { name: /^Leave room$/i }).click();
      await expect(pageB.getByRole('dialog', { name: /Leave this room\?/i })).toBeVisible();
      await pageB
        .locator('[role="dialog"]')
        .getByRole('button', { name: /^Leave room$/i })
        .click();

      await expect(pageB).toHaveURL(/\/rooms$/);
      await expect(pageB.getByRole('heading', { name: /No rooms yet/i })).toBeVisible();

      // 7. Now User A reloads and is the sole remaining member
      await pageA.reload();
      await expect(pageA.getByText('1 member')).toBeVisible();
      await expect(pageA.getByRole('button', { name: /Leave & delete room/i })).toBeEnabled();
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });
});
