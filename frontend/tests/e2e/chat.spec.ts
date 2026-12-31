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

test.describe('Room Real-Time Chat E2E Journey', () => {
  test.beforeEach(async () => {
    const resetRes = await fetch(`${BACKEND_BASE}/__test/reset`, { method: 'POST' });
    expect(resetRes.ok).toBe(true);
  });

  test('supports live messaging, edit/delete broadcasts, typing indicators, presence, persistence across reload, and outsider access denial', async ({
    browser,
  }) => {
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const contextOutsider = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const pageOutsider = await contextOutsider.newPage();

    try {
      // 1. User A registers, creates a room, and opens it
      await registerAndVerifyUser(pageA, {
        displayName: 'Alice Host',
        email: 'alice.chat.e2e@example.com',
        password: 'StrongPassword!1',
      });

      await pageA.getByRole('link', { name: 'My Rooms', exact: true }).click();
      await pageA.getByRole('button', { name: /Create your first room/i }).click();
      const createDialog = pageA.getByRole('dialog', { name: /Create a room/i });
      await createDialog.getByLabel(/Room name/i).fill('Live Chat Room');
      await createDialog.getByRole('button', { name: /^Create room$/i }).click();

      const roomDialog = pageA.locator('[role="dialog"]');
      const codeEl = roomDialog.getByText(/^VX-[A-Z0-9]{6}$/);
      await expect(codeEl).toBeVisible();
      const roomCode = (await codeEl.textContent())!.trim();
      await roomDialog.getByRole('button', { name: /Open room/i }).click();
      await expect(pageA).toHaveURL(/\/rooms\/[a-f0-9]{24}$/);
      const roomId = pageA.url().match(/\/rooms\/([a-f0-9]{24})$/)![1]!;

      await expect(pageA.getByRole('heading', { name: /Room Chat/i })).toBeVisible();
      await expect(pageA.getByText('1 online')).toBeVisible();

      // 10. Unauthorized outsider cannot access room or chat
      await registerAndVerifyUser(pageOutsider, {
        displayName: 'Eve Outsider',
        email: 'eve.chat.e2e@example.com',
        password: 'StrongPassword!1',
      });
      await pageOutsider.goto(`/rooms/${roomId}`);
      await expect(
        pageOutsider.getByRole('heading', { name: /Unable to access room/i }),
      ).toBeVisible();
      await expect(pageOutsider.getByLabel(/^Message$/i)).toHaveCount(0);

      // 2. User B joins the same room and opens chat
      await registerAndVerifyUser(pageB, {
        displayName: 'Bob Member',
        email: 'bob.chat.e2e@example.com',
        password: 'StrongPassword!1',
      });
      await pageB.getByRole('link', { name: 'My Rooms', exact: true }).click();
      await pageB
        .getByRole('button', { name: /Join with code/i })
        .first()
        .click();
      const joinDialog = pageB.getByRole('dialog', { name: /Join a room/i });
      await joinDialog.getByLabel(/Room code/i).fill(roomCode);
      await joinDialog.getByRole('button', { name: /^Join room$/i }).click();
      await expect(pageB).toHaveURL(new RegExp(`/rooms/${roomId}$`));

      await expect(pageA.getByText('2 online')).toBeVisible();
      await expect(pageB.getByText('2 online')).toBeVisible();
      await pageA.getByRole('button', { name: /Participants/i }).click();
      await expect(pageA.getByRole('list', { name: /Online participants/i })).toContainText(
        'Bob Member',
      );
      await pageA.getByRole('button', { name: /Hide/i }).click();

      // 9. Typing indicators work without showing own typing indicator
      await pageB.getByLabel(/^Message$/i).fill('Typing check');
      await expect(pageA.getByText('Bob Member is typing…')).toBeVisible();
      await expect(pageB.getByText('Bob Member is typing…')).toHaveCount(0);
      await pageB.getByLabel(/^Message$/i).fill('');

      // 3 & 4. User A sends a message -> User B receives it live without refreshing
      await pageA.getByLabel(/^Message$/i).fill('Hello real-time Voxora!');
      await pageA.getByRole('button', { name: /^Send$/i }).click();

      await expect(pageA.getByText('Hello real-time Voxora!')).toHaveCount(1);
      await expect(pageB.getByText('Hello real-time Voxora!')).toBeVisible();
      // User B cannot see Edit/Delete controls on Alice's message
      await expect(pageB.getByRole('button', { name: /^Edit$/i })).toHaveCount(0);
      await expect(pageB.getByRole('button', { name: /^Delete$/i })).toHaveCount(0);

      // 5 & 6. User A edits the message -> User B sees updated message & (edited) live
      await pageA.getByRole('button', { name: /^Edit$/i }).click();
      await pageA.getByLabel(/Edit message content/i).fill('Hello edited Voxora!');
      await pageA.getByRole('button', { name: /Save changes/i }).click();

      await expect(pageA.getByText('Hello edited Voxora!')).toBeVisible();
      await expect(pageB.getByText('Hello edited Voxora!')).toBeVisible();
      await expect(pageB.getByText('(edited)')).toBeVisible();

      // 7 & 8. User A soft-deletes message -> User B sees deleted state live and after reload
      await pageA.getByRole('button', { name: /^Delete$/i }).click();
      await pageA
        .getByRole('dialog', { name: /Delete this message\?/i })
        .getByRole('button', { name: /Delete message/i })
        .click();

      await expect(pageA.getByText('This message was deleted')).toBeVisible();
      await expect(pageB.getByText('This message was deleted')).toBeVisible();
      await expect(pageB.getByText('Hello edited Voxora!')).toHaveCount(0);

      await pageB.reload();
      await expect(pageB.getByText('This message was deleted')).toBeVisible();
      await expect(pageB.getByText('Hello edited Voxora!')).toHaveCount(0);
    } finally {
      await contextA.close();
      await contextB.close();
      await contextOutsider.close();
    }
  });
});
