import { test, expect as baseExpect, Page } from '@playwright/test';

// A range on a wall between two walls that turn 45° into the room: the
// countertop fills the corner on each side of the range. A blind corner sink
// base is a cabinet of its own, and its blind end is turned from its panel.
// Runs against the dev server with /api answered here.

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

// 20 px a foot, so 1" = 5/3 px and a base is 40 px deep.
const IN = 5 / 3;
const S = Math.SQRT1_2;
const cab = (id: string, code: string, x: number, y: number, widthIn: number, rotation: number) => ({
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
});
// Walls are 4" thick, drawn on their center line, standing behind the face.
const HALF = 2 * IN;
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

type Overlay = { walls: unknown[]; appliances: unknown[]; element_order: unknown[]; cabinets: { id: string; corner_side?: string }[] };

async function start(page: Page, boxes: object[], overlay: Overlay) {
  const server = { overlay };
  const sketch = () => ({
    id: 'sketch-1',
    estimate_id: ID,
    canvas_width: 1200,
    canvas_height: 900,
    scale_pixels_per_foot: 20,
    overlay_data: server.overlay,
  });
  const estimate = {
    id: ID,
    status: 'draft',
    kind: 'restoration',
    property_address: '1 Old Rd, Fairfax, VA 22030',
    tier: 'Standard',
    include_countertop: true,
    countertop_sqft: 0,
    boxes,
    line_items: [],
    appliance_list: [],
    group_members: [],
    total: 0,
  };

  await page.addInitScript(() => {
    localStorage.setItem('auth_token', 'test-token');
    localStorage.setItem('auth_user', JSON.stringify({ id: 'u1', username: 'admin', role: 'admin' }));
    localStorage.setItem('cabinet-estimate.view', 'tabs');
  });

  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/\/$/, '');
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

    if (path === '/api/auth/me') return json({ id: 'u1', username: 'admin', role: 'admin', is_active: true });
    if (path === '/api/cabinet-estimates') return json({ items: [], total: 0 });
    if (path === `/api/cabinet-estimates/${ID}/sketch`) return json(sketch());
    if (path === `/api/cabinet-estimates/${ID}/sketch/overlay`) {
      server.overlay = request.postDataJSON();
      return json(sketch());
    }
    if (path === `/api/cabinet-estimates/${ID}`) return json(estimate);
    return json([]);
  });

  await page.goto(`/cabinet-estimates/${ID}`);
  await page.getByRole('tab', { name: 'Sketch' }).click({ timeout: 90_000 });
  await page.locator('.konvajs-content').first().waitFor();
  await page.getByRole('button', { name: 'Fit the drawing to the view' }).click();
  return server;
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

