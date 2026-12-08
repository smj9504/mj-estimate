import { test, expect as baseExpect, Page } from '@playwright/test';

// Cabinets dragged together (picked with a drag box) line up with the
// cabinets they're let go by, as a lone cabinet does: a side run brought up
// to a top run ends flush with it and in line with its backs, not a
// fraction of an inch off. Runs against the dev server with /api answered here.

const expect = baseExpect.configure({ timeout: 20_000 });

const ID = '55555555-5555-5555-5555-555555555555';

const box = (code: string, cab_type: string, width: number, specialty: string | null, order: number) => ({
  id: `box-${order}`,
  estimate_id: ID,
  code,
  cab_type,
  location: 'perimeter',
  width_inches: width,
  height_inches: cab_type === 'wall' ? 42 : 34.5,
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
  property_address: '1 Old Rd, Fairfax, VA 22030',
  tier: 'Standard',
  boxes: [
    box('RB30S', 'base', 30, 'range_base_slide_in', 0),
    box('B9', 'base', 9, null, 1),
    box('W2142', 'wall', 21, null, 2),
    box('LS36', 'base', 36, 'lazy_susan', 3),
    box('WDC2442', 'wall', 24, 'diagonal_corner_wall', 4),
    box('SB36', 'base', 36, 'sink_base', 5),
  ],
  line_items: [],
  appliance_list: [],
  group_members: [],
  total: 0,
};

const cab = (id: string, cab_type: string, x: number, y: number, width: number, height: number, rotation: number) => ({
  id,
  preset_code: id,
  cab_type,
  location: 'perimeter',
  x,
  y,
  width,
  height,
  rotation,
  label: id,
});

// 20 px a foot. The top run is backed at y = 40 and ends at x = 135; the
// side run turning down from its end (corner box x 140.5–200.5 when in
// place) starts 30 px (18") to the right and 0.75 px (0.45") low.
const SIDE_RUN = ['LS36', 'WDC2442', 'SB36'];
const OVERLAY = {
  walls: [],
  appliances: [],
  element_order: [],
  cabinets: [
    cab('RB30S', 'base', 70, 40, 50, 40, 0),
    cab('B9', 'base', 120, 40, 15, 40, 0),
    cab('W2142', 'wall', 120, 40, 35, 20, 0),
    cab('LS36', 'base', 225, 40.75, 60, 60, 90),
    cab('WDC2442', 'wall', 225, 40.75, 40, 40, 90),
    cab('SB36', 'base', 225, 100.75, 60, 40, 90),
  ],
};

interface Placed {
  id: string;
  x: number;
  y: number;
}

async function start(page: Page) {
  const server = { overlay: OVERLAY as { cabinets: Placed[] } };
  const sketch = () => ({
    id: 'sketch-1',
    estimate_id: ID,
    canvas_width: 1200,
    canvas_height: 900,
    scale_pixels_per_foot: 20,
    overlay_data: server.overlay,
  });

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
    if (path === `/api/cabinet-estimates/${ID}`) return json(ESTIMATE);
    return json([]);
  });

  await page.goto(`/cabinet-estimates/${ID}`);
  await page.getByRole('tab', { name: 'Sketch' }).click({ timeout: 90_000 });
  await page.locator('.konvajs-content').first().waitFor();
  return server;
}

/** Where a plan point is on the page. */
const onScreen = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([x, y]) => {
      const stage = (window as any).Konva.stages.find((s: any) => s.container().isConnected);
      const { left, top } = stage.container().getBoundingClientRect();
      const p = stage.getAbsoluteTransform().point({ x, y });
      return { x: left + p.x, y: top + p.y, zoom: stage.scaleX() as number };
    },
    [x, y]
  );

/** The cabinets as drawn: each one's back-left corner in the plan. */
const drawn = (page: Page) =>
  page.evaluate(() => {
    const stage = (window as any).Konva.stages.find((s: any) => s.container().isConnected);
    return stage.find('.sketch-item').map((n: any) => ({ id: n.id(), x: n.x(), y: n.y() }));
  });

const at = (cabinets: Placed[], id: string) => cabinets.find(c => c.id === id)!;

test.describe('dragging several cabinets at once', () => {
  test.use({ viewport: { width: 1500, height: 1100 } });

  test('a side run let go near the top run ends flush with it and in line', async ({ page }) => {
    const server = await start(page);

    // A drag box over the side run's right edge picks it, and nothing of the top run.
    const from = await onScreen(page, 240, 30);
    const to = await onScreen(page, 215, 150);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 6 });
    await page.mouse.up();

    // Drag the sink base, and with it the run, 28 px left: let go 2 px (1.2") short and 0.75 px low.
    const grab = await onScreen(page, 205, 130);
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x - 28 * grab.zoom, grab.y, { steps: 10 });
    await page.mouse.up();

    // Flush against B9 (x = 135, so the corner box's back-left corner at 195) and backed at y = 40,
    // on screen and once saved; the top run stays put.
    const rounded = (cabinets: Placed[]) =>
      [...SIDE_RUN, 'B9'].map(id => `${id} ${at(cabinets, id).x.toFixed(2)},${at(cabinets, id).y.toFixed(2)}`);
    const flush = ['LS36 195.00,40.00', 'WDC2442 195.00,40.00', 'SB36 195.00,100.00', 'B9 120.00,40.00'];
    expect(rounded(await drawn(page))).toEqual(flush);
    await expect.poll(() => rounded(server.overlay.cabinets)).toEqual(flush);
  });
});
