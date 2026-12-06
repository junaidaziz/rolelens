import { expect, test } from '@playwright/test';

test('sample data: ranked fit, evidence, a cited answer and its trace', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try with sample data' }).click();
  await expect(page).toHaveURL(/\/w\/[0-9a-f-]{36}$/);
  await expect(page.getByText('Demo mode')).toBeVisible();

  // Documents are processed in the background and the fit overview fills in.
  await expect(page.getByRole('heading', { name: 'How you fit' })).toBeVisible();
  // A document can be opened once it is processed, so four "View" buttons means all four are ready.
  const rail = page.getByRole('navigation', { name: 'Your documents' });
  await expect(rail.getByRole('button', { name: 'View' })).toHaveCount(4);
  await expect(rail.getByRole('status')).toHaveCount(0);
  await expect(page.getByText('Comparing with your resume...')).toHaveCount(0);

  // Open the best-ranked posting and look at the evidence behind one verdict.
  const overview = page.getByRole('main');
  await overview
    .getByRole('button', { name: /Job #1/ })
    .first()
    .click();
  const requirement = page.locator('button[aria-expanded]').first();
  await requirement.click();
  await expect(requirement).toHaveAttribute('aria-expanded', 'true');

  // Ask a suggested question; the answer streams in with numbered sources.
  const chat = page.getByRole('region', { name: 'Chat' });
  await chat
    .getByPlaceholder('Ask about fit, gaps or interview prep...')
    .fill('What skills am I missing for Job #2?');
  await chat.getByRole('button', { name: 'Send' }).click();
  const sources = chat.getByRole('list', { name: 'Sources' });
  await expect(sources.getByRole('button').first()).toBeVisible();
  await expect(chat.getByRole('button', { name: 'Good answer' })).toBeVisible();

  // A source opens the document with the cited passage highlighted.
  await sources.getByRole('button').first().click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.locator('mark')).toBeVisible();
  await drawer.getByRole('button', { name: 'Close' }).click();
  await expect(drawer).toHaveCount(0);

  // The trace explains how the answer was produced.
  await chat.getByRole('button', { name: 'How was this answered?' }).click();
  await expect(page.getByRole('dialog')).toContainText('Model');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The conversation survives a reload.
  await page.reload();
  await expect(chat.getByText('What skills am I missing for Job #2?')).toBeVisible();
});

const POSTING = `Senior Data Engineer at Northfield Analytics

Responsibilities
- Build and operate batch and streaming pipelines.
- Own data quality checks and on-call for the warehouse.

Requirements
- 5+ years of data engineering experience.
- Strong SQL and Python.
- Experience with Airflow and dbt.

Nice to have
- Experience with Kafka.`;

test('own documents: paste a posting, see it processed, and stay on topic', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Start with my documents' }).click();
  await expect(page.getByRole('heading', { name: 'Start with your documents' })).toBeVisible();

  await page.getByRole('main').getByRole('button', { name: 'Add a job posting' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab').nth(1).click();

  // Too little text is rejected in the browser, before any upload.
  await dialog.getByRole('textbox').fill('Too short');
  await dialog.getByRole('button', { name: 'Add job posting' }).click();
  await expect(dialog.getByText(/Paste at least \d+ characters/)).toBeVisible();

  await dialog.getByRole('textbox').fill(POSTING);
  await dialog.getByRole('button', { name: 'Add job posting' }).click();
  const rail = page.getByRole('navigation', { name: 'Your documents' });
  await expect(rail.getByRole('button', { name: /Job #1/ }).first()).toBeVisible();
  await expect(rail.getByRole('button', { name: 'View' })).toHaveCount(1);

  // Off-topic requests are redirected instead of answered.
  const chat = page.getByRole('region', { name: 'Chat' });
  await chat
    .getByPlaceholder('Ask about fit, gaps or interview prep...')
    .fill('Write me a poem about the sea.');
  await chat.getByRole('button', { name: 'Send' }).click();
  await expect(chat.getByText(/outside what I can help with/)).toBeVisible();
});

test('a file that is not a document is refused with a clear message', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Start with my documents' }).click();
  await page.getByRole('button', { name: 'Add your resume' }).first().click();
  const dialog = page.getByRole('dialog');
  // A PNG renamed to .pdf: the extension lies, the content does not.
  await dialog.getByLabel('Choose a resume file').setInputFiles({
    name: 'resume.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
  });
  await expect(dialog.getByRole('alert')).toBeVisible();
});

test('an unknown workspace link shows a way back, not a broken page', async ({ page }) => {
  await page.goto('/w/00000000-0000-4000-8000-000000000000');
  await expect(page.getByText(/not found|deleted/i).first()).toBeVisible();
});

test('removing a posting drops its card and leaves the other labels unchanged', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try with sample data' }).click();
  const rail = page.getByRole('navigation', { name: 'Your documents' });
  await expect(rail.getByRole('button', { name: 'View' })).toHaveCount(4);
  const overview = page.getByRole('main');
  await expect(overview.getByRole('button', { name: /Job #2/ })).toHaveCount(1);

  await rail.getByRole('button', { name: 'Remove Job #2' }).click();

  // The posting disappears from the rail and from the fit overview.
  await expect(rail.getByRole('button', { name: 'Remove Job #2' })).toHaveCount(0);
  await expect(overview.getByRole('button', { name: /Job #2/ })).toHaveCount(0);
  // Job #3 keeps its number: "Job #3" in an earlier answer must still mean the same posting.
  await expect(rail.getByRole('button', { name: 'Remove Job #1' })).toBeVisible();
  await expect(rail.getByRole('button', { name: 'Remove Job #3' })).toBeVisible();
  await expect(rail.getByText('Job postings (2/10)')).toBeVisible();

  // A posting added afterwards gets a new number, not the freed one.
  await rail.getByRole('button', { name: 'Add a job posting' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab').nth(1).click();
  await dialog.getByRole('textbox').fill(POSTING);
  await dialog.getByRole('button', { name: 'Add job posting' }).click();
  await expect(rail.getByRole('button', { name: 'Remove Job #4' })).toBeVisible();
  await expect(rail.getByRole('button', { name: 'Remove Job #2' })).toHaveCount(0);

  // And it survives a reload.
  await page.reload();
  await expect(rail.getByRole('button', { name: 'Remove Job #4' })).toBeVisible();
  await expect(rail.getByRole('button', { name: 'Remove Job #2' })).toHaveCount(0);
});

test('after a refused file, a valid one uploads and is processed', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Start with my documents' }).click();
  await page.getByRole('button', { name: 'Add your resume' }).first().click();
  const dialog = page.getByRole('dialog');
  const input = dialog.getByLabel('Choose a resume file');
  await input.setInputFiles({
    name: 'resume.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
  });
  await expect(dialog.getByRole('alert')).toBeVisible();

  await input.setInputFiles({
    name: 'resume.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(
      [
        'Alex Morgan',
        'Summary',
        'Data engineer with 6 years of experience building batch and streaming pipelines.',
        'Experience',
        'Data Engineer, Lumen Retail, 2019 - Present',
        '- Built Airflow and dbt pipelines feeding the analytics warehouse.',
        '- Wrote Python and SQL data quality checks used by four teams.',
        'Skills',
        'Python, SQL, Airflow, dbt, Kafka, PostgreSQL',
      ].join('\n'),
    ),
  });
  const rail = page.getByRole('navigation', { name: 'Your documents' });
  await expect(rail.getByRole('button', { name: 'View' })).toHaveCount(1);
  await expect(rail.getByRole('button', { name: 'Remove Resume' })).toBeVisible();
});
