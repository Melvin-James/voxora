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

test.describe('Single-Choice Real-Time Voting E2E Journey', () => {
  test.beforeEach(async () => {
    const resetRes = await fetch(`${BACKEND_BASE}/__test/reset`, { method: 'POST' });
    expect(resetRes.ok).toBe(true);
  });

  test('enforces result visibility, single-vote rule, real-time broadcasts across users, and post-close finality', async ({
    browser,
  }) => {
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    const contextC = await browser.newContext();
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();
    const pageC = await contextC.newPage();

    try {
      // 1. User A registers, creates a room, creates and publishes a poll
      await registerAndVerifyUser(pageA, {
        displayName: 'Alice Owner',
        email: 'alice.vote.e2e@example.com',
        password: 'StrongPassword!1',
      });

      await pageA.getByRole('link', { name: 'My Rooms', exact: true }).click();
      await pageA.getByRole('button', { name: /Create your first room/i }).click();
      const createRoomDialog = pageA.getByRole('dialog', { name: /Create a room/i });
      await createRoomDialog.getByLabel(/Room name/i).fill('Live Townhall Voting');
      await createRoomDialog.getByRole('button', { name: /^Create room$/i }).click();

      const dialogA = pageA.locator('[role="dialog"]');
      const codeEl = dialogA.getByText(/^VX-[A-Z0-9]{6}$/);
      await expect(codeEl).toBeVisible();
      const roomCode = (await codeEl.textContent())!.trim();
      await dialogA.getByRole('button', { name: /Open room/i }).click();
      await expect(pageA).toHaveURL(/\/rooms\/[a-f0-9]{24}$/);
      const roomUrlMatch = pageA.url().match(/\/rooms\/([a-f0-9]{24})$/);
      const roomId = roomUrlMatch![1]!;

      await pageA.getByRole('button', { name: /Create your first poll/i }).click();
      const createPollDialog = pageA.getByRole('dialog', { name: /Create poll/i });
      await createPollDialog.getByLabel(/Question/i).fill('Best day for architecture sync?');
      await createPollDialog.getByLabel(/^Option 1/i).fill('Wednesday');
      await createPollDialog.getByLabel(/^Option 2/i).fill('Friday');
      await createPollDialog.getByRole('button', { name: /^Create draft$/i }).click();

      const cardA = pageA.locator('article').first();
      await expect(cardA).toBeVisible();
      await cardA.getByRole('button', { name: /^Publish poll$/i }).click();
      await pageA
        .getByRole('dialog', { name: /Publish this poll\?/i })
        .getByRole('button', { name: /^Publish poll$/i })
        .click();

      // 4. Owner can see live results BEFORE voting
      await expect(cardA.getByText('Live results (Owner view)')).toBeVisible();
      await expect(cardA.getByText('No votes cast yet')).toBeVisible();

      // 2. Two room members (Bob & Cara) join and open the same active poll
      await registerAndVerifyUser(pageB, {
        displayName: 'Bob Voter',
        email: 'bob.vote.e2e@example.com',
        password: 'StrongPassword!1',
      });
      await registerAndVerifyUser(pageC, {
        displayName: 'Cara NonVoter',
        email: 'cara.vote.e2e@example.com',
        password: 'StrongPassword!1',
      });

      for (const memberPage of [pageB, pageC]) {
        await memberPage.getByRole('link', { name: 'My Rooms', exact: true }).click();
        await memberPage
          .getByRole('button', { name: /Join with code/i })
          .first()
          .click();
        const joinDialog = memberPage.getByRole('dialog', { name: /Join a room/i });
        await joinDialog.getByLabel(/Room code/i).fill(roomCode);
        await joinDialog.getByRole('button', { name: /^Join room$/i }).click();
        await expect(memberPage).toHaveURL(new RegExp(`/rooms/${roomId}$`));
      }

      const cardB = pageB.locator('article').first();
      const cardC = pageC.locator('article').first();

      // 3. Non-voters Bob and Cara cannot see live aggregate counts before voting
      await expect(
        cardB.getByText(
          /Live results become visible after you submit your vote or the poll closes/i,
        ),
      ).toBeVisible();
      await expect(cardB.getByRole('progressbar')).toHaveCount(0);
      await expect(cardC.getByRole('progressbar')).toHaveCount(0);

      // 5. Bob votes for Wednesday -> Bob sees results; Owner sees live update WITHOUT refreshing; non-voter Cara STILL sees NO counts!
      await cardB.getByRole('radio', { name: 'Wednesday' }).click();
      await cardB.getByRole('button', { name: /Submit vote/i }).click();

      await expect(cardB.getByText('Your vote has been recorded.')).toBeVisible();
      await expect(cardB.getByText('1 vote cast')).toBeVisible();
      await expect(cardB.getByText('Your vote', { exact: true })).toBeVisible();
      await expect(cardB.getByText('1 vote (100%)')).toBeVisible();

      // Real-time update delivered to Owner tab without manual refresh
      await expect(cardA.getByText('1 vote cast')).toBeVisible();
      await expect(cardA.getByText('1 vote (100%)')).toBeVisible();

      // Cara has not voted yet and STILL must not see aggregate counts
      await expect(cardC.getByRole('progressbar')).toHaveCount(0);
      await expect(cardC.getByText('1 vote cast')).toHaveCount(0);

      // Owner ALSO casts a vote (for Friday) -> both Bob and Owner update live to 2 votes cast (50% / 50%)
      await cardA.getByRole('radio', { name: 'Friday' }).click();
      await cardA.getByRole('button', { name: /Submit vote/i }).click();

      await expect(cardA.getByText('2 votes cast')).toBeVisible();
      await expect(cardB.getByText('2 votes cast')).toBeVisible();
      await expect(cardB.getByText('1 vote (50%)').first()).toBeVisible();

      // 7. Second vote attempt by Bob is prevented in UI (no submit button / radio inputs)
      await expect(cardB.getByRole('button', { name: /Submit vote/i })).toHaveCount(0);
      await expect(cardB.getByRole('radio')).toHaveCount(0);

      // 8 & 9. Owner closes the poll -> non-voter Cara receives final results live without manual refresh!
      await cardA.getByRole('button', { name: /^Close poll$/i }).click();
      await pageA
        .getByRole('dialog', { name: /Close this active poll\?/i })
        .getByRole('button', { name: /^Close poll$/i })
        .click();

      await expect(cardA.getByText('Closed', { exact: true })).toBeVisible();
      await expect(cardB.getByText('Final results', { exact: true })).toBeVisible();
      await expect(cardC.getByText('Final results', { exact: true })).toBeVisible();
      await expect(cardC.getByText('2 votes cast')).toBeVisible();

      // 10. Non-voter Cara can no longer vote after closure
      await expect(cardC.getByRole('button', { name: /Submit vote/i })).toHaveCount(0);
      await expect(cardC.getByRole('radio')).toHaveCount(0);
    } finally {
      await contextA.close();
      await contextB.close();
      await contextC.close();
    }
  });
});
