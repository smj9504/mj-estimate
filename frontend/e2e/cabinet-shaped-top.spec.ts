import { test, expect as baseExpect, Page } from '@playwright/test';

// A kitchen whose walls aren't square, with a peninsula: the Sketch draws
// the countertop to the cabinets' shape and counts its angled corner, the
// peninsula's open back and the trim; "Use" puts the top's area in the
// estimate, and the counts follow the plan on their own. Runs against the
// dev server with /api answered here.

const expect = baseExpect.configure({ timeout: 20_000 });

const ID = '66666666-6666-6666-6666-666666666666';

const box = (code: string, width: number, specialty: string | null, order: number, extra: object = {}) => ({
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
  ...extra,
});

const ESTIMATE = {
  id: ID,
  status: 'draft',
  kind: 'restoration',
  property_address: '1 Old Rd, Fairfax, VA 22030',
  tier: 'Standard',
  include_countertop: true,
  countertop_sqft: 0,
  countertop_angled_corners: 0,
  peninsula_back_panel_sqft: 0,
  boxes: [
    box('BBC45', 45, 'blind_corner', 0),
    box('B36', 36, null, 1),
    box('RB36S', 36, 'range_base_slide_in', 2),
    box('B15', 15, null, 3),
    box('DB15', 15, 'drawer_base', 4),
    box('B36', 36, null, 5),
  ],
  line_items: [],
  appliance_list: [],
  group_members: [],
  total: 0,
};

// 20 px a foot, so 1" = 5/3 px and a base is 40 px deep.
const IN = 5 / 3;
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

// The north wall's face is y = 40. Past B15 (x 235–260) the wall turns 45°
// into the room: DB15 turns with it, its left front corner on B15's right
// front corner, and its back on the angled wall. The B36 leg runs south in
// front of the blind corner's blind end with nothing behind it: a peninsula.
const S = Math.SQRT1_2;
const DB15 = { x: 260 + 40 * S, y: 80 - 40 * S };
const FACE_CORNER = { x: DB15.x - (DB15.y - 40), y: 40 };
// Walls are 4" thick, drawn on their center line, standing behind the face.
const HALF = 2 * IN;
const CENTER_CORNER = { x: FACE_CORNER.x + HALF * Math.tan(Math.PI / 8), y: 40 - HALF };
const wall = (id: string, sx: number, sy: number, ex: number, ey: number) => ({
  id,
  start_x: sx,
  start_y: sy,
  end_x: ex,
  end_y: ey,
  thickness: 4 * IN,
  color: '#333333',
  length_ft: Math.hypot(ex - sx, ey - sy) / 20,
});

const OVERLAY = {
  walls: [
    wall('north', 20, 40 - HALF, CENTER_CORNER.x, CENTER_CORNER.y),
    wall('angled', CENTER_CORNER.x, CENTER_CORNER.y, CENTER_CORNER.x + 100, CENTER_CORNER.y + 100),
  ],
  appliances: [],
  element_order: [],
  cabinets: [
    cab('bc', 'BBC45', 40, 40, 45, 0),
    cab('b36', 'B36', 115, 40, 36, 0),
    cab('range', 'RB36S', 175, 40, 36, 0),
    cab('b15', 'B15', 235, 40, 15, 0),
    cab('db15', 'DB15', DB15.x, DB15.y, 15, 45),
    cab('leg', 'B36', 40, 140, 36, -90),
  ],
};

async function start(page: Page, { estimate = ESTIMATE, openSketch = true }: { estimate?: object; openSketch?: boolean } = {}) {
  const sketch = {
    id: 'sketch-1',
    estimate_id: ID,
    canvas_width: 1200,
    canvas_height: 900,
    scale_pixels_per_foot: 20,
    overlay_data: OVERLAY,
  };

  await page.addInitScript(() => {
    localStorage.setItem('auth_token', 'test-token');
    localStorage.setItem('auth_user', JSON.stringify({ id: 'u1', username: 'admin', role: 'admin' }));
    localStorage.setItem('cabinet-estimate.view', 'tabs');
  });

  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname.replace(/\/$/, '');
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

    if (path === '/api/auth/me') return json({ id: 'u1', username: 'admin', role: 'admin', is_active: true });
    if (path === '/api/cabinet-estimates') return json({ items: [], total: 0 });
    if (path.startsWith(`/api/cabinet-estimates/${ID}/sketch`)) return json(sketch);
    if (path === `/api/cabinet-estimates/${ID}`) return json(estimate);
    return json([]);
  });

  await page.goto(`/cabinet-estimates/${ID}`);
  if (!openSketch) return;
  await page.getByRole('tab', { name: 'Sketch' }).click({ timeout: 90_000 });
  await page.locator('.konvajs-content').first().waitFor();
  await page.getByRole('button', { name: 'Fit the drawing to the view' }).click();
}

/** Where a plan point is on the page. */
const onScreen = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([x, y]) => {
      const stage = (window as any).Konva.stages.find((s: any) => s.container().isConnected);
      const { left, top } = stage.container().getBoundingClientRect();
      const p = stage.getAbsoluteTransform().point({ x, y });
      return { x: left + p.x, y: top + p.y };
    },
    [x, y]
  );

/** A plan count's value, from the bar under the drawing. */
const countValue = (page: Page, label: string) =>
  page.locator('.ce-count').filter({ has: page.getByText(label, { exact: true }) }).locator('.ce-count-value');

