import { test, expect as baseExpect, Page } from '@playwright/test';

// PDF editor, Select Shape: in a picture opened as a one-page PDF, a click picks
// a shape that's part of it (a see-through sparkle across a bar's edge, the two
// strokes of a quote sign); dragging it moves it, Delete takes it away, and the
// save request carries both changes to the server.
//
// Runs against the dev server with /api answered here. The flyer is drawn in the
// browser, so no real artwork is needed.

const expect = baseExpect.configure({ timeout: 30_000 });

const IMG_W = 1200;
const IMG_H = 800;
const PT = 72 / 150; // the picture opens at 150 dpi
// A half-white four-point sparkle across the edge of the yellow bar
const SPARKLE = { x: 900, y: 400, r: 60 };

async function drawFlyer(page: Page): Promise<{ png: Buffer; quote: { x: number; y: number } }> {
  const out = await page.evaluate(
    ({ w, h, s }) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#FDDB02';
      ctx.fillRect(0, 0, w, h / 2);
      ctx.fillStyle = '#050505';
      ctx.fillRect(0, h / 2, w, h / 2);
      // the sparkle: four points with curved sides, half see-through
      ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.beginPath();
      ctx.moveTo(s.x, s.y - s.r);
      ctx.quadraticCurveTo(s.x, s.y, s.x + s.r * 1.5, s.y);
      ctx.quadraticCurveTo(s.x, s.y, s.x, s.y + s.r);
      ctx.quadraticCurveTo(s.x, s.y, s.x - s.r * 1.5, s.y);
      ctx.quadraticCurveTo(s.x, s.y, s.x, s.y - s.r);
      ctx.fill();
      // white lettering with a yellow closing quote after it
      ctx.font = 'bold 80px Arial';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#FAFAFA';
      const word = 'GUARANTEED';
      ctx.fillText(word, 80, 640);
      const end = 80 + ctx.measureText(word).width;
      ctx.fillStyle = '#FDDB02';
      ctx.fillText('”', end + 8, 640);
      // where the quote's first stroke is: the first yellow pixel row's middle
      const quoteW = ctx.measureText('”').width;
      const data = ctx.getImageData(Math.round(end + 8), 560, Math.ceil(quoteW), 80).data;
      for (let y = 0; y < 80; y++) {
        for (let x = 0; x < Math.ceil(quoteW); x++) {
          const o = (y * Math.ceil(quoteW) + x) * 4;
          if (data[o] > 200 && data[o + 2] < 80) {
            return { url: c.toDataURL('image/png'), quote: { x: Math.round(end + 8) + x + 2, y: 560 + y + 4 } };
          }
        }
      }
      return { url: c.toDataURL('image/png'), quote: { x: 0, y: 0 } };
    },
    { w: IMG_W, h: IMG_H, s: SPARKLE },
  );
  return { png: Buffer.from(out.url.split(',')[1], 'base64'), quote: out.quote };
}

