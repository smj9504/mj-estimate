import { describe, expect, it } from 'vitest';
import type { EditorFont } from './fonts';
import { GrayImage, maskLines, matchFonts, RenderText } from './fontMatch';

// Stand-in fonts: every letter is an H-shaped block; fonts differ in how wide
// the letters are and how heavy their strokes
const FONTS: (EditorFont & { letterW: number; stroke: number })[] = [
  { id: 'narrow', label: 'Narrow', css: '', cap: 0.7, letterW: 0.38, stroke: 0.1 },
  { id: 'regular', label: 'Regular', css: '', cap: 0.7, letterW: 0.5, stroke: 0.12 },
  { id: 'heavy', label: 'Heavy', css: '', cap: 0.7, letterW: 0.5, stroke: 0.24 },
  { id: 'wide', label: 'Wide', css: '', cap: 0.7, letterW: 0.7, stroke: 0.14 },
];

function drawLine(text: string, font: (typeof FONTS)[number], sizePx: number): GrayImage {
  const cap = Math.round(sizePx * font.cap);
  const lw = Math.round(sizePx * font.letterW);
  const st = Math.max(1, Math.round(sizePx * font.stroke));
  const gap = Math.round(sizePx * 0.08);
  const width = text.length * (lw + gap) + 2;
  const data = new Float32Array(width * cap);
  let x = 0;
  const fill = (x0: number, y0: number, x1: number, y1: number) => {
    for (let y = y0; y < y1; y++) for (let xx = x0; xx < x1; xx++) data[y * width + xx] = 1;
  };
  for (const ch of text) {
    if (ch !== ' ') {
      fill(x, 0, x + st, cap);
      fill(x + lw - st, 0, x + lw, cap);
      fill(x, Math.round(cap / 2 - st / 2), x + lw, Math.round(cap / 2 + st / 2));
    }
    x += lw + gap;
  }
  return { data, width, height: cap };
}

const fakeRender: RenderText = (text, font, sizePx) =>
  drawLine(text, FONTS.find((f) => f.id === font.id)!, sizePx);

/** Lines of `font` at `sizePx` stacked into a binary mask, with an optional stray mark after the first */
function maskOf(lines: string[], font: (typeof FONTS)[number], sizePx: number, stray = false) {
  const drawn = lines.map((l) => drawLine(l, font, sizePx));
  const pitch = Math.round(sizePx * 1.2);
  const W = Math.max(...drawn.map((d) => d.width)) + (stray ? sizePx : 0) + 4;
  const H = pitch * (lines.length - 1) + drawn[0].height + 4;
  const mask = new Uint8Array(W * H);
  drawn.forEach((d, i) => {
    for (let y = 0; y < d.height; y++)
      for (let x = 0; x < d.width; x++) if (d.data[y * d.width + x] > 0.5) mask[(2 + i * pitch + y) * W + 2 + x] = 1;
  });
  if (stray) {
    const x0 = drawn[0].width + Math.round(sizePx * 0.4);
    for (let y = 2; y < 2 + Math.round(sizePx * 0.3); y++) for (let x = x0; x < x0 + Math.round(sizePx * 0.4); x++) mask[y * W + x] = 1;
  }
  return { mask, W, H };
}

describe('matchFonts', () => {
  it('picks the font the old letters were drawn in, and the size that matches them', () => {
    for (const truth of FONTS) {
      const { mask, W, H } = maskOf(['CALL NOW'], truth, 130);
      const ranked = matchFonts(mask, W, H, ['CALL NOW'], FONTS, fakeRender);
      expect(ranked[0].id).toBe(truth.id);
      expect(ranked[0].sizePx).toBeCloseTo(130, -1);
    }
  });

  it('is not thrown by a stray mark beside the old text', () => {
    const truth = FONTS[0];
    const { mask, W, H } = maskOf(['555 0123'], truth, 120, true);
    expect(matchFonts(mask, W, H, ['555 0123'], FONTS, fakeRender)[0].id).toBe('narrow');
  });

  it('is not thrown by a thin mark sticking out above the old line', () => {
    const truth = FONTS[0];
    const { mask, W, H: h } = maskOf(['555 0123'], truth, 120);
    // a sparkle's tail rising 40px above the letters, joined to them
    const H = h + 40;
    const tall = new Uint8Array(W * H);
    tall.set(mask, 40 * W);
    for (let y = 2; y < 44; y++) for (let x = 200; x < 206; x++) tall[y * W + x] = 1;
    const ranked = matchFonts(tall, W, H, ['555 0123'], FONTS, fakeRender);
    expect(ranked[0].id).toBe('narrow');
    expect(ranked[0].sizePx).toBeCloseTo(120, -1);
  });

  it('compares line by line', () => {
    const truth = FONTS[2];
    const { mask, W, H } = maskOf(['NO FIX', 'NO FEE'], truth, 90);
    const ranked = matchFonts(mask, W, H, ['NO FIX', 'NO FEE'], FONTS, fakeRender);
    expect(ranked[0].id).toBe('heavy');
  });

  it('gives up when the reading has a different number of lines than the picture', () => {
    const { mask, W, H } = maskOf(['NO FIX', 'NO FEE'], FONTS[1], 90);
    expect(matchFonts(mask, W, H, ['NO FIX NO FEE'], FONTS, fakeRender)).toEqual([]);
  });
});

describe('maskLines', () => {
  it('finds each line and keeps a row of i-dots with its line', () => {
    const W = 50;
    const H = 100;
    const mask = new Uint8Array(W * H);
    const fill = (y0: number, y1: number, x0 = 0, x1 = W) => {
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) mask[y * W + x] = 1;
    };
    fill(5, 9, 10, 14); // dot
    fill(12, 40);
    fill(60, 90);
    expect(maskLines(mask, W, H)).toEqual([
      [5, 39],
      [60, 89],
    ]);
  });
});
