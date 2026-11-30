import { test, expect as baseExpect, Page } from '@playwright/test';

// A completion document's PDF keeps its URL when its invoice is edited, so the
// Rebuild project's viewer has to load it again: when it's printed again, when
// the document is clicked again, and on coming back from editing the invoice
// in another tab. Runs against the dev server with /api answered here.

const expect = baseExpect.configure({ timeout: 20_000 });

const PROJECT_ID = '11111111-1111-1111-1111-111111111111';
const CLAIM_ID = '22222222-2222-2222-2222-222222222222';

const doc = (over: Record<string, unknown>) => ({
  project_id: PROJECT_ID,
  file_url: 'b2://docs/file.pdf',
  mime_type: 'application/pdf',
  status: 'final',
  created_at: '2026-11-20T15:00:00Z',
  ...over,
});

const PROJECT = {
  id: PROJECT_ID,
  claim_id: CLAIM_ID,
  title: 'Rebuild - 12 Elm St',
  property_address: '12 Elm St, Fairfax, VA',
  status: 'completed',
  insurance_estimate_amount: 0,
  contract_amount: 0,
  final_invoice_amount: 0,
  coc_sent: false,
  invoice_sent: false,
  photos_sent: false,
  priority: 'normal',
  completion_doc_count: 2,
  completion_docs: [
    doc({ id: 'doc-coc', doc_type: 'coc', title: 'COC' }),
    doc({ id: 'doc-invoice', doc_type: 'invoice', title: 'Invoice TEST-0042', invoice_id: 'inv-1' }),
  ],
};

const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n'
  + '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n'
  + '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\n'
  + 'trailer<</Root 1 0 R>>\n%%EOF\n',
);

/** Opens the project page with /api answered; returns how often each document's PDF was read */
async function open(page: Page) {
  const reads: Record<string, number> = { 'doc-coc': 0, 'doc-invoice': 0 };
  const user = { id: 'u1', username: 'admin', role: 'admin', is_active: true };

  await page.addInitScript(u => {
    localStorage.setItem('auth_token', 'test-token');
    localStorage.setItem('auth_user', JSON.stringify(u));
  }, user);

  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

    if (path === '/api/auth/me') return json(user);
    if (path === `/api/rebuild/projects/${PROJECT_ID}`) return json(PROJECT);
    if (path.endsWith('/refresh-invoice')) return json(PROJECT.completion_docs[1]);
    const read = path.match(/\/docs\/(doc-\w+)\/pdf$/);
    if (read) {
      reads[read[1]] += 1;
      return route.fulfill({ status: 200, contentType: 'application/pdf', body: PDF });
    }
    return json([]);
  });

  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto(`/rebuild-projects/${PROJECT_ID}`);
  return reads;
}

const comeBackToTab = (page: Page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

test('the invoice in the viewer is read again whenever it may have changed', async ({ page }) => {
  const reads = await open(page);
  const invoice = page.getByRole('button', { name: /Invoice TEST-0042/ }).first();
  await invoice.click({ timeout: 60_000 });
  await expect(page.locator('.rb-viewer iframe')).toHaveAttribute('src', /doc-invoice\/pdf$/);
  await expect.poll(() => reads['doc-invoice']).toBeGreaterThan(0);

  const readsAgainAfter = async (act: () => Promise<unknown>) => {
    // Let the load before it settle, so only this one is counted
    await page.waitForTimeout(1000);
    const before = reads['doc-invoice'];
    await act();
    await expect.poll(() => reads['doc-invoice']).toBeGreaterThan(before);
  };

  await readsAgainAfter(() => invoice.click());
  await readsAgainAfter(() => comeBackToTab(page));
  await readsAgainAfter(async () => {
    await page.getByRole('button', { name: 'Actions for Invoice TEST-0042' }).click();
    await page.getByRole('menuitem', { name: 'Print again from invoice' }).click();
  });
});

test('coming back to the tab leaves other documents as they are', async ({ page }) => {
  const reads = await open(page);
  await page.locator('.rb-doc-open', { hasText: 'COC' }).first().click({ timeout: 60_000 });
  await expect.poll(() => reads['doc-coc']).toBeGreaterThan(0);
  await page.waitForTimeout(1000);
  const before = reads['doc-coc'];
  await comeBackToTab(page);
  await page.waitForTimeout(1500);
  expect(reads['doc-coc']).toBe(before);
});
