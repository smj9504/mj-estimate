import { test, expect as baseExpect, Page } from '@playwright/test';

// A run off a side wall with a dishwasher in it and a B18 turned 45° toward
// the backs at the dishwasher's end: the wedge between the dishwasher and the
// B18 is an angled joint like two cabinets', counted for the Edit tab's
// Angled Joints and closed by a tapered filler on the plan and in 3D, on the
// perimeter and in an island alike. In an island the finished back runs on
// across the dishwasher's back. Runs against the dev server with /api
// answered here.

const expect = baseExpect.configure({ timeout: 20_000 });

const ID = '88888888-8888-8888-8888-888888888888';
type Location = 'perimeter' | 'island';

const box = (code: string, width: number, specialty: string | null, order: number, location: Location) => ({
  id: `box-${order}`,
  estimate_id: ID,
  code,
  cab_type: 'base',
  location,
  width_inches: width,
  height_inches: 34.5,
  is_specialty: !!specialty,
  specialty_type: specialty,
  has_glass_door: false,
  qty: 1,
  display_order: order,
});

const estimateFor = (location: Location) => ({
  id: ID,
  status: 'draft',
  kind: 'restoration',
  property_address: '3 Birch Ln, Fairfax, VA 22030',
  tier: 'Standard',
  include_countertop: true,
  countertop_sqft: 0,
  island_type: 'custom',
  island_seating_overhang_in: 0,
  island_panel_style: 'shaker',
  island_posts: 'none',
  angled_joint_count: 0,
  include_appliance_rr: true,
  appliance_list: [{ type: 'dishwasher', qty: 1 }],
  boxes: [box('SBBC54', 54, 'blind_corner_sink', 0, location), box('B18', 18, null, 1, location)],
  line_items: [],
  group_members: [],
  total: 0,
});

// 20 px a foot, so 1" = 5/3 px and a base is 40 px deep.
const IN = 5 / 3;
const cab = (id: string, code: string, x: number, widthIn: number, rotation: number, location: Location, extra: object = {}) => ({
  id,
  preset_code: code,
  cab_type: 'base',
  location,
  x,
  y: 200,
  width: widthIn * IN,
  height: 24 * IN,
  rotation,
  label: code,
  width_in: widthIn,
  depth_in: 24,
  height_in: 34.5,
  ...extra,
});

// The west wall's face is x = 40. The run's backs are on y = 200, open behind
// (above): the blind corner sink base against the wall, the dishwasher, then a
// B18 turned 45° toward the backs, its back corner on the dishwasher's.
const DW_X = 40 + 54 * IN;
const B18_X = DW_X + 24 * IN;
const overlayFor = (location: Location) => ({
  walls: [
    { id: 'west', start_x: 40 - 2 * IN, start_y: 60, end_x: 40 - 2 * IN, end_y: 320, thickness: 4 * IN, color: '#333333', length_ft: 13 },
  ],
  appliances: [{ id: 'dw', type: 'dishwasher', x: DW_X, y: 200, width: 24 * IN, height: 24 * IN, rotation: 0, host_id: null }],
  element_order: [],
  cabinets: [
    cab('sbbc', 'SBBC54', 40, 54, 0, location, { corner_side: 'left' }),
    cab('b18', 'B18', B18_X, 18, -45, location),
  ],
});

async function start(page: Page, location: Location) {
  const sketch = {
    id: 'sketch-1',
    estimate_id: ID,
    canvas_width: 1200,
    canvas_height: 900,
    scale_pixels_per_foot: 20,
    overlay_data: overlayFor(location),
  };
  await page.addInitScript(() => {
    localStorage.setItem('auth_token', 'test-token');
    localStorage.setItem('auth_user', JSON.stringify({ id: 'u1', username: 'admin', role: 'admin' }));
    localStorage.setItem('cabinet-estimate.view', 'tabs');
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = '.tsqd-parent-container { display: none !important; }';
      document.head.appendChild(style);
    });
  });
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname.replace(/\/$/, '');
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') return json({ id: 'u1', username: 'admin', role: 'admin', is_active: true });
    if (path === '/api/cabinet-estimates') return json({ items: [], total: 0 });
    if (path.startsWith(`/api/cabinet-estimates/${ID}/sketch`)) return json(sketch);
    if (path === `/api/cabinet-estimates/${ID}`) return json(estimateFor(location));
    return json([]);
  });
  await page.goto(`/cabinet-estimates/${ID}`);
}

const openSketch = async (page: Page) => {
  await page.getByRole('tab', { name: 'Sketch' }).click({ timeout: 90_000 });
  await page.locator('.konvajs-content').first().waitFor({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Fit the drawing to the view' }).click();
};

/** A plan count's value, from the bar under the drawing. */
const countValue = (page: Page, label: string) =>
  page.locator('.ce-count').filter({ has: page.getByText(label, { exact: true }) }).locator('.ce-count-value');

/** The 3D view from the front, then turned around to the back. */
async function shoot3d(page: Page, name: string, outputPath: (n: string) => string) {
  await page.getByText('3D', { exact: true }).click();
  await page.waitForTimeout(2500);
  const view = page.locator('canvas').first();
  await view.screenshot({ path: outputPath(`${name}-3d-front.png`) });
  const frame = (await view.boundingBox())!;
  const mid = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
  for (let turn = 0; turn < 3; turn += 1) {
    await page.mouse.move(mid.x + frame.width * 0.3, mid.y);
    await page.mouse.down();
    await page.mouse.move(mid.x - frame.width * 0.3, mid.y, { steps: 20 });
    await page.mouse.up();
  }
  await page.waitForTimeout(1000);
  await view.screenshot({ path: outputPath(`${name}-3d-back.png`) });
}

test.describe('a dishwasher joined to a cabinet at an angle', () => {
  test.use({ viewport: { width: 1500, height: 1100 } });

  test('on the perimeter: an angled joint, counted for the estimate and filled', async ({ page }, testInfo) => {
    await start(page, 'perimeter');
    // From the saved sketch, before the Sketch is opened.
    await expect(page.locator('#angled_joint_count')).toHaveValue('1', { timeout: 90_000 });
    await openSketch(page);
    await expect(countValue(page, 'Angled joints')).toHaveText('1');
    await page.locator('.konvajs-content').first().screenshot({ path: testInfo.outputPath('perimeter-plan.png') });
    await shoot3d(page, 'perimeter', (n) => testInfo.outputPath(n));
  });

  test('in an island: the joint filled, and the finished back across the dishwasher', async ({ page }, testInfo) => {
    await start(page, 'island');
    await openSketch(page);
    await expect(countValue(page, 'Angled joints')).toHaveText('1');
    // 54" + 24" of back to the joint, the B18's 18" after it; its far end 24" (the sink base's is on the wall).
    await expect(countValue(page, 'Island back & ends')).toHaveText('8 + 2 LF');
    await page.locator('.konvajs-content').first().screenshot({ path: testInfo.outputPath('island-plan.png') });
    await shoot3d(page, 'island', (n) => testInfo.outputPath(n));
  });
});
