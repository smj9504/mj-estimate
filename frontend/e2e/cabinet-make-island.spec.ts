import { test, expect as baseExpect, Page } from '@playwright/test';

// A run off a side wall, with a dishwasher in it and an angled end, made
// into the island on the Sketch: its cabinets move to the Island list, the
// island countertop lies over the whole run (the dishwasher too), and the
// seating overhang picked on the plan fills the top behind it, the back
// edge running straight on to the angled end. Runs against the dev server
// with /api answered here.

const expect = baseExpect.configure({ timeout: 20_000 });

const ID = '77777777-7777-7777-7777-777777777777';

const box = (code: string, width: number, specialty: string | null, order: number) => ({
  id: `box-${order}`,
  estimate_id: ID,
  code,
  cab_type: 'base',
  location: 'perimeter',
  width_inches: width,
  height_inches: 34.5,
  is_specialty: !!specialty,
  specialty_type: specialty,
  has_glass_door: false,
  qty: 1,
  display_order: order,
});

const ESTIMATE = {
  id: ID,
  status: 'draft',
  kind: 'restoration',
  property_address: '2 Elm Ct, Fairfax, VA 22030',
  tier: 'Standard',
  include_countertop: true,
  countertop_sqft: 0,
  island_type: 'custom',
  island_seating_overhang_in: 0,
  include_appliance_rr: true,
  appliance_list: [{ type: 'dishwasher', qty: 1 }],
  boxes: [box('SBBC54', 54, 'blind_corner_sink', 0), box('B18', 18, null, 1)],
  line_items: [],
  group_members: [],
  total: 0,
};

// 20 px a foot, so 1" = 5/3 px and a base is 40 px deep.
const IN = 5 / 3;
const S = Math.SQRT1_2;
const cab = (id: string, code: string, x: number, y: number, widthIn: number, rotation: number, extra: object = {}) => ({
  id,
  preset_code: code,
  cab_type: 'base',
  location: 'perimeter',
  x,
  y,
  width: widthIn * IN,
  height: 24 * IN,
  rotation,
  label: code,
  width_in: widthIn,
  depth_in: 24,
  height_in: 34.5,
  ...extra,
});

// The west wall's face is x = 40. The run's backs are on y = 200, open
// behind (above): the blind corner sink base against the wall, the
// dishwasher, then a B18 turned 45° toward the backs.
const DW_X = 40 + 54 * IN;
const B18_X = DW_X + 24 * IN;
const OVERLAY = {
  walls: [
    {
      id: 'west',
      start_x: 40 - 2 * IN,
      start_y: 60,
      end_x: 40 - 2 * IN,
      end_y: 320,
      thickness: 4 * IN,
      color: '#333333',
      length_ft: 13,
    },
  ],
  appliances: [{ id: 'dw', type: 'dishwasher', x: DW_X, y: 200, width: 24 * IN, height: 24 * IN, rotation: 0, host_id: null }],
  element_order: [],
  cabinets: [cab('sbbc', 'SBBC54', 40, 200, 54, 0, { corner_side: 'left' }), cab('b18', 'B18', B18_X, 200, 18, -45)],
};

// A point on the B18, x along its run and y toward its doors, inches.
const onB18 = (x: number, y: number) => ({ x: B18_X + (x * S + y * S) * IN, y: 200 + (-x * S + y * S) * IN });

async function start(page: Page, { split = false }: { split?: boolean } = {}) {
  const sketch = {
    id: 'sketch-1',
    estimate_id: ID,
    canvas_width: 1200,
    canvas_height: 900,
    scale_pixels_per_foot: 20,
    overlay_data: OVERLAY,
  };
  await page.addInitScript((split) => {
    localStorage.setItem('auth_token', 'test-token');
    localStorage.setItem('auth_user', JSON.stringify({ id: 'u1', username: 'admin', role: 'admin' }));
    if (!split) localStorage.setItem('cabinet-estimate.view', 'tabs');
  }, split);
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace(/\/$/, '');
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') return json({ id: 'u1', username: 'admin', role: 'admin', is_active: true });
    if (path === '/api/cabinet-estimates') return json({ items: [], total: 0 });
    if (path.startsWith(`/api/cabinet-estimates/${ID}/sketch`)) return json(sketch);
    if (path === `/api/cabinet-estimates/${ID}`) return json(ESTIMATE);
    return json([]);
  });
  await page.goto(`/cabinet-estimates/${ID}`);
  if (!split) await page.getByRole('tab', { name: 'Sketch' }).click({ timeout: 90_000 });
  await page.locator('.konvajs-content').first().waitFor({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Fit the drawing to the view' }).click();
}

/** Where a plan point is on the page. */
const onScreen = (page: Page, p: { x: number; y: number }) =>
  page.evaluate(
    ([x, y]) => {
      const stage = (window as any).Konva.stages.find((s: any) => s.container().isConnected);
      const { left, top } = stage.container().getBoundingClientRect();
      const q = stage.getAbsoluteTransform().point({ x, y });
      return { x: left + q.x, y: top + q.y };
    },
    [p.x, p.y]
  );

/** The middle of a drawn element on the page, by its id. */
const nodeCenter = (page: Page, id: string) =>
  page.evaluate((id) => {
    const stage = (window as any).Konva.stages.find((s: any) => s.container().isConnected);
    const node = stage.find('.sketch-item').find((n: any) => n.id() === id);
    const r = node.getClientRect();
    const { left, top } = stage.container().getBoundingClientRect();
    return { x: left + r.x + r.width / 2, y: top + r.y + r.height / 2 };
  }, id);

/** A plan count's value, from the bar under the drawing. */
const countValue = (page: Page, label: string) =>
  page.locator('.ce-count').filter({ has: page.getByText(label, { exact: true }) }).locator('.ce-count-value');
const sf = async (page: Page, label: string) => parseFloat((await countValue(page, label).innerText()).replace(/[^\d.]/g, ''));

/** A box dragged over the run, from behind the wall's end of it to past the B18. */
async function pickRun(page: Page) {
  const from = await onScreen(page, { x: 40 + 6, y: 150 });
  const to = await onScreen(page, onB18(18 + 3, 10));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, to.y + 60, { steps: 5 });
  await page.mouse.move(to.x + 10, to.y + 60, { steps: 5 });
  await page.mouse.up();
}

