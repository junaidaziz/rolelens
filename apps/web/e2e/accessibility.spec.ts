import AxeBuilder from '@axe-core/playwright';
import { type Page, expect, test } from '@playwright/test';

/** WCAG 2.1 A and AA rules. Any violation fails the test and prints what and where. */
async function scan(page: Page, what: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const summary = violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.help} -> ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
  );
  expect(summary, `accessibility violations on ${what}`).toEqual([]);
}

test('the main screens have no WCAG A/AA violations', async ({ page }) => {
  await page.goto('/');
  await scan(page, 'the landing page');

  await page.getByRole('button', { name: 'Try with sample data' }).click();
  const rail = page.getByRole('navigation', { name: 'Your documents' });
  await expect(rail.getByRole('button', { name: 'View' })).toHaveCount(4);
  await expect(page.getByText('Comparing with your resume...')).toHaveCount(0);
  await scan(page, 'the fit overview');

  await page
    .getByRole('main')
    .getByRole('button', { name: /Job #1/ })
    .first()
    .click();
  await page.locator('button[aria-expanded]').first().click();
  const chat = page.getByRole('region', { name: 'Chat' });
  await chat
    .getByPlaceholder('Ask about fit, gaps or interview prep...')
    .fill('What skills am I missing for Job #2?');
  await chat.getByRole('button', { name: 'Send' }).click();
  await expect(chat.getByRole('button', { name: 'How was this answered?' })).toBeVisible();
  await scan(page, 'the requirement matrix with an answer');

  await chat.getByRole('list', { name: 'Sources' }).getByRole('button').first().click();
  await expect(page.getByRole('dialog').locator('mark')).toBeVisible();
  await scan(page, 'the source drawer');
  await page.keyboard.press('Escape');

  await chat.getByRole('button', { name: 'How was this answered?' }).click();
  await expect(page.getByRole('dialog')).toContainText('Model');
  await scan(page, 'the trace drawer');
  await page.keyboard.press('Escape');

  await rail.getByRole('button', { name: 'Add a job posting' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await scan(page, 'the add-document dialog');
});
