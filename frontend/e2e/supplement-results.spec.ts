import { test, expect as baseExpect, Page } from '@playwright/test';

// The Supplement page keeps what the carrier answered: one bid item at a time
// or several in one figure, with or without a PDF, compared with what was
// sent, and the final approved amount. Runs against the dev server with /api
// answered here.

const expect = baseExpect.configure({ timeout: 20_000 });

const SUPPLEMENT_ID = '33333333-3333-3333-3333-333333333333';
const CLAIM_ID = '22222222-2222-2222-2222-222222222222';

const bid = (id: string, estimate_type: string, title: string, custom_amount: number, included_in_xactimate = false) =>
  ({ id, supplement_id: SUPPLEMENT_ID, estimate_type, title, custom_amount, included_in_xactimate, status: 'sent' });

const item = (id: string, estimate_type: string, title: string) => ({ bid_item_id: id, estimate_type, title });

const SUPPLEMENT = {
  id: SUPPLEMENT_ID,
  claim_id: CLAIM_ID,
  claim_number: 'TEST-001',
  request_type: 'supplement',
  title: 'Supplement',
  status: 'submitted',
  priority: 'normal',
  original_amount: 21500,
  supplement_amount: 48250,
  our_estimate_amount: 0,
  difference: 26750,
  submitted_date: '2026-12-01T15:00:00Z',
  submitted_to: 'Dana Adjuster',
  required_estimates: {},
  bid_items: [
    // Its total has the cabinets in it: 18,250 is its own
    bid('bid-xact', 'xactimate', 'Xactimate', 32250),
    bid('bid-cab', 'cabinet', 'Kitchen', 14000, true),
    bid('bid-bath', 'bathroom', 'Hall bath', 10000),
    bid('bid-pack', 'packing', 'Packing', 6000),
  ],
  results: [],
  review: {
    rows: [
      { items: [item('bid-xact', 'xactimate', 'Xactimate')], requested_amount: 18250, approved_amount: null, outcome: 'pending' },
      { items: [item('bid-cab', 'cabinet', 'Kitchen')], requested_amount: 14000, approved_amount: null, outcome: 'pending' },
      { items: [item('bid-bath', 'bathroom', 'Hall bath')], requested_amount: 10000, approved_amount: null, outcome: 'pending' },
      { items: [item('bid-pack', 'packing', 'Packing')], requested_amount: 6000, approved_amount: null, outcome: 'pending' },
    ],
    requested_total: 48250, answered_total: 0, approved_total: null, open_count: 4,
  },
  rebuild_project: { id: 'rebuild-1', insurance_estimate_amount: 21500 },
};

const ANSWERED = {
  ...SUPPLEMENT,
  status: 'under_review',
  results: [{
    id: 'result-1', supplement_id: SUPPLEMENT_ID, result_date: '2026-12-10', received_from: 'Dana Adjuster', notes: null,
    bundled_amount: 21000, approved_amount: 21000, document_file_id: 'file-letter', document_file_name: 'Letter.pdf',
    lines: [
      { ...item('bid-cab', 'cabinet', 'Kitchen'), requested_amount: 14000, outcome: 'approved', approved_amount: null },
      { ...item('bid-bath', 'bathroom', 'Hall bath'), requested_amount: 10000, outcome: 'approved', approved_amount: null },
    ],
  }],
  review: {
    rows: [
      SUPPLEMENT.review.rows[0],
      {
        items: [item('bid-cab', 'cabinet', 'Kitchen'), item('bid-bath', 'bathroom', 'Hall bath')],
        requested_amount: 24000, approved_amount: 21000, outcome: 'partial',
      },
      SUPPLEMENT.review.rows[3],
    ],
    requested_total: 48250, answered_total: 24000, approved_total: 21000, open_count: 2,
  },
};

/** Opens the page with /api answered; returns what was sent to be saved */
async function open(page: Page, supplement: unknown, opts: { role?: string; refuse?: string } = {}) {
  const saved: { method: string; path: string; body: any }[] = [];
  const user = { id: 'u1', username: 'tester', role: opts.role ?? 'admin', is_active: true };
  await page.addInitScript(u => {
    localStorage.setItem('auth_token', 'test-token');
    localStorage.setItem('auth_user', JSON.stringify(u));
  }, user);

  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') return json(user);
    if (path.startsWith(`/api/supplements/${SUPPLEMENT_ID}/`) && /results|final-approval/.test(path)) {
      saved.push({ method: request.method(), path, body: request.postDataJSON() });
      return opts.refuse ? json({ detail: opts.refuse }, 400) : json(supplement);
    }
    if (path === `/api/supplements/${SUPPLEMENT_ID}`) return json(supplement);
    return json([]);
  });

  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto(`/supplements/${SUPPLEMENT_ID}`);
  const section = page.locator('section', { has: page.getByRole('heading', { name: /^Review Results/ }) });
  await expect(section).toBeVisible({ timeout: 60_000 });
  return { saved, section, modal: page.locator('.ant-modal:visible') };
}

