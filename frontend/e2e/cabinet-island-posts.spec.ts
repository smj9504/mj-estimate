import { test, expect as baseExpect, Page } from '@playwright/test';

// Decorative posts placed one by one on the island in the Sketch: a post
// dragged along the island stays where it is dropped, a picked one goes with
// Delete, and with the island picked each corner and panel break without a
// post shows dashed, to click for one. The first change sets the Edit tab's
// Decorative posts to "Placed on the Sketch", and the posts are saved with the
// sketch. Runs against the dev server with /api answered here; `server`
// stands in for the backend's estimate and sketch.

const expect = baseExpect.configure({ timeout: 20_000 });

const ID = '66666666-6666-6666-6666-666666666666';

const box = (code: string, width: number, location: 'perimeter' | 'island', order: number, qty = 1) => ({
  id: `box-${code}-${location}`,
  code,
  cab_type: 'base',
  location,
  width_inches: width,
  height_inches: 34.5,
  is_specialty: false,
  specialty_type: null,
  has_glass_door: false,
  qty,
  display_order: order,
});

const ESTIMATE = {
  id: ID,
  status: 'draft',
  kind: 'restoration',
  property_address: '1 Old Rd, Fairfax, VA 22030',
  tier: 'Stock',
  boxes: [box('B36', 36, 'perimeter', 0), box('B30', 30, 'island', 1, 3)],
  line_items: [],
  appliance_list: [],
  group_members: [],
  total: 0,
  island_type: 'custom',
  include_countertop: true,
  countertop_material: 'Granite',
  island_seating_overhang_in: 0,
  island_back_panel_sqft: 0,
  island_end_panel_sqft: 0,
  island_two_sided: false,
  island_panel_style: 'shaker',
  island_posts: 'corners',
  island_post_count: 0,
  island_countertop_clipped_corners: 0,
  island_countertop_rounded_corners: 0,
};

// 20 px a foot, so 1" = 5/3 px: a B30 is 50 px wide and 40 px deep.
const IN = 5 / 3;
const cab = (id: string, code: string, location: 'perimeter' | 'island', x: number, y: number, widthIn: number) => ({
  id,
  preset_code: code,
  cab_type: 'base',
  location,
  x,
  y,
  width: widthIn * IN,
  height: 24 * IN,
  rotation: 0,
  label: code,
  width_in: widthIn,
  depth_in: 24,
  height_in: 34.5,
});

const wall = { id: 'north', start_x: 20, start_y: 40 - 2 * IN, end_x: 400, end_y: 40 - 2 * IN, thickness: 4 * IN, color: '#333333', length_ft: 19 };

// A straight island of three B30s, its back (y 200) toward the perimeter run and its doors facing south.
const OVERLAY = {
  walls: [wall],
  appliances: [],
  element_order: [],
  cabinets: [
    cab('p', 'B36', 'perimeter', 40, 40, 36),
    cab('a', 'B30', 'island', 100, 200, 30),
    cab('b', 'B30', 'island', 150, 200, 30),
    cab('c', 'B30', 'island', 200, 200, 30),
  ],
};

interface Server {
  estimate: Record<string, unknown>;
  overlay: Record<string, any>;
  saves: Record<string, any>[];
  /** Every design quote exported, as sent: its drawings come from the browser. */
  quotes: { drawings?: { plan?: string; views?: { label: string; image: string }[] } }[];
}

async function start(page: Page, overlay: Record<string, unknown> = OVERLAY, estimate: object = {}): Promise<Server> {
  const server: Server = { estimate: { ...ESTIMATE, ...estimate }, overlay: { ...overlay }, saves: [], quotes: [] };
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
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = '.tsqd-parent-container { display: none !important; }';
      document.head.appendChild(style);
    });
  });

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/\/$/, '');
    const method = request.method();
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

    if (path === '/api/auth/me') return json({ id: 'u1', username: 'admin', role: 'admin', is_active: true });
    if (path === '/api/cabinet-estimates') return json({ items: [], total: 0 });
    if (path === `/api/cabinet-estimates/${ID}/sketch`) return json(sketch());
    if (path === `/api/cabinet-estimates/${ID}/export/design-quote-pdf`) {
      server.quotes.push(request.postDataJSON());
      return route.fulfill({
        status: 200,
        contentType: 'application/pdf',
        headers: { 'Content-Disposition': 'attachment; filename="kitchen_cabinet_quote.pdf"' },
        body: '%PDF-1.4 test',
      });
    }
    if (path === `/api/cabinet-estimates/${ID}/sketch/overlay`) {
      server.overlay = request.postDataJSON();
      return json(sketch());
    }
    if (path === `/api/cabinet-estimates/${ID}`) {
      if (method === 'PUT') {
        const payload = request.postDataJSON();
        server.saves.push(payload);
        server.estimate = { ...server.estimate, ...payload };
      }
      return json(server.estimate);
    }
    return json([]);
  });

  await page.goto(`/cabinet-estimates/${ID}`);
  return server;
}

