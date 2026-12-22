import { test, expect as baseExpect, Page } from '@playwright/test';

// A PDF sent from the iPhone share sheet: the page the shortcut opens has the
// claim it belongs to picked, an estimate's amounts are checked before it is
// saved, anything else is saved as a document, and My Profile sets the
// shortcut up. Runs against the dev server with /api answered here.

const expect = baseExpect.configure({ timeout: 20_000 });
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

const CLIENT_ID = '22222222-2222-2222-2222-222222222222';
const CLAIM_ID = '33333333-3333-3333-3333-333333333333';
const LOG_ID = '55555555-5555-5555-5555-555555555555';

const SHARED = {
  log_id: LOG_ID, file_name: 'WHITFIELD_2_FINAL_DRAFT.pdf', file_size: 412_000,
  shared_at: '2026-12-22T14:00:00Z', status: 'pending', is_insurance_estimate: true,
  client_id: CLIENT_ID, client_name: 'Dana Whitfield', claim_id: CLAIM_ID,
  claim_number: '01009980000', match_method: 'claim_number', document_type: null,
};
const FOUND = {
  id: CLAIM_ID, client_id: CLIENT_ID, claim_number: '01009980000', claim_type: 'insurance',
  client_name: 'Dana Whitfield', address: '410 Harbor Lane, Laurel, MD',
};
const EXTRACTION = {
  sections: [{
    section_name: 'Coverage C - Personal Property', rcv: 6504.91, depreciation: 0,
    net_acv: 6504.91, deductible: 0, net_claim: 6504.91,
  }],
  totals: { acv_amount: 6504.91, rcv_amount: 6504.91, depreciation_amount: 0, deductible: 0 },
  validation: { is_valid: true, warnings: [] },
  file_id: 'file1', file_name: SHARED.file_name,
};

async function open(page: Page, path: string, start: object = {}, claim: object = {}) {
  const sent: { method: string; path: string; body: any }[] = [];
  let shared: any = { ...SHARED, ...start };
  let hasKey = false;

  await page.addInitScript(() => {
    localStorage.setItem('auth_token', 'test-token');
    localStorage.setItem('auth_user', JSON.stringify({
      id: 'u1', username: 'admin', role: 'admin', email: 'admin@example.com', is_active: true,
    }));
  });
  await page.route('**/api/**', route => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const json = (body: unknown, status = 200) => route.fulfill({
      status, contentType: 'application/json', body: JSON.stringify(body),
    });
    if (method !== 'GET') {
      sent.push({ method, path: url.pathname, body: request.postData() ? request.postDataJSON() : null });
    }

    if (url.pathname === '/api/phone-share/key') {
      if (method === 'POST') { hasKey = true; return json({ key: 'sw_test-key' }); }
      if (method === 'DELETE') { hasKey = false; return route.fulfill({ status: 204 }); }
      return json({ has_key: hasKey, created_at: hasKey ? '2026-12-22T14:00:00Z' : null, last_used_at: null });
    }
    if (url.pathname === `/api/phone-share/${LOG_ID}`) return json(shared);
    if (url.pathname === `/api/email-ingestion/logs/${LOG_ID}/assign`) {
      shared = { ...shared, status: 'uploaded', document_type: request.postDataJSON().document_type };
      return json({ id: LOG_ID, status: 'uploaded' });
    }
    if (url.pathname === `/api/email-ingestion/logs/${LOG_ID}/unfile`) {
      shared = { ...shared, status: 'pending', document_type: null };
      return json({ id: LOG_ID, status: 'pending' });
    }
    if (url.pathname === `/api/email-ingestion/logs/${LOG_ID}/extract-estimate`) return json(EXTRACTION);
    if (url.pathname === `/api/clients/${CLIENT_ID}/claims/${CLAIM_ID}/negotiations` && method === 'POST') {
      shared = { ...shared, status: 'uploaded', document_type: 'insurance-estimate' };
      return json({ id: 'neg1', claim_id: CLAIM_ID, revision_number: 1 });
    }
    if (url.pathname === '/api/clients/claims/search') return json({ claims: [{ ...FOUND, ...claim }], total: 1 });
    if (url.pathname === '/api/auth/me') {
      return json({ id: 'u1', username: 'admin', role: 'admin', email: 'admin@example.com', is_active: true });
    }
    return json([]);
  });
  await page.goto(path);
  return sent;
}

