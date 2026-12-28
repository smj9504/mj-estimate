import { test, expect as baseExpect, Locator, Page } from '@playwright/test';

// A picture of a signature uploaded on the client page can have unwanted marks
// (the line it was signed on, a form's edge) erased before it's kept. Runs
// against the dev server with /api answered here.

const expect = baseExpect.configure({ timeout: 20_000 });

const CLIENT_ID = '22222222-2222-2222-2222-222222222222';
const CLIENT = {
  id: CLIENT_ID,
  display_name: 'Jin Park',
  owners: [{ name: 'Jin Park', is_primary: true }],
  address: '12 Elm St',
  is_active: true,
  claims: [],
  claim_count: 0,
  created_at: '2026-10-01T00:00:00Z',
  updated_at: '2026-10-01T00:00:00Z',
};

// The picture: a block of "signature" with a form's edge well above it
const WIDTH = 800;
const HEIGHT = 400;
const EDGE = { x: 100, y: 60, width: 600, height: 6 };
const SIGNATURE = { x: 250, y: 220, width: 300, height: 100 };
// What the reader crops to: both of them, with 4px around
const CROP = { x: 96, y: 56, width: 608, height: 268 };

async function openEraser(page: Page) {
  const kept: { image: string; source: string }[] = [];
  await page.addInitScript(() => {
    localStorage.setItem('auth_token', 'test-token');
    localStorage.setItem('auth_user', JSON.stringify({ id: 'u1', username: 'admin', role: 'admin' }));
  });
  await page.route('**/api/**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === `/api/clients/${CLIENT_ID}/signatures/signature` && request.method() === 'PUT') {
      const body = request.postDataJSON();
      kept.push(body);
      return json({ signature: { kind: 'signature', ...body, kept_at: null, saved_by_name: null, contract_id: null }, initial: null });
    }
    if (path === `/api/clients/${CLIENT_ID}/signatures`) return json({ signature: null, initial: null });
    if (path === '/api/auth/me') return json({ id: 'u1', username: 'admin', role: 'admin', is_active: true });
    if (path === `/api/clients/${CLIENT_ID}`) return json(CLIENT);
    if (path === `/api/clients/${CLIENT_ID}/claims`) return json({ claims: [], total: 0 });
    return json([]);
  });
  await page.goto(`/clients/${CLIENT_ID}`);
  await page.locator('.clr-fact-button').click({ timeout: 60_000 });

  const picture = await page.evaluate(({ width, height, marks }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#f0f0f0';
    context.fillRect(0, 0, width, height);
    context.fillStyle = '#101030';
    marks.forEach(mark => context.fillRect(mark.x, mark.y, mark.width, mark.height));
    return canvas.toDataURL('image/png').split(',')[1];
  }, { width: WIDTH, height: HEIGHT, marks: [EDGE, SIGNATURE] });
  const sheet = page.getByRole('dialog', { name: 'Signature on file' });
  await expect(sheet.getByText('No signature on file')).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await sheet.getByRole('button', { name: 'Upload a picture' }).first().click();
  await (await chooser).setFiles({ name: 'signature.png', mimeType: 'image/png', buffer: Buffer.from(picture, 'base64') });

  await sheet.getByRole('button', { name: 'Erase marks' }).click();
  const eraser = page.getByRole('dialog', { name: 'Erase marks: signature' });
  const ink = eraser.getByRole('img', { name: 'The signature from your picture' });
  await expect(ink).toBeVisible();
  // Until the dialog has stopped moving
  let last = '';
  await expect.poll(async () => {
    const box = JSON.stringify(await ink.boundingBox());
    const still = box === last;
    last = box;
    return still;
  }).toBe(true);
  return { sheet, eraser, ink, kept };
}

/** Drags across the ink, from and to a point in the picture */
async function drag(page: Page, ink: Locator, from: [number, number], to: [number, number]) {
  const box = (await ink.boundingBox())!;
  const at = ([x, y]: [number, number]) => [
    box.x + ((x - CROP.x) / CROP.width) * box.width,
    box.y + ((y - CROP.y) / CROP.height) * box.height,
  ] as const;
  await page.mouse.move(...at(from));
  await page.mouse.down();
  await page.mouse.move(...at(to), { steps: 12 });
  await page.mouse.up();
}

/** How opaque the ink is at a point in the picture, 0 to 255 */
const opacityAt = (ink: Locator, x: number, y: number) => ink.evaluate(
  (canvas, at) => (canvas as HTMLCanvasElement).getContext('2d')!.getImageData(at.x, at.y, 1, 1).data[3],
  { x: x - CROP.x, y: y - CROP.y },
);

