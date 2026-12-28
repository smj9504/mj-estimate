import { test, expect as baseExpect, Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// A water mitigation document made from a contract template with the client's
// lines signed from their signature on file, and one placed by hand on a
// document that has no lines. Runs against the dev server with /api answered here.

const expect = baseExpect.configure({ timeout: 20_000 });

const JOB_ID = '11111111-1111-1111-1111-111111111111';
const CLIENT_ID = '22222222-2222-2222-2222-222222222222';
const COMPANY_ID = '33333333-3333-3333-3333-333333333333';
const JOB = {
  id: JOB_ID, company_id: COMPANY_ID, property_address: '1 Old Rd, Fairfax, VA 22030', homeowner_name: 'Pat Owner',
  status: 'Lead', active: true, created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z',
};
const LINES = [
  { id: 's', fieldType: 'signature', signerRole: 'homeowner', x: 0.1, y: 0.8, width: 0.3, height: 0.05 },
  { id: 'd', fieldType: 'date_signed', signerRole: 'homeowner', x: 0.1, y: 0.87, width: 0.2, height: 0.03 },
  { id: 'c', fieldType: 'signature', signerRole: 'company_rep', x: 0.55, y: 0.8, width: 0.3, height: 0.05 },
].map(line => ({ ...line, pageIndex: 0, label: line.id }));
const TEMPLATE = {
  id: 't1', name: 'Certificate of Satisfaction', document_type: 'certificate_of_satisfaction', is_active: true,
  file_name: 'cos.pdf', field_mappings: JSON.stringify(LINES.map(l => ({ ...l, fieldKey: `${l.fieldType}.${l.signerRole}` }))),
};

const templatePdf = async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  page.drawText('Certificate of Satisfaction', { x: 72, y: 700, size: 18, font: await doc.embedFont(StandardFonts.Helvetica) });
  return Buffer.from(await doc.save()).toString('base64');
};

/** A drawn-looking signature, 300 x 100 */
const drawSignature = (page: Page) => page.evaluate(() => {
  const canvas = document.createElement('canvas');
  canvas.width = 300;
  canvas.height = 100;
  const context = canvas.getContext('2d')!;
  context.lineWidth = 4;
  context.beginPath();
  context.moveTo(10, 70);
  context.bezierCurveTo(80, -40, 110, 160, 160, 40);
  context.bezierCurveTo(200, 0, 220, 110, 290, 30);
  context.stroke();
  return canvas.toDataURL('image/png');
});

interface Saved { fields: Record<string, string>; pdf: Buffer }

/** A multipart body's text fields, and the PDF in pdf_file */
const readForm = (body: Buffer, contentType: string): Saved => {
  const boundary = `--${contentType.split('boundary=')[1]}`;
  const saved: Saved = { fields: {}, pdf: Buffer.alloc(0) };
  body.toString('latin1').split(boundary).slice(1, -1).forEach(part => {
    const split = part.indexOf('\r\n\r\n');
    const name = /name="([^"]+)"/.exec(part.slice(0, split))?.[1] || '';
    const value = part.slice(split + 4, -2);
    if (name === 'pdf_file') saved.pdf = Buffer.from(value, 'latin1');
    else if (name !== 'source_pdf_file') saved.fields[name] = Buffer.from(value, 'latin1').toString('utf8');
  });
  return saved;
};