test.describe('a countertop drawn to angled walls and a peninsula', () => {
  test.use({ viewport: { width: 1500, height: 1100 } });

  test('the plan counts the angled corner and the open back, and Use puts the top in the estimate', async ({ page }, testInfo) => {
    await start(page);
    await page.locator('.konvajs-content').first().screenshot({ path: testInfo.outputPath('plan.png') });

    const counter = countValue(page, 'Countertop');
    await expect(counter).toHaveText(/^[\d.]+ SF, 1 angled$/);
    const sf = Number((await counter.innerText()).split(' ')[0]);
    // Each piece runs 1.5" past the fronts, the free ends and the leg's open
    // back: 82.5" x 25.5" along the north wall and the 27" x 36" leg, then
    // B15 and DB15 with the wedge between them.
    expect(sf).toBeGreaterThan((82.5 * 25.5 + 27 * 36 + 15 * 25.5 + 16.5 * 25.5) / 144);
    expect(sf).toBeLessThan(30);

    await expect(countValue(page, 'Peninsula back')).toHaveText('3 LF');

    await page.getByRole('button', { name: 'Use the countertop in the estimate' }).click();
    // The peninsula back follows the plan: nothing to press.
    await expect(page.getByRole('button', { name: 'Use the peninsula back in the estimate' })).toHaveCount(0);

    await page.getByRole('tab', { name: 'Edit' }).click();
    await expect(page.locator('#countertop_sqft')).toHaveValue(String(sf));
    await expect(page.locator('#countertop_angled_corners')).toHaveValue('1');
    // 36" of back, 34.5" high.
    await expect(page.locator('#peninsula_back_panel_sqft')).toHaveValue('8.6');
    await expect(page.locator('#peninsula_back_panel_sqft')).toBeDisabled();
  });

  test('Trim & Finished Panels and Angled Joints follow the plan, from when the page opens', async ({ page }, testInfo) => {
    // Counts typed in by hand before, and the Sketch not opened yet.
    const typed = {
      ...ESTIMATE,
      filler_count: 5,
      angled_joint_count: 0,
      end_panel_counts: { base: 0, wall: 1, tall: 0, refrigerator: 0 },
      dishwasher_return_panel_count: 2,
    };
    await start(page, { estimate: typed, openSketch: false });
    const field = (name: string) => page.locator(`#${name}`);
    const expectCounts = async (counts: Record<string, string>) => {
      for (const [name, value] of Object.entries(counts)) await expect(field(name)).toHaveValue(value);
    };
    // The blind corner's free left end, DB15's free right end and the leg's
    // free end take base panels; the leg's end at the blind corner's doors a filler.
    await expectCounts({
      filler_count: '1',
      angled_joint_count: '1',
      end_panel_base: '3',
      end_panel_wall: '0',
      end_panel_tall: '0',
      end_panel_refrigerator: '0',
      peninsula_back_panel_sqft: '8.6',
      dishwasher_return_panel_count: '0',
    });
    for (const name of ['filler_count', 'angled_joint_count', 'end_panel_base', 'end_panel_refrigerator', 'dishwasher_return_panel_count']) {
      await expect(field(name)).toBeDisabled();
    }
    await expect(page.getByTestId('trim-source')).toHaveText(/From the Sketch/);
    await page
      .locator('div')
      .filter({ has: page.getByTestId('trim-source') })
      .last()
      .screenshot({ path: testInfo.outputPath('trim-from-sketch.png') });

    // Take out the DB15 that turns with the angled wall: B15 now ends at the
    // wall (a filler), and no joint is angled.
    await page.getByRole('tab', { name: 'Sketch' }).click();
    await page.locator('.konvajs-content').first().waitFor();
    await page.getByRole('button', { name: 'Fit the drawing to the view' }).click();
    await expect(page.getByRole('button', { name: 'Use the trim & panels in the estimate' })).toHaveCount(0);
    const db15 = await onScreen(page, DB15.x - 7.5 * S, DB15.y + 32.5 * S);
    await page.mouse.click(db15.x, db15.y);
    await page.keyboard.press('Delete');
    await expect(countValue(page, 'Countertop')).toHaveText(/^[\d.]+ SF$/);

    await page.getByRole('tab', { name: 'Edit' }).click();
    await expectCounts({ filler_count: '2', angled_joint_count: '0', end_panel_base: '2', peninsula_back_panel_sqft: '8.6' });
  });

  test('ticking Include Countertop brings the angled corner the plan has, and it follows the plan', async ({ page }, testInfo) => {
    // Never priced with a countertop, and the Sketch not opened yet.
    await start(page, { estimate: { ...ESTIMATE, include_countertop: false }, openSketch: false });
    await page.getByRole('checkbox', { name: 'Include Countertop' }).check({ timeout: 90_000 });
    const corners = page.locator('#countertop_angled_corners');
    await expect(corners).toHaveValue('1');
    await expect(corners).toBeDisabled();
    await expect(page.getByText('From the Sketch').first()).toBeVisible();
    await page.locator('.ant-card').filter({ has: page.getByRole('checkbox', { name: 'Include Countertop' }) }).screenshot({ path: testInfo.outputPath('angled-corners.png') });

    // Take out the DB15 that turns with the angled wall: the top has no angled corner left.
    await page.getByRole('tab', { name: 'Sketch' }).click();
    await page.locator('.konvajs-content').first().waitFor();
    await page.getByRole('button', { name: 'Fit the drawing to the view' }).click();
    await expect(countValue(page, 'Countertop')).toHaveText(/, 1 angled$/);
    const db15 = await onScreen(page, DB15.x - 7.5 * S, DB15.y + 32.5 * S);
    await page.mouse.click(db15.x, db15.y);
    await page.keyboard.press('Delete');
    await expect(countValue(page, 'Countertop')).toHaveText(/^[\d.]+ SF$/);

    await page.getByRole('tab', { name: 'Edit' }).click();
    await expect(corners).toHaveValue('0');
  });
});