test('a shared estimate is saved on the claim it names, amounts checked first', async ({ page }) => {
  const sent = await open(page, `/share/${LOG_ID}`);

  await expect(page.getByRole('heading', { name: 'Save shared PDF' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Dana Whitfield — 01009980000')).toBeVisible();
  await expect(page.getByText('410 Harbor Lane, Laurel, MD')).toBeVisible();
  await expect(page.getByText(/Found by the claim number/)).toBeVisible();
  await expect(page.getByText('Insurance estimate', { exact: true })).toBeVisible();
  // Nothing runs off the side of the phone
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(sent).toEqual([]);

  await page.getByRole('button', { name: 'Review amounts' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Coverage C - Personal Property')).toBeVisible();
  await expect(dialog.getByText('Shared from phone')).toBeVisible();
  await dialog.getByLabel('Revision Type').click();
  await page.locator('.ant-select-item-option').first().click();
  await dialog.locator('button[type="submit"]').click();

  await expect(page.getByRole('heading', { name: 'Saved to the claim' })).toBeVisible();
  const saved = sent.find(s => s.path.endsWith('/negotiations'))!;
  expect(saved.body.email_log_id).toBe(LOG_ID);
  expect(saved.body.rcv_amount).toBe(6504.91);
  await page.getByRole('button', { name: 'Open claim' }).click();
  await expect(page).toHaveURL(new RegExp(`/clients/${CLIENT_ID}\\?claim=${CLAIM_ID}`));
});

test('any other document is saved in one tap, and can be undone', async ({ page }) => {
  const sent = await open(page, `/share/${LOG_ID}`, {
    file_name: 'Denial letter.pdf', is_insurance_estimate: false,
  });
  await page.getByRole('button', { name: 'Save to claim' }).click({ timeout: 60_000 });

  await expect(page.getByRole('heading', { name: 'Saved to the claim' })).toBeVisible();
  expect(sent[0].body).toEqual({
    client_id: CLIENT_ID, claim_id: CLAIM_ID, document_type: 'carrier-letter',
  });
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('heading', { name: 'Save shared PDF' })).toBeVisible();
});

test('with no match, saving waits for a claim to be picked', async ({ page }) => {
  await open(page, `/share/${LOG_ID}`, {
    claim_id: null, client_id: null, client_name: null, claim_number: null, match_method: null,
  });
  await expect(page.getByText('No claim matched this PDF. Search for it.')).toBeVisible({ timeout: 60_000 });
  const save = page.getByRole('button', { name: 'Review amounts' });
  await expect(save).toBeDisabled();
  await page.locator('#shared-claim').fill('Dana');
  await page.locator('.ant-select-item-option', { hasText: 'Dana Whitfield' }).click();
  await expect(save).toBeEnabled();
});

test('a cash job takes no carrier estimate', async ({ page }) => {
  await open(page, `/share/${LOG_ID}`, {}, { claim_type: 'cash' });
  await expect(page.getByText(/A cash job has no insurance estimate/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('button', { name: 'Review amounts' })).toBeDisabled();
});

test('a refused PDF says why', async ({ page }) => {
  await open(page, '/share/failed/key');
  await expect(page.getByText("This iPhone's key doesn't work any more")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('link', { name: 'My Profile' })).toBeVisible();
});

test('My Profile sets the shortcut up and turns it off', async ({ page }) => {
  await open(page, '/profile');
  await page.getByRole('button', { name: 'Set up on iPhone' }).click({ timeout: 60_000 });
  await expect(page.getByText('sw_test-key')).toBeVisible();
  await expect(page.getByText(/\/api\/phone-share$/)).toBeVisible();
  await expect(page.getByText(/won't be shown again/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await page.getByRole('button', { name: 'Turn off' }).click();
  await page.locator('.ant-popover').getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByRole('button', { name: 'Set up on iPhone' })).toBeVisible();
  await expect(page.getByText('sw_test-key')).toBeHidden();
});