const openSketch = async (page: Page) => {
  await page.getByRole('tab', { name: 'Sketch' }).click({ timeout: 90_000 });
  await page.locator('.konvajs-content').first().waitFor();
  await page.getByRole('button', { name: 'Fit the drawing to the view' }).click();
};

/** Where a plan point is on the page. */
const onScreen = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([x, y]) => {
      // The plan's stage: the one on the page that shows (the Edit tab may hold one of its own, hidden).
      const stage = (window as any).Konva.stages.find(
        (s: any) => s.container().isConnected && s.container().getBoundingClientRect().width > 0
      );
      const { left, top } = stage.container().getBoundingClientRect();
      const p = stage.getAbsoluteTransform().point({ x, y });
      return { x: left + p.x, y: top + p.y };
    },
    [x, y]
  );

/** A plan count's value, from the bar under the drawing. */
const countValue = (page: Page, label: string) =>
  page.locator('.ce-count').filter({ has: page.getByText(label, { exact: true }) }).locator('.ce-count-value');

/** Pick the Decorative posts rule: from the list that is open, not one fading out. */
const pickPosts = async (page: Page, rule: string) => {
  await page.locator('#island_posts').click({ force: true });
  await page
    .locator('.ant-select-dropdown:not([class*="-leave"]):visible .ant-select-item-option')
    .filter({ hasText: rule })
    .click();
};

// Where each post stands in the plan (px). The island's back is y = 200, its doors face y = 240, its ends
// are x = 100 and 250; a post stands 1.25" out past each side it is on, its middle 0.5" (0.83 px) in.
const POST = {
  backRight: { x: 249.2, y: 200.8 },
  frontLeft: { x: 100.8, y: 239.2 },
  breakAB: { x: 150, y: 200.8 },
};

const postsRule = (page: Page) =>
  page.locator('.ant-form-item').filter({ has: page.locator('#island_posts') }).locator('.ant-select-selection-item');

