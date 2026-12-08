import { test, expect as baseExpect, Page } from '@playwright/test';
import * as fs from 'fs';

// An island finished on its back and ends (shaker frames here), with posts at
// its corners and a corner clipped or rounded. Each corner is set by
// right-clicking an island cabinet on the Sketch. The Edit tab's corner and
// post counts follow the plan, from the saved sketch before the Sketch is open
// and live once it is. Runs against the dev server with /api answered here;
// `server` stands in for the backend's estimate and sketch.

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

/** Right-click an island cabinet at a plan point: its edit panel. */
const editAt = async (page: Page, x: number, y: number) => {
  const at = await onScreen(page, x, y);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  const panel = page.getByRole('dialog', { name: /^Edit B30/ });
  await expect(panel).toBeVisible();
  return panel;
};

/** Pick the Decorative posts rule: from the list that is open, not one fading out. */
const pickPosts = async (page: Page, rule: string) => {
  await page.locator('#island_posts').click({ force: true });
  await page
    .locator('.ant-select-dropdown:not([class*="-leave"]):visible .ant-select-item-option')
    .filter({ hasText: rule })
    .click();
};

test.describe('an island finished with shaker panels, posts and a clipped corner', () => {
  test.use({ viewport: { width: 1500, height: 1100 } });

  test('a corner clipped on the Sketch cuts the island, is counted, and its panels and posts go to the estimate', async ({ page }, testInfo) => {
    const server = await start(page);

    // Before the Sketch is opened, the posts come from the saved sketch: one at each of the four corners.
    const posts = page.locator('#island_post_count');
    await expect(posts).toHaveValue('4', { timeout: 90_000 });
    await expect(posts).toBeDisabled();
    await expect(page.locator('#island_countertop_clipped_corners')).toHaveValue('0');

    await openSketch(page);
    const plan = page.locator('.konvajs-content').first();
    await expect(countValue(page, 'Island back & ends')).toHaveText('7.5 + 4 LF, 4 posts');

    // The back-left corner (the back and an end show there): Clip, 10" back along each side by default.
    const panel = await editAt(page, 125, 220);
    const backLeft = panel.getByRole('radiogroup', { name: 'Back left corner' });
    await backLeft.getByText('Clip', { exact: true }).click();
    await expect(panel.getByRole('spinbutton', { name: 'Back left cut back' })).toHaveValue(/^10(\.0)?$/);
    // The front-left corner has doors on one side: rounded only.
    const frontLeft = panel.getByRole('radiogroup', { name: 'Front left corner' });
    await expect(frontLeft.getByRole('radio', { name: 'Clip' })).toBeDisabled();
    // Off the corner rows, so their tip doesn't cover them in the picture.
    await page.mouse.move(5, 5);
    await expect(page.locator('.ant-tooltip:not(.ant-tooltip-hidden)')).toHaveCount(0);
    await panel.screenshot({ path: testInfo.outputPath('corner-panel.png') });
    await page.keyboard.press('Escape');

    await expect
      .poll(() => server.overlay.island_corners)
      .toEqual([{ cabinet_id: 'a', corner: 'back_left', kind: 'clip', size_in: 10 }]);
    await expect(countValue(page, 'Island top')).toHaveText(/^[\d.]+ SF, 1 clipped$/);
    // 80" of back; the ends' 14" and 24" and the cut's 10√2".
    await expect(countValue(page, 'Island back & ends')).toHaveText('6.7 + 4.3 LF, 5 posts');
    await plan.screenshot({ path: testInfo.outputPath('plan-clipped.png') });

    await page.getByRole('button', { name: 'Use the island back & ends in the estimate' }).click();

    // The 3D view draws the cut, the shaker frames and the posts.
    await page.getByText('3D', { exact: true }).click();
    await page.waitForTimeout(2500);
    const view = page.locator('canvas').first();
    await view.screenshot({ path: testInfo.outputPath('island-3d.png') });
    // Around to the back, where the frames and the posts show.
    const frame = (await view.boundingBox())!;
    const mid = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 };
    for (let turn = 0; turn < 3; turn += 1) {
      await page.mouse.move(mid.x + frame.width * 0.3, mid.y);
      await page.mouse.down();
      await page.mouse.move(mid.x - frame.width * 0.3, mid.y, { steps: 20 });
      await page.mouse.up();
    }
    await page.waitForTimeout(1000);
    await view.screenshot({ path: testInfo.outputPath('island-3d-back.png') });

    await page.getByRole('tab', { name: 'Edit' }).click();
    await expect(page.locator('#island_countertop_clipped_corners')).toHaveValue('1');
    await expect(page.locator('#island_countertop_clipped_corners')).toBeDisabled();
    await expect(posts).toHaveValue('5');
    // 6.7 LF and 4.3 LF at the 34.5" panel height.
    await expect(page.locator('#island_back_panel_sqft')).toHaveValue('19.3');
    await expect(page.locator('#island_end_panel_sqft')).toHaveValue('12.4');
    await page.getByText('Island Panels', { exact: true }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('edit-tab.png') });

    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => server.saves.at(-1)).toMatchObject({
      island_panel_style: 'shaker',
      island_posts: 'corners',
      island_post_count: 5,
      island_countertop_clipped_corners: 1,
      island_countertop_rounded_corners: 0,
      island_back_panel_sqft: 19.3,
      island_end_panel_sqft: 12.4,
    });
  });

  test('a rounded corner is counted, and the post rule changes the count the plan gives', async ({ page }) => {
    const server = await start(page);
    await openSketch(page);

    const panel = await editAt(page, 225, 220);
    await panel.getByRole('radiogroup', { name: 'Front right corner' }).getByText('Round', { exact: true }).click();
    await expect(panel.getByRole('spinbutton', { name: 'Front right radius' })).toHaveValue(/^3(\.0)?$/);
    await page.keyboard.press('Escape');
    await expect
      .poll(() => server.overlay.island_corners)
      .toEqual([{ cabinet_id: 'c', corner: 'front_right', kind: 'round', size_in: 3 }]);
    await expect(countValue(page, 'Island top')).toHaveText(/^[\d.]+ SF, 1 rounded$/);
    // A rounded corner is the top's alone: the cabinets, the panels and the posts stay as they were.
    await expect(countValue(page, 'Island back & ends')).toHaveText('7.5 + 4 LF, 4 posts');

    await page.getByRole('tab', { name: 'Edit' }).click();
    await expect(page.locator('#island_countertop_rounded_corners')).toHaveValue('1');

    // Posts between the back panels too: one at each joint of the three cabinets' backs.
    await pickPosts(page, 'Corners + between back panels');
    await expect(page.locator('#island_post_count')).toHaveValue('6');
    await pickPosts(page, 'No posts');
    await expect(page.locator('#island_post_count')).toHaveValue('0');
  });

  test('a corner the saved sketch clips is counted before the Sketch is opened', async ({ page }) => {
    await start(page, { ...OVERLAY, island_corners: [{ cabinet_id: 'c', corner: 'back_right', kind: 'clip', size_in: 12 }] });
    await expect(page.locator('#island_countertop_clipped_corners')).toHaveValue('1', { timeout: 90_000 });
    await expect(page.locator('#island_post_count')).toHaveValue('5');
    await expect(page.getByText('From the Sketch').first()).toBeVisible();
  });

  test("the design quote's plan and 3D pictures show the clipped corner, the frames and the posts", async ({ page }, testInfo) => {
    // Calculated: a draft has no PDFs.
    const server = await start(
      page,
      { ...OVERLAY, island_corners: [{ cabinet_id: 'c', corner: 'back_right', kind: 'clip', size_in: 12 }] },
      { status: 'calculated', total: 18000, island_post_count: 5, island_countertop_clipped_corners: 1 }
    );
    await page.getByRole('button', { name: /^Export/ }).hover({ timeout: 120_000 });
    await page.getByRole('menuitem', { name: /Design quote/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Design quote' });
    await expect(dialog).toBeVisible();
    const download = page.waitForEvent('download', { timeout: 150_000 });
    await dialog.getByRole('button', { name: 'Export PDF' }).click();
    await download;
    await expect.poll(() => server.quotes.length).toBe(1);

    const { plan, views } = server.quotes[0].drawings!;
    expect(plan).toBeTruthy();
    fs.writeFileSync(testInfo.outputPath('quote-plan.png'), Buffer.from(plan!, 'base64'));
    expect(views!.length).toBeGreaterThan(0);
    views!.forEach((v, i) => fs.writeFileSync(testInfo.outputPath(`quote-view-${i}.png`), Buffer.from(v.image, 'base64')));
  });
});
