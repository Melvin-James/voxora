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

test.describe('Poll Management E2E Journey', () => {
  test.beforeEach(async () => {
    const resetRes = await fetch(`${BACKEND_BASE}/__test/reset`, { method: 'POST' });
    expect(resetRes.ok).toBe(true);
  });

  test('supports owner draft -> edit -> publish -> member read-only view -> close across two sessions', async ({
    browser,
  }) => {
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    try {
      // 1. User A registers and creates a room
      await registerAndVerifyUser(pageA, {
        displayName: 'Alice Host',
        email: 'alice.polls.e2e@example.com',
        password: 'StrongPassword!1',
      });

      await pageA.getByRole('link', { name: /My Rooms/i }).click();
      await pageA.getByRole('button', { name: /Create your first room/i }).click();
      const createRoomDialog = pageA.getByRole('dialog', { name: /Create a room/i });
      await createRoomDialog.getByLabel(/Room name/i).fill('Engineering Planning');
      await createRoomDialog.getByRole('button', { name: /^Create room$/i }).click();

      const dialogA = pageA.locator('[role="dialog"]');
      const codeEl = dialogA.getByText(/^VX-[A-Z0-9]{6}$/);
      await expect(codeEl).toBeVisible();
      const roomCode = (await codeEl.textContent())!.trim();
      await dialogA.getByRole('button', { name: /Open room/i }).click();
      await expect(pageA).toHaveURL(/\/rooms\/[a-f0-9]{24}$/);

      // 2. User A tests inline validation and creates a draft poll
      await pageA.getByRole('button', { name: /Create your first poll/i }).click();
      const createPollDialog = pageA.getByRole('dialog', { name: /Create poll/i });
      await expect(createPollDialog).toBeVisible();

      await createPollDialog.getByRole('button', { name: /^Create draft$/i }).click();
      await expect(createPollDialog.getByText(/Poll question is required/i)).toBeVisible();

      await createPollDialog.getByLabel(/Question/i).fill('Which roadmap initiative comes first?');
      await createPollDialog.getByLabel(/^Option 1/i).fill('Realtime Polling');
      await createPollDialog.getByLabel(/^Option 2/i).fill('Chat History');
      await createPollDialog.getByRole('button', { name: /^Create draft$/i }).click();

      await expect(
        pageA.getByRole('heading', { name: 'Which roadmap initiative comes first?' }),
      ).toBeVisible();
      const draftCardA = pageA.locator('article').first();
      await expect(draftCardA.getByText('Draft', { exact: true })).toBeVisible();

      // 3. User A edits the draft poll (adds Option 3, edits Question)
      await draftCardA.getByRole('button', { name: /Edit draft/i }).click();
      const editDialog = pageA.getByRole('dialog', { name: /Edit draft poll/i });
      await expect(editDialog).toBeVisible();

      await editDialog.getByLabel(/Question/i).fill('Which Q2 initiative should we prioritize?');
      await editDialog.getByRole('button', { name: /Add option/i }).click();
      await editDialog.getByLabel(/^Option 3/i).fill('Export Analytics');
      await editDialog.getByRole('button', { name: /Save changes/i }).click();

      await expect(
        pageA.getByRole('heading', { name: 'Which Q2 initiative should we prioritize?' }),
      ).toBeVisible();
      await expect(pageA.getByText('Export Analytics')).toBeVisible();

      // 4. User A publishes the draft poll via confirmation dialog
      await draftCardA.getByRole('button', { name: /^Publish poll$/i }).click();
      const publishDialog = pageA.getByRole('dialog', { name: /Publish this poll\?/i });
      await publishDialog.getByRole('button', { name: /^Publish poll$/i }).click();

      await expect(draftCardA.getByText('Active', { exact: true })).toBeVisible();
      await expect(draftCardA.getByRole('button', { name: /Edit draft/i })).toHaveCount(0);

      // 5 & 6. User B joins the room and sees the active poll read-only without management actions
      await registerAndVerifyUser(pageB, {
        displayName: 'Bob Participant',
        email: 'bob.polls.e2e@example.com',
        password: 'StrongPassword!1',
      });

      await pageB.getByRole('link', { name: /My Rooms/i }).click();
      await pageB
        .getByRole('button', { name: /Join with code/i })
        .first()
        .click();
      const joinDialog = pageB.getByRole('dialog', { name: /Join a room/i });
      await joinDialog.getByLabel(/Room code/i).fill(roomCode);
      await joinDialog.getByRole('button', { name: /^Join room$/i }).click();

      await expect(pageB).toHaveURL(/\/rooms\/[a-f0-9]{24}$/);
      await expect(
        pageB.getByRole('heading', { name: 'Which Q2 initiative should we prioritize?' }),
      ).toBeVisible();
      const pollCardB = pageB.locator('article').first();
      await expect(pollCardB.getByText('Active', { exact: true })).toBeVisible();
      await expect(pollCardB.getByText('Realtime Polling')).toBeVisible();
      await expect(pollCardB.getByText('Export Analytics')).toBeVisible();

      await expect(pageB.getByRole('button', { name: /Create poll/i })).toHaveCount(0);
      await expect(pageB.getByRole('button', { name: /Edit draft/i })).toHaveCount(0);
      await expect(pageB.getByRole('button', { name: /Publish poll/i })).toHaveCount(0);
      await expect(pageB.getByRole('button', { name: /Close poll/i })).toHaveCount(0);

      // 7. User A closes the active poll via confirmation dialog
      await draftCardA.getByRole('button', { name: /^Close poll$/i }).click();
      const closeDialog = pageA.getByRole('dialog', { name: /Close this active poll\?/i });
      await closeDialog.getByRole('button', { name: /^Close poll$/i }).click();

      await expect(draftCardA.getByText('Closed', { exact: true })).toBeVisible();
      await expect(draftCardA.getByRole('button', { name: /^Close poll$/i })).toHaveCount(0);

      // 8. User B reloads and sees the closed poll state
      await pageB.reload();
      const reloadedCardB = pageB.locator('article').first();
      await expect(reloadedCardB.getByText('Closed', { exact: true })).toBeVisible();
      await expect(
        reloadedCardB.getByRole('heading', { name: 'Which Q2 initiative should we prioritize?' }),
      ).toBeVisible();
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });
});
