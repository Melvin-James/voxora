import { expect, test } from '@playwright/test';

test('renders Voxora landing page and navigates to system status', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByText('Every Voice Matters.', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: /Voxora — Real-Time Polling & Room Discussion/i }),
  ).toBeVisible();

  await page.getByRole('button', { name: /Platform Foundation/i }).click();
  await expect(page.getByRole('dialog', { name: /Voxora Scaffolding Baseline/i })).toBeVisible();
  await page.getByRole('button', { name: /^Close$/i }).click();
  await expect(page.getByRole('dialog')).toBeHidden();

  await page.getByRole('link', { name: /^System Status$/i }).click();
  await expect(page.getByRole('heading', { name: /System Status/i })).toBeVisible();
});