async function open(page: Page, { onFile = true } = {}) {
  const user = { id: 'u1', username: 'admin', role: 'admin', is_active: true };
  await page.addInitScript(u => {
    localStorage.setItem('auth_token', 'test-token');
    localStorage.setItem('auth_user', JSON.stringify(u));
  }, user);
  const saves: Saved[] = [];
  const image = await drawSignature(page);
  const pdf = await templatePdf();
  const kept = { kind: 'signature', image, signer_name: 'Pat Owner', source: 'onsite', kept_at: '2026-11-09T15:00:00', saved_by_name: 'Jane Doe' };

  await page.route('https://unpkg.com/pdfjs-dist@**', route => route.fulfill({
    contentType: 'text/javascript', path: path.join(__dirname, '../node_modules/pdfjs-dist/build/pdf.worker.min.js'),
  }));
  await page.route('**/api/**', route => {
    const request = route.request();
    const url = new URL(request.url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

    if (url === '/api/auth/me') return json(user);
    if (url === `/api/water-mitigation/jobs/${JOB_ID}`) return json(JOB);
    if (url === `/api/water-mitigation/jobs/${JOB_ID}/client`) return json({ id: CLIENT_ID, name: 'Pat Owner' });
    if (url === `/api/clients/${CLIENT_ID}/signatures`) return json({ signature: onFile ? kept : null, initial: null });
    if (/contract.*templates/.test(url)) return json({ templates: [TEMPLATE], total: 1 });
    if (url.endsWith('/documents/generate-from-template')) {
      return json({
        pdf_base64: pdf, signature_fields: LINES, template_id: TEMPLATE.id, filename: 'COS.pdf',
        annotations: { pages: {}, originalFilename: 'COS.pdf', version: 1 },
      });
    }
    if (url.endsWith('/documents/upload-annotated-pdf')) {
      saves.push(readForm(request.postDataBuffer()!, request.headers()['content-type']));
      return json({ id: 'doc1', filename: 'COS.pdf' });
    }
    if (url.endsWith('/financial-comparison')) return json({ detail: 'none' }, 404);
    if (url.endsWith('/photos/location-suggestions')) return json({ rooms: [] });
    return json([]);
  });

  await page.goto(`/water-mitigation/${JOB_ID}`);
  await page.getByRole('heading', { name: JOB.property_address }).waitFor({ timeout: 120_000 });
  await page.getByRole('tab', { name: 'Documents' }).click();
  return { saves };
}

const pickTemplate = async (page: Page) => {
  await page.getByRole('button', { name: 'Create', exact: false }).first().click();
  await page.getByRole('button', { name: /Certificate of Satisfaction/ }).click();
};

test("the client's lines are signed from the file, checked in the annotator and saved", async ({ page }) => {
  const { saves } = await open(page);
  await pickTemplate(page);

  const openAnnotator = page.getByRole('button', { name: 'Open in Annotator' });
  await expect(openAnnotator).toBeEnabled();
  await page.getByRole('checkbox', { name: /Sign the client's lines with Pat Owner's signature on file/ }).check();
  await expect(openAnnotator).toBeDisabled();
  await page.getByRole('checkbox', { name: /Pat Owner allowed us/ }).check();
  await page.screenshot({ path: test.info().outputPath('create.png') });
  await openAnnotator.click();

  await expect(page.getByText(/Signed with Pat Owner's signature on file/)).toBeVisible();
  // The client's two lines are filled; the company's is still to sign
  await expect(page.getByTitle('Click to re-sign')).toHaveCount(2);
  await expect(page.getByText('Company Rep')).toBeInViewport();
  await page.screenshot({ path: test.info().outputPath('annotator.png') });

  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => saves.length).toBe(1);
  const { fields, pdf } = saves[0];
  expect(fields).toMatchObject({
    signature_on_file: 'true', authorized: 'true', template_id: 't1', document_type: 'COS',
    authorization_text: 'Pat Owner allowed us to sign this document with their signature on file.',
  });
  const marks = JSON.parse(fields.annotation_data).pages[0];
  expect(marks.signatures).toMatchObject([{ fieldId: 's', onFile: true }]);
  expect(marks.texts).toMatchObject([{ id: 'field_d' }]);
  // The signature is drawn on the saved PDF itself
  const doc = await PDFDocument.load(pdf);
  expect(doc.getPage(0).node.Resources()?.toString()).toContain('/XObject');
  fs.writeFileSync(test.info().outputPath('signed.pdf'), pdf);
});

test('it can be placed by hand once the client is said to have allowed it', async ({ page }) => {
  const { saves } = await open(page);
  await pickTemplate(page);
  await page.getByRole('button', { name: 'Open in Annotator' }).click();
  await expect(page.getByText('Sign Here')).toBeVisible();

  await page.getByRole('button', { name: 'Signature on file' }).click();
  const place = page.getByRole('button', { name: 'Place signature on this page' });
  await expect(place).toBeDisabled();
  await expect(page.getByRole('button', { name: "Fill the client's lines" })).toBeDisabled();
  await page.getByRole('checkbox', { name: /Pat Owner allowed us/ }).check();
  await page.screenshot({ path: test.info().outputPath('popover.png') });
  await place.click();
  await expect(page.getByText(/Signature added/)).toBeVisible();

  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].fields.signature_on_file).toBe('true');
});

test('a document not signed from the file says nothing about it', async ({ page }) => {
  const { saves } = await open(page);
  await pickTemplate(page);
  await page.getByRole('button', { name: 'Open in Annotator' }).click();
  await expect(page.getByText('Sign Here')).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].fields.signature_on_file).toBeUndefined();
});

test('with none on file, one can be added from there', async ({ page }) => {
  await open(page, { onFile: false });
  await pickTemplate(page);
  await expect(page.getByText('Pat Owner has no signature on file.')).toBeVisible();
  await page.getByRole('button', { name: 'Add one' }).click();
  await expect(page.getByRole('dialog', { name: 'Signature on file' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('none.png') });
});

test('on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await pickTemplate(page);
  await page.getByRole('checkbox', { name: /Sign the client's lines/ }).check();
  await page.getByRole('checkbox', { name: /Pat Owner allowed us/ }).check();
  await page.screenshot({ path: test.info().outputPath('create-phone.png') });
  await page.getByRole('button', { name: 'Open in Annotator' }).click();
  await expect(page.getByTitle('Click to re-sign')).toHaveCount(2);
  await page.getByRole('button', { name: 'Signature on file' }).click();
  await expect(page.getByRole('button', { name: 'Place signature on this page' })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath('annotator-phone.png') });
});
