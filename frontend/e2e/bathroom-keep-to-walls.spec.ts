import { test, expect as baseExpect, Page } from '@playwright/test';

// Fixtures and the walls on the sketch: what's added goes on a wall; a tub
// stops at the walls dragged, sized by its handles or given a size; doors,
// windows and mirrors stay on a wall, turned to it.
// Runs against the dev server with /api answered here.

const expect = baseExpect.configure({ timeout: 20_000 });

const ID = '70707070-7070-7070-7070-707070707070';
const FT = 40;

const wall = (id: string, x0: number, y0: number, x1: number, y1: number) => ({
  id, start: { x: x0 * FT, y: y0 * FT }, end: { x: x1 * FT, y: y1 * FT }, thickness: 4, heightInches: 96,
});
// An 8' x 10' bathroom
const WALLS = [wall('n', 0, 0, 8, 0), wall('e', 8, 0, 8, 10), wall('s', 8, 10, 0, 10), wall('w', 0, 10, 0, 0)];
const SKETCH = {
  version: '1.0.0', walls: WALLS,
  rooms: [{
    id: 'bath', name: 'Bathroom', roomType: 'bathroom', heightInches: 96,
    boundary: WALLS.map((w) => w.start), wallIds: WALLS.map((w) => w.id),
    floorAreaSF: 80, netFloorAreaSF: 80, wallAreaSF: 288, perimeterLF: 36,
  }],
  fixtures: [],
  tileZones: [], damageZones: [], drywallRepairZones: [], insulationZones: [],
  settings: { pixelsPerFoot: FT, snapToGrid: true, gridSizeFt: 0.125, showGrid: true, showDimensions: true, showAreaLabels: true, showTileZones: true },
};

/** A plan point (inches) on screen */
const onScreen = (page: Page, xIn: number, yIn: number) => page.evaluate(([x, y, k]) => {
  const Konva = (window as any).Konva;
  const stage = Konva.stages.find((s: any) => s.container().isConnected && s.container().offsetWidth > 0);
  const box = stage.container().getBoundingClientRect();
  const scale = stage.scaleX();
  return { x: box.left + stage.x() + x * k * scale, y: box.top + stage.y() + y * k * scale };
}, [xIn, yIn, FT / 12] as const);

async function settled(page: Page) {
  let last = '';
  await expect.poll(async () => {
    const now = JSON.stringify(await onScreen(page, 0, 0));
    const same = now === last;
    last = now;
    return same;
  }, { intervals: [300] }).toBe(true);
}

/** Every fixture as drawn: its sides (inches) and how it's turned */
const drawn = (page: Page) => page.evaluate((k) => {
  const Konva = (window as any).Konva;
  const stage = Konva.stages.find((s: any) => s.container().isConnected && s.container().offsetWidth > 0);
  const r = (v: number) => Math.round(v * 10) / 10 + 0;
  return stage.find('Group')
    .filter((g: any) => g.draggable() && g.getChildren()[0]?.getClassName() === 'Rect')
    .map((g: any) => {
      const hit = g.getChildren()[0];
      const quarter = Math.round(g.rotation() / 90) % 2 !== 0;
      const w = (quarter ? hit.height() : hit.width()) / k;
      const h = (quarter ? hit.width() : hit.height()) / k;
      return {
        left: r(g.x() / k - w / 2), right: r(g.x() / k + w / 2), top: r(g.y() / k - h / 2), bottom: r(g.y() / k + h / 2),
        turn: r(g.rotation()),
      };
    });
}, FT / 12);

async function open(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('auth_token', 'test-token');
    localStorage.setItem('auth_user', JSON.stringify({ id: 'u1', username: 'admin', role: 'admin' }));
  });
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === `/api/bathroom-estimates/${ID}`) {
      return json({
        id: ID, kind: 'restore', status: 'draft', property_address: '12 Elm St', line_items: [], group_members: [],
        walls_spec: { wall_finish: 'paint' }, floor_spec: { material: 'porcelain' }, sketch_data: SKETCH,
      });
    }
    if (path === '/api/auth/me') return json({ id: 'u1', username: 'admin', role: 'admin', is_active: true });
    return json([]);
  });
  await page.goto(`/bathroom-estimates/${ID}`, { timeout: 180_000 });
  await page.getByRole('tab', { name: /Sketch/ }).click();
  await settled(page);
  // Down a little, so what's dragged past a wall stays on the canvas
  const mid = await onScreen(page, 48, 60);
  await page.mouse.move(mid.x, mid.y);
  await page.mouse.wheel(0, -120);
  await settled(page);
}

const panel = (page: Page) => page.locator('.bes-panel');

async function add(page: Page, name: RegExp) {
  await page.mouse.move(5, 5);
  // Nothing picked: the list of fixtures to add is back (Escape is the field's while one has the focus)
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await page.locator('.bes-add-grid').getByRole('button', { name }).click();
  await page.waitForTimeout(300);
}

