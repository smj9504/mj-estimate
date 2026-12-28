import { test, expect as baseExpect, Page } from '@playwright/test';

// Meter photos filed by how dry they read, with the ones a person has to decide kept out of
// Apply All, and a report that leaves the photos' own dates alone when it is saved. Runs
// against the dev server with /api answered here.

const expect = baseExpect.configure({ timeout: 20_000 });

const JOB_ID = '11111111-1111-1111-1111-111111111111';
const JOB = {
  id: JOB_ID, company_id: '33333333-3333-3333-3333-333333333333', property_address: '1 Old Rd, Fairfax, VA 22030',
  homeowner_name: 'Pat Owner', status: 'Lead', active: true, photo_count: 6,
  mitigation_start_date: '2026-12-12', mitigation_end_date: '2026-12-14',
  created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z',
};
const photo = (id: string, category: string) => ({
  id, job_id: JOB_ID, file_name: `${id}.jpg`, file_path: `${id}.jpg`, mime_type: 'image/jpeg', file_type: 'photo',
  category, title: id, captured_date: '2026-12-12T12:00:00', created_at: '2026-12-15T00:00:00', source: 'companycam',
});
const PHOTOS = [
  photo('p-wet', 'day-1'), photo('p-lo', 'day-3'), photo('p-dry', 'day-3'), photo('p-blur', 'day-2'), photo('p-spare', 'day-3'),
  photo('p-demo', 'demolition'),
];
const reading = (photo_id: string, state: string | null, number: string | null, extra = {}) => ({
  photo_id, category: state ? `reading-${state}` : 'uncategorized', confidence: 0.9, version: 2, ...extra,
  metadata: {
    meter_visible: true, meter_reading: number, meter_mode: number ? 'wood' : null, moisture_state: state, is_demolished: true,
    equipment_count: 0, equipment_status: null, mold_visible: false, taken_at: '2026-12-14T12:40:52',
  },
});
const unclear = { needs_review: true, review_reason: "The meter display couldn't be read" };
const RESULTS = [
  reading('p-wet', 'wet', '21.3'), reading('p-lo', 'dry', 'LO'), reading('p-dry', 'dry', '6.5'),
  reading('p-blur', null, null, unclear), reading('p-spare', 'dry', '9.8'),
];
const spot = { spot_group: 1, needs_review: true, review_reason: 'Same spot, same visit, but it reads 21.3, LO' };
const spare = { category: 'uncategorized', spare_reason: 'Same spot as the photo that reads 6.5, which is kept' };
const IN_JOB = RESULTS.map(r => (
  ['p-wet', 'p-lo'].includes(r.photo_id) ? { ...r, ...spot } : r.photo_id === 'p-spare' ? { ...r, ...spare } : r
));

// What a person may have made of them; p-blur is still under the old Day 2
const REFILED: Record<string, string> = { 'p-dry': 'reading-dry', 'p-wet': 'reading-wet', 'p-lo': 'documentation', 'p-spare': 'documentation' };

const LONG_TITLE = 'A section with a name far too long for the list it is in';