test('move and take away shapes that are part of a picture', async ({ page }) => {
  const files = new Map<string, Buffer>();
  let saved: any = null;

  await page.addInitScript(() => {
    localStorage.setItem('auth_token', 'test-token');
    localStorage.setItem('auth_user', JSON.stringify({ id: 'u1', username: 'admin', role: 'admin' }));
  });
  await page.route('**/api/**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') return json({ id: 'u1', username: 'admin', role: 'admin', is_active: true });
    if (path === '/api/files/upload') {
      const body = req.postDataBuffer()!;
      files.set('f1', body.subarray(body.indexOf('%PDF'), body.lastIndexOf('%%EOF') + 5));
      return json({ data: [{ id: 'f1', original_filename: 'flyer.pdf', content_type: 'application/pdf' }] });
    }
    if (path.startsWith('/api/files/preview/')) {
      return route.fulfill({ status: 200, contentType: 'application/pdf', body: files.get(path.split('/').pop()!)! });
    }
    if (path === '/api/pdf-editor/edit') {
      saved = req.postDataJSON();
      files.set('f2', files.get('f1')!);
      return json({ success: true, file_id: 'f2', file_url: 'stored', message: 'ok' });
    }
    return json([]);
  });

  await page.goto('/pdf-editor', { timeout: 300_000 });
  await page.addStyleTag({ content: 'button[aria-label="Open Tanstack query devtools"]{display:none!important}' });

  const flyer = await drawFlyer(page);
  baseExpect(flyer.quote.x).toBeGreaterThan(0);
  await page.locator('input[type=file]').setInputFiles({ name: 'flyer.png', mimeType: 'image/png', buffer: flyer.png });
  const canvas = page.locator('[data-testid="pdf-page"] canvas').first();
  await expect(canvas).toBeVisible();

  await page.getByRole('button', { name: /Select Shape/ }).click();
  // (measured after the mode's help line appears above the page)
  await expect(page.getByText(/Click a shape that's part of the picture/)).toBeVisible();
  let box = (await canvas.boundingBox())!;
  const f = box.width / IMG_W;
  const at = (x: number, y: number) => ({ x: box.x + x * f, y: box.y + y * f });

  // A click on the sparkle's half over the yellow bar picks all of it
  const click1 = at(SPARKLE.x, SPARKLE.y - 15);
  await page.mouse.click(click1.x, click1.y);
  const outline = page.getByTestId('shape-outline');
  await expect(outline).toBeVisible();
  await expect(page.getByTestId('shape-actions')).toContainText('Selected');
  // nothing above the page moves while a shape is only picked
  await expect(page.getByText(/Pending Edits/)).toHaveCount(0);
  const picked = (await outline.boundingBox())!;
  // both halves: it spans the sparkle's height, above and below the bar's edge
  baseExpect(picked.height).toBeGreaterThan(2 * SPARKLE.r * f * 0.85);
  baseExpect(picked.height).toBeLessThan(2 * SPARKLE.r * f * 1.3);

  // Dragged 300 px left and 100 up
  const handle = page.getByTestId('shape-handle');
  const start = at(SPARKLE.x, SPARKLE.y - 15);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x - 150 * f, start.y - 50 * f, { steps: 5 });
  await page.mouse.move(start.x - 300 * f, start.y - 100 * f, { steps: 5 });
  await page.mouse.up();
  await expect(page.getByTestId('shape-image')).toBeVisible();
  await expect(page.getByTestId('shape-cover')).toHaveCount(1);
  await expect(page.getByTestId('shape-actions')).toContainText('Moved');
  const moved = (await handle.boundingBox())!;
  baseExpect(moved.x - picked.x).toBeCloseTo(-300 * f, -1);
  await expect(page.getByText('shape moved')).toBeVisible();

  // A click on one stroke of the quote picks both; Delete takes it away
  // (the quote is further down the page)
  await page.evaluate(() => window.scrollBy(0, 400));
  box = (await canvas.boundingBox())!;
  const click2 = at(flyer.quote.x, flyer.quote.y);
  await page.mouse.click(click2.x, click2.y);
  await expect(page.getByTestId('shape-actions')).toContainText('Selected');
  await page.keyboard.press('Delete');
  await expect(page.getByTestId('shape-actions')).toContainText('Taken away');
  await expect(page.getByText('shape taken away')).toBeVisible();
  await expect(page.getByTestId('shape-cover')).toHaveCount(2);
  // Esc leaves Select Shape
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /Select Shape/ })).not.toHaveClass(/ant-btn-primary/);

  await page.getByRole('button', { name: /Save PDF/ }).click();
  await expect(page.getByText('PDF saved successfully!')).toBeVisible();

  baseExpect(saved.edits).toHaveLength(2);
  const [sparkle, quote] = saved.edits;
  baseExpect(sparkle).toMatchObject({ operation: 'shape', page_number: 1, fill: 'image' });
  baseExpect(sparkle.fill_image).toMatch(/^data:image\/png;base64,/);
  baseExpect(sparkle.element_image).toMatch(/^data:image\/png;base64,/);
  baseExpect(sparkle.element_dx).toBeCloseTo(-300 * PT, -1);
  baseExpect(sparkle.element_dy).toBeCloseTo(-100 * PT, -1);
  // the area painted out is the sparkle's, both halves
  baseExpect(sparkle.x).toBeLessThan((SPARKLE.x - SPARKLE.r) * PT);
  baseExpect(sparkle.y).toBeLessThan((SPARKLE.y - SPARKLE.r * 0.85) * PT);
  baseExpect(sparkle.y + sparkle.height).toBeGreaterThan((SPARKLE.y + SPARKLE.r * 0.85) * PT);
  baseExpect(sparkle.height).toBeLessThan(2 * SPARKLE.r * PT * 1.3);
  // the quote is only painted out, and both its strokes are: wider than one stroke
  baseExpect(quote).toMatchObject({ operation: 'shape', fill: 'image' });
  baseExpect(quote.element_image).toBeUndefined();
  baseExpect(quote.width).toBeGreaterThan(9);
  baseExpect(quote.width).toBeLessThan(30);
  // Editor-only fields stay in the browser
  for (const edit of saved.edits) {
    for (const key of ['uid', 'element_removed', 'pick_points', 'pick_boxes', 'outline_image']) {
      baseExpect(Object.keys(edit)).not.toContain(key);
    }
  }
});
