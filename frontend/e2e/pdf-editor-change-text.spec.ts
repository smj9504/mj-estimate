import { test, expect as baseExpect, Page } from '@playwright/test';

// PDF editor, Change Text: a picture with lettering in it (a flyer) opens as a
// one-page PDF; drawing a box around the lettering paints it out (with its
// drop shadow), reads what it said, offers that as the starting text in the
// closest font, and puts new text in its place with a matching shadow, which
// the save request carries to the server.
//
// Runs against the dev server with /api answered here. The flyer is drawn in the
// browser, so no real artwork is needed.

const expect = baseExpect.configure({ timeout: 30_000 });

const IMG_W = 1200;
const IMG_H = 800;
// Where the drawn flyer's headline sits, in image pixels
const HEADLINE = { x0: 100, y0: 300, x1: 1100, y1: 460 };

async function drawFlyer(page: Page): Promise<Buffer> {
  const dataUrl = await page.evaluate(
    ({ w, h }) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#10182D';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#C8141C';
      ctx.fillRect(0, 0, w, 120);
      ctx.fillStyle = '#FDDF01';
      ctx.font = 'bold 130px Arial';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      // a soft drop shadow, down and to the right
      ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
      ctx.shadowOffsetX = 4;
      ctx.shadowOffsetY = 8;
      ctx.shadowBlur = 10;
      ctx.fillText('OLD HEADLINE', w / 2, 430);
      return c.toDataURL('image/png');
    },
    { w: IMG_W, h: IMG_H },
  );
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

test('change lettering that is part of a picture', async ({ page }) => {
  const files = new Map<string, Buffer>();
  let saved: any = null;
  let readRequest: any = null;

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
      const pdf = body.subarray(body.indexOf('%PDF'), body.lastIndexOf('%%EOF') + 5);
      files.set('f1', pdf);
      return json({ data: [{ id: 'f1', original_filename: 'flyer.pdf', content_type: 'application/pdf' }] });
    }
    if (path.startsWith('/api/files/preview/')) {
      return route.fulfill({ status: 200, contentType: 'application/pdf', body: files.get(path.split('/').pop()!)! });
    }
    if (path === '/api/pdf-editor/read-text') {
      readRequest = req.postDataJSON();
      return json({ text: 'OLD HEADLINE', confidence: 95, available: true });
    }
    if (path === '/api/pdf-editor/edit') {
      saved = req.postDataJSON();
      files.set('f2', files.get('f1')!);
      return json({ success: true, file_id: 'f2', file_url: 'stored', message: 'ok' });
    }
    return json([]);
  });

  await page.goto('/pdf-editor', { timeout: 300_000 });
  // The dev-only React Query devtools badge would sit over the drawer's buttons
  await page.addStyleTag({ content: 'button[aria-label="Open Tanstack query devtools"]{display:none!important}' });

  await page.locator('input[type=file]').setInputFiles({ name: 'flyer.png', mimeType: 'image/png', buffer: await drawFlyer(page) });
  const canvas = page.locator('[data-testid="pdf-page"] canvas').first();
  await expect(canvas).toBeVisible();
  // A one-page PDF the shape of the picture, at 150 dpi (1200 x 800 px -> 576 x 384 pt;
  // the 10pt nudge below is measured against that width)
  baseExpect(files.get('f1')!.subarray(0, 5).toString()).toBe('%PDF-');
  const box = (await canvas.boundingBox())!;
  baseExpect(box.width / box.height).toBeCloseTo(IMG_W / IMG_H, 1);

  await page.getByRole('button', { name: /Change Text/ }).click();
  const f = box.width / IMG_W;
  await page.mouse.move(box.x + HEADLINE.x0 * f, box.y + HEADLINE.y0 * f);
  await page.mouse.down();
  await page.mouse.move(box.x + HEADLINE.x1 * f, box.y + HEADLINE.y1 * f, { steps: 8 });
  await page.mouse.up();

  const newText = page.getByRole('textbox', { name: 'New text' });
  await expect(newText).toBeFocused(); // type straight away
  // The old letters are sent to be read, black on white; what they say comes
  // back as the starting text, selected, in the font closest to them
  await expect(newText).toHaveValue('OLD HEADLINE');
  baseExpect(readRequest.image).toMatch(/^data:image\/png;base64,/);
  baseExpect(readRequest.lines).toBe(1);
  await expect(page.getByText('The closest to the old letters.')).toBeVisible();
  // The old shadow was found and is matched
  await expect(page.getByRole('switch', { name: 'Drop shadow' })).toBeChecked();
  await expect(page.getByText('Matched to the old text’s shadow.')).toBeVisible();
  await expect(page.getByTestId('replacement-shadow')).toHaveAttribute('filter', /url\(#pdfe-shadow-0\)/);
  await page.keyboard.type('NEW TEXT'); // replaces the selected starting text
  await expect(page.getByTestId('replacement-text').locator(':scope > text')).toHaveText('NEW TEXT');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(newText).toBeHidden();

  // The old lettering is painted out on screen
  const cover = page.locator('[data-testid="pdf-page"] img');
  await expect(cover).toHaveCount(1);

  // Select the new text again: its panel opens, and Shift+arrow nudges it 10pt
  const handle = page.getByTestId('replacement-handle');
  await handle.click();
  await expect(newText).toHaveValue('NEW TEXT');
  await expect(newText).not.toBeFocused();
  const before = (await handle.boundingBox())!;
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => (await handle.boundingBox())!.x - before.x).toBeCloseTo(10 * (box.width / 576), 0);

  await page.getByRole('button', { name: /Save PDF/ }).click();
  await expect(page.getByText('PDF saved successfully!')).toBeVisible();

  baseExpect(saved.file_id).toBe('f1');
  baseExpect(saved.edits).toHaveLength(1);
  const [edit] = saved.edits;
  baseExpect(edit).toMatchObject({ operation: 'replace', page_number: 1, text: 'NEW TEXT', fill: 'image', align: 'center' });
  baseExpect(edit.fill_image).toMatch(/^data:image\/png;base64,/);
  // Old text was yellow on navy, about 93 px tall at 130px bold Arial: ~45pt capitals
  baseExpect(edit.color).toMatch(/^#F[C-F]D[C-F]0/);
  baseExpect(edit.font_size).toBeGreaterThan(40);
  // with the old text's soft shadow, down and to the right
  baseExpect(edit.shadow).toBe(true);
  baseExpect(edit.shadow_blur).toBeGreaterThan(0.5);
  baseExpect(edit.shadow_dy).toBeGreaterThan(0);
  baseExpect(edit.shadow_opacity).toBeGreaterThan(0.3);
  // The cover takes the whole headline, the drawn box at least
  baseExpect(edit.x).toBeLessThanOrEqual((HEADLINE.x0 * 72) / 150);
  baseExpect(edit.x + edit.width).toBeGreaterThanOrEqual((HEADLINE.x1 * 72) / 150 - 1);
  // Editor-only fields stay in the browser
  for (const key of ['detected_cap_height', 'auto_size', 'uid', 'old_text', 'detected_font_sizes', 'detected_shadow', 'matched_font']) {
    baseExpect(Object.keys(edit)).not.toContain(key);
  }
});