test('one item is answered without a PDF', async ({ page }) => {
  const { saved, section, modal } = await open(page, SUPPLEMENT);
  await expect(section).toContainText('No answer recorded yet');
  await section.getByRole('button', { name: /Add Result$/ }).click();

  // The Xactimate line is what it adds without the item inside its total
  await expect(modal.locator('.sup-result-line').first()).toContainText('Sent $18,250.00');
  await modal.getByRole('button', { name: 'Save Result' }).click();
  await expect(modal).toContainText('Pick the bid items this result covers.');

  await modal.getByRole('checkbox', { name: 'Packing' }).check();
  await modal.getByRole('button', { name: 'Save Result' }).click();
  await expect(modal).toContainText('Enter the approved amount for Packing');
  await modal.getByLabel('Approved amount for Packing').fill('4500');
  await modal.getByRole('button', { name: 'Save Result' }).click();
  await expect(modal).toHaveCount(0);

  expect(saved).toHaveLength(1);
  expect(saved[0].method).toBe('POST');
  expect(saved[0].body).toMatchObject({
    bundled_amount: null, negotiation_id: null, document_file_id: null,
    lines: [{ bid_item_id: 'bid-pack', outcome: 'approved', approved_amount: 4500 }],
  });
});

test('Xactimate brings the item inside it, in one amount', async ({ page }) => {
  const { saved, section, modal } = await open(page, SUPPLEMENT);
  await section.getByRole('button', { name: /Add Result$/ }).click();
  await modal.getByRole('checkbox', { name: 'Xactimate' }).check();
  await expect(modal.getByRole('checkbox', { name: /Kitchen/ })).toBeChecked();
  await modal.getByLabel(/items together/).fill('30000');
  await modal.getByRole('button', { name: 'Save Result' }).click();
  await expect(modal).toHaveCount(0);
  expect(saved[0].body.bundled_amount).toBe(30000);
  expect(saved[0].body.lines.map((l: any) => l.bid_item_id)).toEqual(['bid-xact', 'bid-cab']);
});

test('sent and approved are compared, items answered together as one row', async ({ page }) => {
  const { section } = await open(page, ANSWERED);
  const row = section.getByRole('row', { name: /Kitchen/ });
  await expect(row).toContainText('Cabinet · Kitchen + Bathroom · Hall bath');
  await expect(row).toContainText('$24,000.00');
  await expect(row).toContainText('$21,000.00');
  await expect(row).toContainText('−$3,000.00');
  await expect(row).toContainText('Partly approved');
  await expect(section.getByRole('row', { name: /Packing/ })).toContainText('Waiting');
  await expect(section.getByRole('row', { name: /Answered so far/ })).toContainText('2 still open of $48,250.00');
  await expect(section.getByRole('link', { name: 'Letter.pdf' })).toHaveAttribute('href', /file-letter/);

  // A phone has a block per item, nothing wider than the screen
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(row).toBeVisible();
  expect(await section.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('the final amount starts at what the results add up to and goes on the Rebuild project', async ({ page }) => {
  const { saved, section, modal } = await open(page, ANSWERED);
  await section.getByRole('button', { name: 'Set Final Amount' }).click();
  await expect(modal.getByLabel('Final approved amount')).toHaveValue('21,000');
  await expect(modal).toContainText('2 items have no final answer yet.');
  await expect(modal.getByRole('checkbox', { name: /now \$21,500\.00/ })).toBeChecked();
  await modal.getByLabel('Final approved amount').fill('45000');
  await modal.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(modal).toHaveCount(0);
  expect(saved[0]).toMatchObject({ method: 'PUT', body: { amount: 45000, update_rebuild: true } });
});

test('a refused result says why and keeps what was typed', async ({ page }) => {
  const { section, modal } = await open(page, ANSWERED, { refuse: 'Those items were approved in one amount.' });
  await section.getByRole('button', { name: 'Add result for Packing' }).click();
  await modal.getByLabel('Approved amount for Packing').fill('5000');
  await modal.getByRole('button', { name: 'Save Result' }).click();
  await expect(modal).toContainText('Those items were approved in one amount.');
  await expect(modal.getByLabel('Approved amount for Packing')).toHaveValue('5,000');
});

test('a public adjuster sees the results but cannot change them', async ({ page }) => {
  const { section } = await open(page, ANSWERED, { role: 'public_adjuster' });
  await expect(section).toContainText('$21,000.00');
  await expect(section.getByRole('button')).toHaveCount(0);
});
