import { test, expect as baseExpect, Page } from '@playwright/test';

// The oven in an oven cabinet is detached and reset with the cabinets: the
// Edit tab's Appliance Detach & Reset goes on with a wall oven listed, and the
// Sketch draws the oven in its cabinet. Runs against the dev server with /api
// answered here.

const expect = baseExpect.configure({ timeout: 20_000 });

const ID = '88888888-8888-8888-8888-888888888888';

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

// 20 px a foot, so 1" = 5/3 px.
const IN = 5 / 3;
const cab = (id: string, code: string, cabType: string, x: number, widthIn: number, heightIn: number) => ({
  id,
  preset_code: code,
  cab_type: cabType,
  location: 'perimeter',
  x,
  y: 40,
  width: widthIn * IN,
  height: 24 * IN,
  rotation: 0,
  label: code,
  width_in: widthIn,
  depth_in: 24,
  height_in: heightIn,
});

type Overlay = {
  walls: unknown[];
  element_order: unknown[];
  cabinets: { id: string }[];
  appliances: { type: string; host_id?: string | null }[];
};

async function start(page: Page) {
  const server: { overlay: Overlay } = {
    overlay: {
      walls: [{ id: 'n', start_x: 0, start_y: 40 - 2 * IN, end_x: 300, end_y: 40 - 2 * IN, thickness: 4 * IN, color: '#333333', length_ft: 15 }],
      appliances: [],
      element_order: [],
      cabinets: [cab('b', 'B30', 'base', 40, 30, 34.5), cab('oc', 'OC3084', 'tall', 40 + 30 * IN, 30, 84)],
    },
  };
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
    property_address: '2 Elm Ct, Fairfax, VA 22030',
    tier: 'Standard',
    include_appliance_rr: false,
    appliance_list: [],
    boxes: [box('B30', 'base', 30, 34.5, null, 0), box('OC3084', 'tall', 30, 84, 'oven_cabinet', 1)],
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
    if (path === `/api/cabinet-estimates/${ID}`) return json(estimate);
    return json([]);
  });

  await page.goto(`/cabinet-estimates/${ID}`);
  return server;
}

test.use({ viewport: { width: 1500, height: 1100 } });

test("an oven cabinet's oven is on the detach & reset list and drawn in its cabinet", async ({ page }, testInfo) => {
  const server = await start(page);

  // Edit tab: the list is on, with one wall oven.
  const detachReset = page.getByRole('checkbox', { name: 'Appliance Detach & Reset' });
  await expect(detachReset).toBeChecked({ timeout: 90_000 });
  const wallOven = page.getByRole('checkbox', { name: 'Wall Oven' });
  await expect(wallOven).toBeChecked();
  await expect(wallOven.locator('xpath=ancestor::div[1]').getByRole('spinbutton')).toHaveValue('1');
  await wallOven.locator('xpath=ancestor::div[2]').screenshot({ path: testInfo.outputPath('detach-reset-list.png') });

  // Sketch: the oven sits in the oven cabinet.
  await page.getByRole('tab', { name: 'Sketch' }).click();
  await page.locator('.konvajs-content').first().waitFor();
  await page.getByRole('button', { name: 'Fit the drawing to the view' }).click();
  await expect.poll(() => server.overlay.appliances.map(a => [a.type, a.host_id])).toEqual([['wall_oven', 'oc']]);
  await page.locator('.konvajs-content').first().screenshot({ path: testInfo.outputPath('oven-in-cabinet.png') });
});
