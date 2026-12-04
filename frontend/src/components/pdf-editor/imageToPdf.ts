import { PDFDocument, PDFImage } from 'pdf-lib';

/** Images become a one-page PDF at this resolution (so 1 inch of page = 150 image pixels) */
export const IMAGE_DPI = 150;

export const EDITABLE_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

// Uploads are capped at 20MB; leave room
const MAX_PDF_BYTES = 18 * 1024 * 1024;

function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, '') || 'image';
}

async function reencode(file: Blob, type: 'image/png' | 'image/jpeg', quality?: number): Promise<Uint8Array> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d')!;
  if (type === 'image/jpeg') {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not convert the image'))), type, quality),
  );
  return new Uint8Array(await blob.arrayBuffer());
}

async function build(embed: (pdf: PDFDocument) => Promise<PDFImage>): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const image = await embed(pdf);
  const width = (image.width * 72) / IMAGE_DPI;
  const height = (image.height * 72) / IMAGE_DPI;
  const page = pdf.addPage([width, height]);
  page.drawImage(image, { x: 0, y: 0, width, height });
  return pdf.save();
}

/**
 * Put a picture (a flyer, a screenshot) on a PDF page of its own so the PDF
 * editor can work on it. PNG and JPEG go in as they are; other formats, or a
 * PNG too big for the upload limit, are converted.
 */
export async function imageFileToPdf(file: File): Promise<File> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let out: Uint8Array;
  if (file.type === 'image/jpeg') {
    out = await build((pdf) => pdf.embedJpg(bytes));
  } else {
    let png = file.type === 'image/png' ? bytes : await reencode(file, 'image/png');
    try {
      out = await build((pdf) => pdf.embedPng(png));
    } catch {
      // Unusual PNG flavours: let the browser decode it and write a plain one
      png = await reencode(file, 'image/png');
      out = await build((pdf) => pdf.embedPng(png));
    }
  }
  if (out.length > MAX_PDF_BYTES) {
    const jpg = await reencode(file, 'image/jpeg', 0.92);
    out = await build((pdf) => pdf.embedJpg(jpg));
  }
  return new File([out], `${baseName(file.name)}.pdf`, { type: 'application/pdf' });
}