test.describe('making a run of the Sketch the island', () => {
  test.use({ viewport: { width: 1300, height: 950 } });

  test('moves it to the Island list under the island top, and its seating overhang fills the top behind it', async ({ page }, testInfo) => {
    await start(page);
    // A peninsula off the west wall for now, under the perimeter top.
    await expect(countValue(page, 'Countertop')).toBeVisible();
    await expect(countValue(page, 'Island top')).toHaveCount(0);

    // Pick the run, the dishwasher in it too, as the user drags a box over it.
    await pickRun(page);
    await page.getByRole('button', { name: 'Make island' }).click();

    // The island top covers the run and the dishwasher in one piece, and stops at the wall; nothing is left on the perimeter.
    await expect(countValue(page, 'Island top')).toHaveText(/^[\d.]+ SF, 1 angled$/);
    await expect(countValue(page, 'Countertop')).toHaveCount(0);
    const flush = await sf(page, 'Island top');
    // 78" from the wall to the turn, 27" deep, plus the B18's corner.
    expect(flush).toBeGreaterThan((78 * 27) / 144);
    await page.locator('.konvajs-content').first().screenshot({ path: testInfo.outputPath('island-flush.png') });

    // A click on one cabinet picks the whole island, the dishwasher with it; then 15" of seating behind it.
    await page.keyboard.press('Escape');
    let sbbc = await nodeCenter(page, 'sbbc');
    await page.mouse.click(sbbc.x, sbbc.y);
    await page.getByRole('combobox', { name: 'Seating overhang' }).click({ force: true });
    await page.locator('.ant-select-dropdown:not([class*="-leave"]):visible .ant-select-item-option').filter({ hasText: '15"' }).click();
    // 15" more behind the 78" run (the 1.5" edge is in it), and the triangle the straight back edge closes behind the B18.
    await expect.poll(() => sf(page, 'Island top')).toBeGreaterThan(flush + (78 * 13.5) / 144);
    const seated = await sf(page, 'Island top');
    await page.locator('.konvajs-content').first().screenshot({ path: testInfo.outputPath('island-seating-15.png') });

    // Dragged away from the wall by its dishwasher, the island goes along: the top stays one piece and only gains the end's overhang.
    const dw = await nodeCenter(page, 'dw');
    await page.mouse.move(dw.x, dw.y);
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(dw.x + i * 8, dw.y + i * 12);
    await page.mouse.up();
    await page.keyboard.press('Escape');
    await expect.poll(() => sf(page, 'Island top')).toBeGreaterThan(seated);
    expect(await sf(page, 'Island top')).toBeLessThan(seated + 1);
    await page.locator('.konvajs-content').first().screenshot({ path: testInfo.outputPath('island-moved.png') });

    // The Edit tab: both cabinets on the Island list, the seating overhang as picked.
    await page.getByRole('tab', { name: 'Edit' }).click();
    const islandCard = page.locator('.ant-card').filter({ has: page.getByText('Island Type') });
    await expect(islandCard.getByText('SBBC54').first()).toBeVisible();
    await expect(islandCard.getByText('B18').first()).toBeVisible();
    await expect(islandCard.locator('.ant-select-selection-item').filter({ hasText: '15" (bar height)' })).toBeVisible();
    await islandCard.screenshot({ path: testInfo.outputPath('island-card.png') });

    // And back to the perimeter.
    await page.getByRole('tab', { name: 'Sketch' }).click();
    sbbc = await nodeCenter(page, 'sbbc');
    await page.mouse.click(sbbc.x, sbbc.y);
    await page.getByRole('button', { name: 'Back to perimeter' }).click();
    await expect(countValue(page, 'Island top')).toHaveCount(0);
    await expect(countValue(page, 'Countertop')).toBeVisible();
  });

  test('beside the form, the selection panel makes the island and sets its seating overhang', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1600, height: 950 });
    await start(page, { split: true });
    await pickRun(page);
    const panel = page.locator('.ce-panel');
    await page.getByRole('tablist', { name: 'Panel' }).getByRole('tab', { name: 'Inspect', exact: true }).click();
    await panel.getByRole('button', { name: 'Make island' }).click();
    // The island is picked still: its seating overhang is right there.
    await panel.getByRole('combobox', { name: 'Seating overhang' }).click({ force: true });
    await page.locator('.ant-select-dropdown:not([class*="-leave"]):visible .ant-select-item-option').filter({ hasText: '12"' }).click();
    await expect(panel.locator('.ant-select-selection-item').filter({ hasText: 'Seating: 12"' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Back to perimeter' })).toBeVisible();
    await page.mouse.move(10, 10);
    await page.screenshot({ path: testInfo.outputPath('side-by-side.png') });
    // Nothing picked, the plan's counts show the island top.
    const empty = await onScreen(page, { x: 300, y: 100 });
    await page.mouse.click(empty.x, empty.y);
    await expect(page.locator('.ce-row-name:visible').filter({ hasText: /^Island top$/ })).toHaveCount(1);
  });
});