/** Drags from one plan point to another (inches); `midway` runs before it's let go */
async function drag(page: Page, from: [number, number], to: [number, number], midway?: () => Promise<void>) {
  const a = await onScreen(page, ...from);
  const b = await onScreen(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 8 });
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await midway?.();
  await page.mouse.up();
  await page.waitForTimeout(300);
}

async function setNum(page: Page, label: string, value: string) {
  const input = panel(page).getByLabel(label, { exact: true });
  await input.fill(value);
  await input.press('Tab');
}

test('a tub goes in a corner and never past a wall: dragged, by its handles, given a size, turned', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1400, height: 1300 });
  await open(page);

  await add(page, /Bathtub/);
  await expect.poll(() => drawn(page)).toEqual([{ left: 0, right: 60, top: 0, bottom: 32, turn: 0 }]);

  // Dragged out past the top right corner: it's in the corner, as it goes and when let go
  const corner = [{ left: 36, right: 96, top: 0, bottom: 32, turn: 0 }];
  await drag(page, [20, 22], [75, 2], async () => {
    expect(await drawn(page)).toEqual(corner);
  });
  expect(await drawn(page)).toEqual(corner);

  // Well off the walls it stays off them; near one, it meets it
  // (off the walls, to the mouse's pixel)
  await drag(page, [50, 22], [32, 60]);
  const [off] = await drawn(page);
  expect(Math.abs(off.left - 18)).toBeLessThan(0.5);
  expect(Math.abs(off.top - 38)).toBeLessThan(0.5);
  await drag(page, [32, 60], [18, 60]);
  const [met] = await drawn(page);
  expect(met).toMatchObject({ left: 0, right: 60 });
  const { top, bottom } = met;

  // Its right side's handle dragged through the wall: it stops there
  await drag(page, [60, 54], [106, 54]);
  expect(await drawn(page)).toEqual([{ left: 0, right: 96, top, bottom, turn: 0 }]);

  // Given a size: no more than the walls leave
  await setNum(page, 'Width, inches', '60');
  expect(await drawn(page)).toEqual([{ left: 0, right: 60, top, bottom, turn: 0 }]);
  await setNum(page, 'Width, inches', '110');
  await expect(page.getByText('The walls leave room for 96" wide here')).toBeVisible();
  expect(await drawn(page)).toEqual([{ left: 0, right: 96, top, bottom, turn: 0 }]);

  // Turned, it's still against the wall, and its tile turns with it
  await setNum(page, 'Width, inches', '60');
  await panel(page).getByRole('button', { name: 'Turn 90 degrees' }).click();
  await page.waitForTimeout(300);
  const [turned] = await drawn(page);
  expect(turned.turn).toBe(90);
  expect(turned.left).toBe(0);
  expect([turned.right - turned.left, turned.bottom - turned.top]).toEqual([32, 60]);
  await page.screenshot({ path: test.info().outputPath('tub.png') });
});

test('doors, windows and mirrors go on a wall and stay on one, turned to it', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1400, height: 1300 });
  await open(page);

  // A door: in the bottom wall, swinging in; its wall turns it
  await add(page, /Door/);
  await expect.poll(() => drawn(page)).toEqual([{ left: 32, right: 64, top: 88, bottom: 120, turn: 0 }]);
  await expect(panel(page).getByLabel('Rotation, degrees')).toHaveCount(0);

  // To the right wall: turned as it's dragged, still there when let go
  const onEast = [{ left: 64, right: 96, top: 44, bottom: 76, turn: 270 }];
  await drag(page, [48, 104], [90, 60], async () => {
    expect((await drawn(page))[0]).toMatchObject({ left: 64, right: 96 });
  });
  expect(await drawn(page)).toEqual(onEast);

  // Flipped, it swings out; again, back in
  const flip = panel(page).getByRole('button', { name: 'Flip to the other side of the wall' });
  await flip.click();
  await expect.poll(() => drawn(page)).toEqual([{ left: 96, right: 128, top: 44, bottom: 76, turn: 90 }]);
  await flip.click();
  await expect.poll(() => drawn(page)).toEqual(onEast);

  // Its handle along the wall: its swing follows its width
  await setNum(page, 'Opening width, inches', '30');
  expect(await drawn(page)).toEqual([{ left: 66, right: 96, top: 45, bottom: 75, turn: 270 }]);

  // A window in the middle of its wall's line, a mirror with its back on one
  await add(page, /Window/);
  expect((await drawn(page))[1]).toMatchObject({ top: -3, bottom: 3 });
  await add(page, /Mirror/);
  const mirror = (await drawn(page))[2];
  expect([mirror.left, mirror.top, 96 - mirror.right, 120 - mirror.bottom]).toContain(0);

  // The mirror dragged out of the room past the left wall: on that wall, inside
  const mid: [number, number] = [(mirror.left + mirror.right) / 2, (mirror.top + mirror.bottom) / 2];
  await drag(page, mid, [-20, 90]);
  const moved = (await drawn(page))[2];
  expect(moved).toMatchObject({ left: 0, right: 4, turn: 270 });
  expect(Math.abs(moved.top - 75)).toBeLessThan(0.5);
  await page.screenshot({ path: test.info().outputPath('hung.png') });
});