async function open(page: Page, tab: string, job = PHOTOS) {
  const user = { id: 'u1', username: 'admin', role: 'admin', is_active: true };
  await page.addInitScript(u => {
    localStorage.setItem('auth_token', 'test-token');
    localStorage.setItem('auth_user', JSON.stringify(u));
  }, user);
  const sent: { method: string; url: string; body: any }[] = [];
  let config = {
    id: 'c1', job_id: JOB_ID, cover_title: 'Photos', cover_description: '',
    sections: [
      { id: 's1', title: 'Demolition', photos: [], layout: 'four', display_order: 0 },
      { id: 's2', title: 'Drying Process', photos: [], layout: 'four', display_order: 1 },
      { id: 's3', title: 'Moisture Readings - Drying', photos: [], layout: 'four', display_order: 2 },
      { id: 's4', title: LONG_TITLE, photos: [], layout: 'four', display_order: 3 },
    ] as any[],
  };
  await page.route('**/api/**', route => {
    const request = route.request();
    const url = new URL(request.url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (request.method() !== 'GET') sent.push({ method: request.method(), url, body: request.postDataJSON?.() });

    if (url === '/api/auth/me') return json(user);
    if (url === `/api/water-mitigation/jobs/${JOB_ID}`) return json(JOB);
    if (url === `/api/water-mitigation/jobs/${JOB_ID}/photos`) {
      const only = new URL(request.url()).searchParams.get('category_filter')?.split(',');
      const photos = job.filter(p => !only || only.includes(p.category));
      return json({ items: photos, total: photos.length, page: 1, page_size: 200, total_pages: 1 });
    }
    if (url === '/api/water-mitigation/photos/ai-classify') {
      const { photo_ids } = request.postDataJSON();
      const results = RESULTS.filter(r => photo_ids.includes(r.photo_id));
      return json({ success: true, classified: results.length, failed: 0, results });
    }
    if (url.endsWith('/ai-results')) return json({ total: IN_JOB.length, results: IN_JOB });
    if (url.endsWith('/bulk-set-categories')) return json({ applied: request.postDataJSON().updates.length, failed: 0 });
    if (url.endsWith('/report-config')) {
      if (request.method() === 'PUT') config = { ...config, ...request.postDataJSON() };
      return json(config);
    }
    if (url === '/api/water-mitigation/templates') return json({ items: [], total: 0 });
    if (url.endsWith('/financial-comparison')) return json({ detail: 'none' }, 404);
    if (url.endsWith('/photos/location-suggestions')) return json({ rooms: [] });
    if (url.includes('/preview') || url.includes('/thumbnail')) return route.fulfill({ status: 404 });
    return json([]);
  });

  await page.goto(`/water-mitigation/${JOB_ID}`);
  await page.getByRole('heading', { name: JOB.property_address }).waitFor({ timeout: 120_000 });
  await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
  return { sent };
}

test('old Day photos are refiled by reading, and unsure ones wait for a person', async ({ page }) => {
  const { sent } = await open(page, 'Photos');
  await page.getByRole('button', { name: /Tools/ }).click();
  await page.getByText('AI Classify (old Day 1–3 photos)').click();

  const modal = page.getByRole('dialog', { name: /AI Photo Classification/ });
  await expect(modal.getByText('3 meter photos need you to choose the category')).toBeVisible();
  expect(sent.filter(s => s.url.endsWith('/ai-classify')).flatMap(s => s.body.photo_ids)).toEqual(['p-wet', 'p-lo', 'p-dry', 'p-blur', 'p-spare']);
  await expect(modal.getByRole('button', { name: 'Apply All (2 photos)' })).toBeEnabled();
  await expect(modal.getByText(spare.spare_reason)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('all.png') });
  await expect(modal.getByText('Meter 6.5% wood')).toBeVisible();
  await expect(modal.getByText('Taken Dec 14, 2026, 12:40 PM').first()).toBeVisible();

  await modal.getByRole('button', { name: 'Show them' }).click();
  await expect(modal.getByText('Needs review · Spot 1')).toHaveCount(2);
  await expect(modal.getByText("The meter display couldn't be read")).toBeVisible();
  await expect(modal.getByText('Meter 6.5% wood')).toBeHidden();
  await page.screenshot({ path: test.info().outputPath('review.png') });

  // The person decides one of the three; the menu no longer offers Day 1-3
  await modal.getByRole('combobox').first().click();
  const options = page.locator('.ant-select-dropdown:visible');
  await expect(options.getByText('Reading - Dry', { exact: true })).toBeVisible();
  await expect(options.getByText(/^Day/)).toHaveCount(0);
  await options.getByText('Reading - Dry', { exact: true }).click();
  await expect(modal.getByText('2 meter photos need you to choose the category')).toBeVisible();
  await modal.getByRole('button', { name: 'Apply All (3 photos)' }).click();

  await expect.poll(() => sent.find(s => s.url.endsWith('/bulk-set-categories'))?.body.updates).toEqual([
    { photo_id: 'p-wet', category: 'reading-dry' }, { photo_id: 'p-dry', category: 'reading-dry' },
    { photo_id: 'p-spare', category: 'uncategorized' },
  ]);
});

