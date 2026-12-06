import { expect, test } from '@playwright/test';

test('phone layout: one region at a time, reachable through tabs', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try with sample data' }).click();
  const tabs = page.getByRole('tablist', { name: 'Sections' });
  await expect(tabs).toBeVisible();

  await tabs.getByRole('tab', { name: 'documents' }).click();
  const rail = page.getByRole('navigation', { name: 'Your documents' });
  await expect(rail.getByRole('button', { name: 'View' })).toHaveCount(4);

  await tabs.getByRole('tab', { name: 'chat' }).click();
  const chat = page.getByRole('region', { name: 'Chat' });
  await chat
    .getByPlaceholder('Ask about fit, gaps or interview prep...')
    .fill('How does my experience align with Job #1?');
  await chat.getByRole('button', { name: 'Send' }).click();
  await expect(chat.getByRole('button', { name: 'How was this answered?' })).toBeVisible();

  // Nothing overflows the viewport sideways.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(1);
});