const sizeOf = (page: Page, image: string) => page.evaluate(src => new Promise<number[]>(resolve => {
  const img = new Image();
  img.onload = () => resolve([img.naturalWidth, img.naturalHeight]);
  img.src = src;
}), image);

const eraseEdge = (page: Page, ink: Locator) => drag(page, ink, [80, 63], [720, 63]);

test('an erased mark is not in what is kept, and the signature is cropped to again', async ({ page }) => {
  const { sheet, eraser, ink, kept } = await openEraser(page);
  await eraseEdge(page, ink);
  expect(await opacityAt(ink, 400, 63)).toBe(0);
  expect(await opacityAt(ink, 400, 270)).toBe(255);

  await eraser.getByRole('button', { name: 'Done' }).click();
  await expect(eraser).toBeHidden();
  await sheet.getByRole('button', { name: 'Keep on file' }).click();
  await expect.poll(() => kept.length).toBe(1);
  expect(kept[0].source).toBe('uploaded');
  expect(await sizeOf(page, kept[0].image)).toEqual([SIGNATURE.width + 8, SIGNATURE.height + 8]);
});

test('undo, bring back and start over give the ink back as it was', async ({ page }) => {
  const { eraser, ink } = await openEraser(page);
  await eraseEdge(page, ink);
  await page.keyboard.press('Control+z');
  await expect.poll(() => opacityAt(ink, 400, 63)).toBe(255);

  await eraseEdge(page, ink);
  await eraser.getByText('Bring back').click();
  await drag(page, ink, [300, 63], [500, 63]);
  expect(await opacityAt(ink, 400, 63)).toBe(255);
  expect(await opacityAt(ink, 150, 63)).toBe(0);
  // Only ink comes back, not the paper around it
  expect(await opacityAt(ink, 400, 72)).toBe(0);

  await eraser.getByRole('button', { name: 'Start over' }).click();
  await expect.poll(() => opacityAt(ink, 150, 63)).toBe(255);
});

test('zoomed in, it erases under the pointer; cancel drops it, done can be undone later', async ({ page }) => {
  const { sheet, eraser, ink } = await openEraser(page);
  const before = (await ink.boundingBox())!.width;
  await eraser.getByRole('button', { name: 'Zoom in' }).click();
  await eraser.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(async () => (await ink.boundingBox())!.width / before).toBeCloseTo(2.25, 1);
  await drag(page, ink, [400, 190], [400, 240]);
  expect(await opacityAt(ink, 400, 235)).toBe(0);
  expect(await opacityAt(ink, 440, 235)).toBe(255);

  await eraser.getByRole('button', { name: 'Cancel' }).click();
  await sheet.getByRole('button', { name: 'Erase marks' }).click();
  await expect(eraser.getByRole('button', { name: 'Undo' })).toBeDisabled();
  expect(await opacityAt(ink, 400, 235)).toBe(255);

  await page.waitForTimeout(500);
  await eraseEdge(page, ink);
  await eraser.getByRole('button', { name: 'Done' }).click();
  await expect(eraser).toBeHidden();
  await sheet.getByRole('button', { name: 'Erase marks' }).click();
  await expect.poll(() => opacityAt(ink, 400, 63)).toBe(0);
  await eraser.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => opacityAt(ink, 400, 63)).toBe(255);
});

test('zoomed in, Move drags the view and erases nothing', async ({ page }) => {
  const { eraser, ink } = await openEraser(page);
  for (let i = 0; i < 3; i += 1) await eraser.getByRole('button', { name: 'Zoom in' }).click();
  await eraser.getByText('Move', { exact: true }).click();

  const stage = (await eraser.locator('.sige-stage').boundingBox())!;
  const before = (await ink.boundingBox())!;
  const x = stage.x + stage.width / 2;
  const y = stage.y + stage.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 120, y - 40, { steps: 8 });
  await page.mouse.up();
  const after = (await ink.boundingBox())!;
  expect(after.x - before.x).toBeCloseTo(-120, 0);
  expect(after.y - before.y).toBeCloseTo(-40, 0);
  await expect(eraser.getByRole('button', { name: 'Undo' })).toBeDisabled();

  // The eraser works where it was moved to
  await eraser.getByText('Erase', { exact: true }).click();
  await drag(page, ink, [430, 235], [460, 235]);
  expect(await opacityAt(ink, 445, 235)).toBe(0);
});