test.describe('decorative posts placed on the Sketch', () => {
  test.use({ viewport: { width: 1500, height: 1100 } });

  test('a post dragged, taken away or added on the plan stands there, is saved with the sketch and counted', async ({ page }, testInfo) => {
    const server = await start(page);
    const posts = page.locator('#island_post_count');
    await expect(posts).toHaveValue('4', { timeout: 90_000 });

    await openSketch(page);
    const plan = page.locator('.konvajs-content').first();
    const finish = countValue(page, 'Island back & ends');
    await expect(finish).toHaveText('7.5 + 4 LF, 4 posts');

    // The back-right corner's post, dragged along the back to the middle of the middle cabinet.
    const from = await onScreen(page, POST.backRight.x, POST.backRight.y);
    const to = await onScreen(page, 175, 196);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await page.mouse.up();
    await expect(page.getByText('Decorative posts set to "Placed on the Sketch" on the Edit tab')).toBeVisible();
    await expect.poll(() => server.overlay.island_posts_placed?.length).toBe(4);
    // Saved against the cabinet it stands on: 15" along the middle B30's back.
    expect(server.overlay.island_posts_placed).toContainEqual({ cabinet_id: 'b', x_in: 15, y_in: 0 });
    await expect(finish).toHaveText('7.5 + 4 LF, 4 posts');

    // The front-left corner's post, picked and taken away; the cabinet under it stays.
    const frontLeft = await onScreen(page, POST.frontLeft.x, POST.frontLeft.y);
    await page.mouse.click(frontLeft.x, frontLeft.y);
    await page.keyboard.press('Delete');
    await expect(finish).toHaveText('7.5 + 4 LF, 3 posts');
    await expect.poll(() => server.overlay.island_posts_placed?.length).toBe(3);
    expect(server.overlay.cabinets).toHaveLength(4);

    // With the island picked, every corner and panel break without a post shows dashed: one click puts a post there.
    const cabinet = await onScreen(page, 125, 225);
    await page.mouse.click(cabinet.x, cabinet.y);
    await page.mouse.move(5, 5);
    await plan.screenshot({ path: testInfo.outputPath('post-spots.png') });
    const spot = await onScreen(page, POST.breakAB.x, POST.breakAB.y);
    await page.mouse.click(spot.x, spot.y);
    await expect(finish).toHaveText('7.5 + 4 LF, 4 posts');
    await expect.poll(() => server.overlay.island_posts_placed?.length).toBe(4);
    expect(server.overlay.island_posts_placed).toContainEqual({ cabinet_id: 'a', x_in: 30, y_in: 0 });

    // Undo takes the new post away, redo puts it back.
    await page.keyboard.press('Control+z');
    await expect(finish).toHaveText('7.5 + 4 LF, 3 posts');
    await page.keyboard.press('Control+Shift+z');
    await expect(finish).toHaveText('7.5 + 4 LF, 4 posts');
    await page.keyboard.press('Escape');
    await page.mouse.move(5, 5);
    await plan.screenshot({ path: testInfo.outputPath('posts-placed.png') });

    // The 3D view stands them where the plan does.
    await page.getByText('3D', { exact: true }).click();
    await page.waitForTimeout(2500);
    const view = page.locator('canvas').first();
    const frame = (await view.boundingBox())!;
    const mid = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
    for (let turn = 0; turn < 3; turn += 1) {
      await page.mouse.move(mid.x + frame.width * 0.3, mid.y);
      await page.mouse.down();
      await page.mouse.move(mid.x - frame.width * 0.3, mid.y, { steps: 20 });
      await page.mouse.up();
    }
    await page.waitForTimeout(1000);
    await view.screenshot({ path: testInfo.outputPath('posts-3d-back.png') });

    // The Edit tab says so, counts them from the Sketch, and the estimate saves it.
    await page.getByRole('tab', { name: 'Edit' }).click();
    await expect(postsRule(page)).toHaveText('Placed on the Sketch');
    await expect(posts).toHaveValue('4');
    await expect(posts).toBeDisabled();
    await page.keyboard.press('Control+s');
    await expect.poll(() => server.saves.at(-1)?.island_posts).toBe('custom');
    expect(server.saves.at(-1)?.island_post_count).toBe(4);
  });

  test('posts saved with the sketch count before it opens, and the rule can go back to the corners and return', async ({ page }) => {
    const placed = [
      { cabinet_id: 'b', x_in: 15, y_in: 0 },
      { cabinet_id: 'a', x_in: 0, y_in: 0 },
      // On a cabinet since deleted: not drawn, not counted.
      { cabinet_id: 'gone', x_in: 0, y_in: 0 },
    ];
    await start(page, { ...OVERLAY, island_posts_placed: placed }, { island_posts: 'custom', island_post_count: 3 });
    const posts = page.locator('#island_post_count');
    await expect(posts).toHaveValue('2', { timeout: 90_000 });
    await expect(postsRule(page)).toHaveText('Placed on the Sketch');
    await pickPosts(page, 'At the corners');
    await expect(posts).toHaveValue('4');
    await pickPosts(page, 'Placed on the Sketch');
    await expect(posts).toHaveValue('2');

    await openSketch(page);
    await expect(countValue(page, 'Island back & ends')).toHaveText('7.5 + 4 LF, 2 posts');
  });

  test('with No posts, the plan shows none and offers none', async ({ page }) => {
    await start(page, OVERLAY, { island_posts: 'none' });
    await openSketch(page);
    await expect(countValue(page, 'Island back & ends')).toHaveText('7.5 + 4 LF');
    const cabinet = await onScreen(page, 125, 225);
    await page.mouse.click(cabinet.x, cabinet.y);
    const spots = await page.evaluate(() => {
      const stage = (window as any).Konva.stages.find(
        (s: any) => s.container().isConnected && s.container().getBoundingClientRect().width > 0
      );
      return stage.find('.island-post-spot').length + stage.find('.island-post').length;
    });
    expect(spots).toBe(0);
  });
});