test.describe('a range between angled walls, and a blind corner sink base', () => {
  test.use({ viewport: { width: 1500, height: 1100 } });

  test('the countertop fills the corner on each side of the range', async ({ page }, testInfo) => {
    // The range base on the north wall (face y = 40), x 200-260. B18 and DB15
    // on the wall that turns 45° into the room on the right, B18's left front
    // corner on the range's right front corner; B36 the same on the left.
    const b18 = { x: 260 + 40 * S, y: 80 - 40 * S };
    const db15 = { x: b18.x + 30 * S, y: b18.y + 30 * S };
    const b36 = { x: 200 - 100 * S, y: 80 + 20 * S };
    const rightFace = { x: b18.x - (b18.y - 40), y: 40 };
    const right = { x: rightFace.x + HALF * Math.tan(Math.PI / 8), y: 40 - HALF };
    const left = { x: 460 - right.x, y: right.y };
    const server = await start(
      page,
      [box('B36', 36, null, 0), box('RB36S', 36, 'range_base_slide_in', 1), box('B18', 18, null, 2), box('DB15', 15, 'drawer_base', 3)],
      {
        walls: [
          wall('nw', left.x - 120, left.y + 120, left.x, left.y),
          wall('n', left.x, left.y, right.x, right.y),
          wall('ne', right.x, right.y, right.x + 120, right.y + 120),
        ],
        appliances: [],
        element_order: [],
        cabinets: [
          cab('b36', 'B36', b36.x, b36.y, 36, -45),
          cab('range', 'RB36S', 200, 40, 36, 0),
          cab('b18', 'B18', b18.x, b18.y, 18, 45),
          cab('db15', 'DB15', db15.x, db15.y, 15, 45),
        ],
      }
    );
    await page.locator('.konvajs-content').first().screenshot({ path: testInfo.outputPath('range-plan.png') });

    await expect(countValue(page, 'Countertop')).toHaveText(/^[\d.]+ SF, 2 angled$/);
    const sf = Number((await countValue(page, 'Countertop').innerText()).split(' ')[0]);
    // B36 with its free end, B18 + DB15 with theirs, each 25.5" deep, and a
    // corner beside the range on each side.
    expect(sf).toBeGreaterThan((37.5 * 25.5 + 34.5 * 25.5) / 144);
    expect(sf).toBeLessThan(20);
    expect(server.overlay.cabinets).toHaveLength(4);
  });

  test("a blind corner sink base takes the end the side run covers, and turns back from its panel", async ({ page }, testInfo) => {
    // SBBC54 on the north wall, x 40-130, its right end in the north-east
    // corner; a B36 out in the room, to go down the east wall.
    const server = await start(page, [box('SBBC54', 54, 'blind_corner_sink', 0), box('B36', 36, null, 1)], {
      walls: [wall('n', 0, 40 - HALF, 130 + HALF, 40 - HALF), wall('e', 130 + HALF, 40 - HALF, 130 + HALF, 300)],
      appliances: [],
      element_order: [],
      cabinets: [cab('bc', 'SBBC54', 40, 40, 54, 0), cab('s', 'B36', 300, 200, 36, 90)],
    });
    const plan = page.locator('.konvajs-content').first();
    await plan.screenshot({ path: testInfo.outputPath('blind-left.png') });

    // Drag the B36 (its middle at 280, 230) onto the east wall, in front of the corner's right end.
    const from = await onScreen(page, 280, 230);
    const to = await onScreen(page, 111, 111);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await page.mouse.up();
    await expect.poll(() => server.overlay.cabinets.find(c => c.id === 's')).toMatchObject({ x: 130, y: 80 });
    // The corner's right end is behind the side run now: that end is blind.
    await expect.poll(() => server.overlay.cabinets.find(c => c.id === 'bc')?.corner_side).toBe('right');
    await plan.screenshot({ path: testInfo.outputPath('blind-right.png') });

    // Right-click its open part, now on the left: the panel names the cabinet and has its blind end on the right.
    const open = await onScreen(page, 60, 60);
    await page.mouse.click(open.x, open.y, { button: 'right' });
    const panel = page.getByRole('dialog', { name: /^Edit SBBC54/ });
    await expect(panel).toBeVisible();
    await expect(panel.getByText('Blind Corner Sink Base', { exact: true })).toBeVisible();
    await expect(panel.getByText(/^Blind corner sink/)).toBeVisible();
    await expect(panel.getByRole('radio', { name: 'Right' })).toBeChecked();

    // Turned back by hand, it stays so.
    await panel.getByText('Left', { exact: true }).click();
    await expect(panel.getByRole('radio', { name: 'Left' })).toBeChecked();
    await expect.poll(() => server.overlay.cabinets.find(c => c.id === 'bc')?.corner_side).toBe('left');
    await page.keyboard.press('Escape');
    await plan.screenshot({ path: testInfo.outputPath('blind-left-by-hand.png') });

    // The Front view draws the sink's false front in the open part.
    await page.getByText('Front', { exact: true }).click();
    await page.locator('.ce-stage').first().screenshot({ path: testInfo.outputPath('blind-left-front.png') });
  });

  test('dragged to the end of the run on a side wall, it joins that run in an L instead of turning onto the B36', async ({ page }, testInfo) => {
    // A west wall (face x = 40) with a B36 backed onto it, y 80-140; the
    // SBBC54 out in the room, its back to the south, x 310-400, y 220-260.
    const server = await start(page, [box('SBBC54', 54, 'blind_corner_sink', 0), box('B36', 36, null, 1)], {
      walls: [wall('w', 40 - HALF, 0, 40 - HALF, 200)],
      appliances: [],
      element_order: [],
      cabinets: [cab('s', 'B36', 40, 140, 36, 270), cab('bc', 'SBBC54', 400, 260, 54, 180)],
    });
    const plan = page.locator('.konvajs-content').first();

    // Its middle (355, 240) to below the B36's end, its left end on the wall: x 40-130, y 140-180.
    const from = await onScreen(page, 355, 240);
    const to = await onScreen(page, 87, 162);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await page.mouse.up();

    // It stays as the drag showed it: turned the same way, its front against the B36's end.
    const pose = (id: string) => {
      const c = server.overlay.cabinets.find(k => k.id === id) as unknown as { x: number; y: number; rotation: number };
      return [c.x, c.y, c.rotation].map(v => Math.round(v * 1000) / 1000);
    };
    await expect.poll(() => pose('bc')).toEqual([130, 180, 180]);
    expect(pose('s')).toEqual([40, 140, 270]);
    // The B36 covers its end by the wall: that end is blind.
    await expect.poll(() => server.overlay.cabinets.find(c => c.id === 'bc')?.corner_side).toBe('right');
    await page.keyboard.press('Escape');
    await plan.screenshot({ path: testInfo.outputPath('blind-l-off-the-run.png') });
  });
});