test('saving a report leaves the photo dates alone, and readings get their own section', async ({ page }) => {
  const { sent } = await open(page, 'Report', PHOTOS.map(p => ({ ...p, category: REFILED[p.id] || p.category })));
  await page.getByRole('button', { name: 'More down' }).click();
  await expect(page.getByText('Update Photo Dates')).toHaveCount(0);
  await page.getByText('Auto-Assign Photos').click();
  await expect(page.getByText('Moisture Readings - Dry').first()).toBeVisible();
  // Each section's name and photo count can be read in the list, whatever the name's length
  const list = page.getByRole('menuitem');
  await list.filter({ hasText: 'A section with a name' }).waitFor();
  const cutOff = await list.evaluateAll(items => items.flatMap(item => {
    const [name, count] = [item.querySelector('.ant-menu-title-content div > span'), item.querySelector('.ant-tag')];
    if (!name || !count) return [];
    const right = item.querySelector('.ant-menu-title-content')!.getBoundingClientRect().right;
    return [
      ...(count.getBoundingClientRect().right > right + 0.5 ? [`count of ${name.textContent}`] : []),
      ...(name.scrollWidth > name.clientWidth ? [`name ${name.textContent}`] : []),
    ];
  }));
  expect(cutOff).toEqual([`name ${LONG_TITLE}`]);
  await page.getByText('Moisture Readings - Dry').first().click();
  await expect(page.getByPlaceholder('No date shown')).toHaveValue('');
  await page.screenshot({ path: test.info().outputPath('report.png') });

  await page.getByRole('button', { name: /Save/ }).first().click();
  await expect(page.getByText('Report configuration updated')).toBeVisible();
  await page.waitForTimeout(1000);
  const saves = sent.filter(s => s.method === 'PUT');
  expect(saves.map(s => s.url)).toEqual([`/api/water-mitigation/jobs/${JOB_ID}/report-config`]);
  const placed = Object.fromEntries(saves[0].body.sections.map((s: any) => [s.title, s.photos.map((p: any) => p.photo_id)]));
  // The report had no section for any meter photo; they are added in this order
  expect(placed).toEqual({
    Demolition: ['p-demo'], 'Drying Process': [], 'Moisture Readings - Drying': [], [LONG_TITLE]: [], 'Monitoring - Day 2': ['p-blur'],
    'Moisture Readings - Wet': ['p-wet'], 'Moisture Readings - Dry': ['p-dry'],
  });
  expect(Object.keys(placed).slice(4)).toEqual(['Monitoring - Day 2', 'Moisture Readings - Wet', 'Moisture Readings - Dry']);
});

test('Day 1-3 is offered only where photos are still filed that way', async ({ page }) => {
  await open(page, 'Photos');
  const chips = page.locator('.ui-filter-chip');
  await expect(chips.filter({ hasText: /^Day [123]$/ })).toHaveCount(3);
  await page.unrouteAll({ behavior: 'ignoreErrors' });

  await open(page, 'Photos', PHOTOS.map(p => ({ ...p, category: 'reading-dry' })));
  await expect(chips.filter({ hasText: /^Reading - / })).toHaveCount(3);
  await expect(chips.filter({ hasText: /^Day [123]$/ })).toHaveCount(0);
  await page.getByRole('button', { name: /Tools/ }).click();
  await expect(page.getByText('AI Classify (all photos)')).toBeVisible();
  await expect(page.getByText('AI Classify (old Day 1–3 photos)')).toHaveCount(0);
});
