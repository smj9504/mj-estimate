import { test, expect as baseExpect, Page } from '@playwright/test';

// The wall behind the range hood, tiled on up in the backsplash's tile: the
// Sketch measures it between the uppers either side of the range, "Use in
// estimate" puts it on the Edit tab, and ticking it draws it in 3D and saves
// it with the estimate. Runs against the dev server with /api answered here.

const expect = baseExpect.configure({ timeout: 20_000 });

const ID = '99999999-9999-9999-9999-999999999999';

const box = (code: string, cabType: string, width: number, height: number, specialty: string | null, order: number) => ({
  id: `box-${order}`,
  estimate_id: ID,
  code,
  cab_type: cabType,
  location: 'perimeter',
  width_inches: width,
  height_inches: height,
  is_specialty: !!specialty,
  specialty_type: specialty,
  has_glass_door: false,
  qty: 1,
  display_order: order,
});

// 20 px a foot, so 1" = 5/3 px; the wall's face on y = 40.
const IN = 5 / 3;
const cab = (id: string, code: string, cabType: string, x: number, widthIn: number, heightIn: number) => {
  const depth = cabType === 'wall' ? 12 : 24;
  return {
    id,
    preset_code: code,
    cab_type: cabType,
    location: 'perimeter',
    x,
    y: 40,
    width: widthIn * IN,
    height: depth * IN,
    rotation: 0,
    label: code,
    width_in: widthIn,
    depth_in: depth,
    height_in: heightIn,
  };
};

async function start(page: Page) {
  const server: { overlay: unknown; saves: Record<string, unknown>[] } = {
    // B30 · RB30S · B30 along the wall, a W3030 over each B30: the range has an upper either side.
    overlay: {
      walls: [{ id: 'n', start_x: 0, start_y: 40 - 2 * IN, end_x: 300, end_y: 40 - 2 * IN, thickness: 4 * IN, color: '#333333', length_ft: 15 }],
      appliances: [],
      element_order: [],
      cabinets: [
        cab('a', 'B30', 'base', 40, 30, 34.5),
        cab('r', 'RB30S', 'base', 40 + 30 * IN, 30, 34.5),
        cab('b', 'B30', 'base', 40 + 60 * IN, 30, 34.5),
        cab('u1', 'W3030', 'wall', 40, 30, 30),
        cab('u2', 'W3030', 'wall', 40 + 60 * IN, 30, 30),
      ],
    },
    saves: [],
  };
  const sketch = () => ({
    id: 'sketch-1',
    estimate_id: ID,
    canvas_width: 1200,
    canvas_height: 900,
    scale_pixels_per_foot: 20,
    overlay_data: server.overlay,
  });
  let estimate: Record<string, unknown> = {
    id: ID,
    status: 'draft',
    kind: 'restoration',
    property_address: '4 Birch Ln, Fairfax, VA 22030',
    tier: 'Standard',
    include_backsplash: true,
    backsplash_type: 'subway_tile',
    backsplash_sqft: 13.5,
    include_hood_wall_tile: false,
    hood_wall_tile_sqft: null,
    appliance_list: [],
    boxes: [
      box('B30', 'base', 30, 34.5, null, 0),
      box('RB30S', 'base', 30, 34.5, 'range_base_slide_in', 1),
      box('B30', 'base', 30, 34.5, null, 2),
      box('W3030', 'wall', 30, 30, null, 3),
      box('W3030', 'wall', 30, 30, null, 4),
    ],
    line_items: [],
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
    if (path === `/api/cabinet-estimates/${ID}`) {
      if (request.method() === 'PUT') {
        const payload = request.postDataJSON();
        server.saves.push(payload);
        estimate = { ...estimate, ...payload };
      }
      return json(estimate);
    }
    return json([]);
  });

  await page.goto(`/cabinet-estimates/${ID}`);
  return server;
}

test.use({ viewport: { width: 1500, height: 1100 } });

test('the wall behind the hood is measured on the Sketch, priced from the Edit tab and drawn in 3D', async ({ page }, testInfo) => {
  const server = await start(page);
  const hoodWall = page.getByRole('checkbox', { name: 'Tile the wall behind the hood' });
  await expect(hoodWall).not.toBeChecked({ timeout: 90_000 });

  // Sketch: between the two uppers, 30" wide, from the backsplash's top (54") to the uppers' tops (84").
  await page.getByRole('tab', { name: 'Sketch' }).click();
  await page.locator('.konvajs-content').first().waitFor();
  await page.locator('.ce-count').filter({ has: page.getByText('Backsplash', { exact: true }) }).getByText('Backsplash').hover();
  const count = page.getByTestId('hood-wall-count');
  await expect(count).toHaveText('Wall behind the hood: 6.3 SF (30" wide, 54" to 84" off the floor) — if tiled on up');
  await count.locator('xpath=ancestor::div[1]').screenshot({ path: testInfo.outputPath('backsplash-count.png') });
  await page.getByRole('button', { name: 'Use the backsplash in the estimate' }).click();

  // Edit tab: the area is in, priced once ticked.
  await page.getByRole('tab', { name: 'Edit' }).click();
  await hoodWall.check();
  await expect(page.locator('#hood_wall_tile_sqft')).toHaveValue('6.3');
  await page
    .locator('.ant-card')
    .filter({ has: hoodWall })
    .screenshot({ path: testInfo.outputPath('edit-tab.png') });

  // 3D: the tile on up the wall between the uppers.
  await page.getByRole('tab', { name: 'Sketch' }).click();
  await page.getByText('3D', { exact: true }).click();
  await page.getByRole('button', { name: /Eye level/ }).click({ timeout: 60_000 });
  await page.waitForTimeout(2000);
  await page.screenshot({ path: testInfo.outputPath('3d.png') });
  await page.getByText('Realistic', { exact: true }).click();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: testInfo.outputPath('3d-realistic.png') });

  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => server.saves.at(-1)).toMatchObject({ include_hood_wall_tile: true, hood_wall_tile_sqft: 6.3 });
});
