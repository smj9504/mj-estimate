import { test, expect as baseExpect, Page } from '@playwright/test';

// The tapered filler in an angled joint takes the countertop's shape: where
// the wedge opens at the backs it runs out to the point the two backs meet,
// as the top does, not straight across between the back corners. Along a
// wall that turns at an angle, with both backs on the walls, the wedge is
// left open: it is the wall corner's, and nothing joins the boxes there,
// though the joint is still counted. Runs against the dev server with /api
// answered here.

const expect = baseExpect.configure({ timeout: 20_000 });

const ID = '77777777-7777-7777-7777-777777777777';
type Location = 'perimeter' | 'island';

const box = (code: string, width: number, order: number, location: Location) => ({
  id: `box-${order}`,
  estimate_id: ID,
  code,
  cab_type: 'base',
  location,
  width_inches: width,
  height_inches: 34.5,
  is_specialty: false,
  specialty_type: null,
  has_glass_door: false,
  qty: 1,
  display_order: order,
});

const estimateFor = (location: Location) => ({
  id: ID,
  status: 'draft',
  kind: 'restoration',
  property_address: '12 Alder Ct, Fairfax, VA 22030',
  tier: 'Standard',
  include_countertop: true,
  countertop_sqft: 0,
  island_type: 'custom',
  island_seating_overhang_in: 0,
  island_panel_style: 'flat',
  island_posts: 'none',
  angled_joint_count: 0,
  include_appliance_rr: location === 'island',
  appliance_list: location === 'island' ? [{ type: 'dishwasher', qty: 1 }] : [],
  boxes: [box('B30', 30, 0, location), box('B18', 18, 1, location)],
  line_items: [],
  group_members: [],
  total: 0,
});

// 20 px a foot, so 1" = 5/3 px and a base is 40 px deep.
const IN = 5 / 3;
const DEPTH = 24 * IN;
const S = Math.SQRT1_2;
const cab = (id: string, code: string, x: number, y: number, widthIn: number, rotation: number, location: Location) => ({
  id,
  preset_code: code,
  cab_type: 'base',
  location,
  x,
  y,
  width: widthIn * IN,
  height: DEPTH,
  rotation,
  label: code,
  width_in: widthIn,
  depth_in: 24,
  height_in: 34.5,
});

// A B30 with its back on y = 200, doors toward +y, and at the right end of
// the run (front corner `hinge`) a B18 turned 45° toward the fronts: the two
// front corners meet there and the wedge opens at the backs. The two backs,
// carried on, meet on y = 200, 24" x tan 22.5° past the hinge.
const turnedAt = (hinge: { x: number; y: number }, location: Location) =>
  cab('b18', 'B18', hinge.x + DEPTH * S, hinge.y - DEPTH * S, 18, 45, location);
const mitreAt = (hinge: { x: number }) => ({ x: hinge.x + DEPTH * Math.tan(Math.PI / 8), y: 200 });

// On the perimeter: a wall behind each, the second turning 45° off the first.
const RUN_END = { x: 100 + 30 * IN, y: 200 + DEPTH };
const HALF = 2 * IN; // half a 4" wall
const corner = { x: mitreAt(RUN_END).x + HALF * Math.tan(Math.PI / 8), y: 200 - HALF };
const perimeterOverlay = {
  walls: [
    { id: 'north', start_x: 20, start_y: corner.y, end_x: corner.x, end_y: corner.y, thickness: 4 * IN, color: '#333333', length_ft: 7 },
    { id: 'angled', start_x: corner.x, start_y: corner.y, end_x: corner.x + 120, end_y: corner.y + 120, thickness: 4 * IN, color: '#333333', length_ft: 8 },
  ],
  appliances: [],
  element_order: [],
  cabinets: [cab('b30', 'B30', 100, 200, 30, 0, 'perimeter'), turnedAt(RUN_END, 'perimeter')],
};

// In an island: the B30, a dishwasher, and the B18 turned off the dishwasher's front corner.
const DW_X = 100 + 30 * IN;
const DW_END = { x: DW_X + 24 * IN, y: 200 + DEPTH };
const islandOverlay = {
  walls: [],
  appliances: [{ id: 'dw', type: 'dishwasher', x: DW_X, y: 200, width: 24 * IN, height: DEPTH, rotation: 0, host_id: null }],
  element_order: [],
  cabinets: [cab('b30', 'B30', 100, 200, 30, 0, 'island'), turnedAt(DW_END, 'island')],
};

async function start(page: Page, location: Location) {
  const sketch = {
    id: 'sketch-1',
    estimate_id: ID,
    canvas_width: 1200,
    canvas_height: 900,
    scale_pixels_per_foot: 20,
    overlay_data: location === 'island' ? islandOverlay : perimeterOverlay,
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
  await page.getByRole('tab', { name: 'Sketch' }).click({ timeout: 90_000 });
  await page.locator('.konvajs-content').first().waitFor({ timeout: 90_000 });
  await page.getByRole('button', { name: 'Fit the drawing to the view' }).click();
}

/** The plan's joint fillers, each as its corner points (plan pixels). */
const fillers = (page: Page) =>
  page.evaluate(() => {
    const stage = (window as any).Konva.stages.find(
      (s: any) => s.container().isConnected && s.container().getBoundingClientRect().width > 0
    );
    return stage.find('.joint-filler').map((line: any) => {
      const pts: number[] = line.points();
      return pts.flatMap((_, i) => (i % 2 ? [] : [{ x: pts[i], y: pts[i + 1] }]));
    });
  });

/** A plan count's value, from the bar under the drawing. */
const countValue = (page: Page, label: string) =>
  page.locator('.ce-count').filter({ has: page.getByText(label, { exact: true }) }).locator('.ce-count-value');

const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 0.05;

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

test.describe('an angled joint filled as the countertop turns', () => {
  test.use({ viewport: { width: 1500, height: 1100 } });

  test('along walls that turn at an angle, the wedge behind the boxes is left open, the joint still counted', async ({ page }, testInfo) => {
    await start(page, 'perimeter');
    await expect(countValue(page, 'Angled joints')).toHaveText('1');
    await expect.poll(() => fillers(page).then((f) => f.length)).toBe(0);
    await page.locator('.konvajs-content').first().screenshot({ path: testInfo.outputPath('perimeter-plan.png') });
    await shoot3d(page, 'perimeter', (n) => testInfo.outputPath(n));
  });

  test('in an island, the filler runs out to where the two backs meet, and the finished back with it', async ({ page }, testInfo) => {
    await start(page, 'island');
    await expect(countValue(page, 'Angled joints')).toHaveText('1');
    const [wedge, ...rest] = await fillers(page);
    expect(rest).toHaveLength(0);
    // The front corners the two share, one box's back corner, the point the backs meet, the other's back corner.
    expect(wedge).toHaveLength(4);
    expect(near(wedge[0], DW_END)).toBe(true);
    expect(near(wedge[2], mitreAt(DW_END))).toBe(true);
    expect([wedge[1], wedge[3]].some((p) => near(p, { x: DW_END.x, y: 200 }))).toBe(true);
    // The back: 54" + 9.9" along the B30 and the dishwasher, 9.9" + 18" along the B18; an end of 24" at each end.
    await expect(countValue(page, 'Island back & ends')).toHaveText('7.7 + 4 LF');
    await page.locator('.konvajs-content').first().screenshot({ path: testInfo.outputPath('island-plan.png') });
    await shoot3d(page, 'island', (n) => testInfo.outputPath(n));
  });
});
