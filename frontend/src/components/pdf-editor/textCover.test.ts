import { describe, expect, it } from 'vitest';
import { coverText, dilate, pullPush, RGB, RGBAImage, rgbToHex } from './textCover';

const NAVY: RGB = [16, 24, 45];
const YELLOW: RGB = [253, 223, 1];
const WHITE: RGB = [250, 250, 250];

function image(W: number, H: number, bg: (x: number, y: number) => RGB): RGBAImage {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const c = bg(x, y);
      const o = (y * W + x) * 4;
      data[o] = c[0];
      data[o + 1] = c[1];
      data[o + 2] = c[2];
      data[o + 3] = 255;
    }
  }
  return { data, width: W, height: H };
}

function rect(img: RGBAImage, x0: number, y0: number, x1: number, y1: number, c: RGB) {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const o = (y * img.width + x) * 4;
      img.data[o] = c[0];
      img.data[o + 1] = c[1];
      img.data[o + 2] = c[2];
    }
  }
}

/** Heavy block "letters" (an H shape each), with an optional darker drop shadow */
function letters(img: RGBAImage, x: number, top: number, cap: number, count: number, color: RGB, shadow?: RGB) {
  const w = Math.round(cap * 0.6);
  const stroke = Math.round(cap * 0.18);
  const draw = (dx: number, dy: number, c: RGB) => {
    for (let i = 0; i < count; i++) {
      const lx = x + i * (w + stroke) + dx;
      rect(img, lx, top + dy, lx + stroke, top + cap + dy, c);
      rect(img, lx + w - stroke, top + dy, lx + w, top + cap + dy, c);
      rect(img, lx, top + Math.round(cap / 2 - stroke / 2) + dy, lx + w, top + Math.round(cap / 2 + stroke / 2) + dy, c);
    }
  };
  if (shadow) draw(4, 4, shadow);
  draw(0, 0, color);
}

function pixel(img: RGBAImage, x: number, y: number): RGB {
  const o = (y * img.width + x) * 4;
  return [img.data[o], img.data[o + 1], img.data[o + 2]];
}

function applyCover(img: RGBAImage, cover: NonNullable<ReturnType<typeof coverText>>): RGBAImage {
  const out = { ...img, data: img.data.slice() };
  const { box, patch } = cover;
  const W = box.x1 - box.x0;
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      const p = ((y - box.y0) * W + (x - box.x0)) * 4;
      if (!patch[p + 3]) continue;
      const o = (y * img.width + x) * 4;
      out.data[o] = patch[p];
      out.data[o + 1] = patch[p + 1];
      out.data[o + 2] = patch[p + 2];
    }
  }
  return out;
}

const diff = (a: RGB, b: RGB) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

/** Box blur of radius r (applied twice), like the soft edges of a real picture */
function blurImage(img: RGBAImage, r: number): RGBAImage {
  const { width: W, height: H } = img;
  let src = Float32Array.from(img.data);
  for (let pass = 0; pass < 2; pass++) {
    const out = new Float32Array(src.length);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        for (let c = 0; c < 4; c++) {
          let s = 0;
          let n = 0;
          for (let dy = -r; dy <= r; dy++) {
            const yy = Math.min(H - 1, Math.max(0, y + dy));
            for (let dx = -r; dx <= r; dx++) {
              const xx = Math.min(W - 1, Math.max(0, x + dx));
              s += src[(yy * W + xx) * 4 + c];
              n++;
            }
          }
          out[(y * W + x) * 4 + c] = s / n;
        }
      }
    }
    src = out;
  }
  return { width: W, height: H, data: Uint8ClampedArray.from(src) };
}

describe('coverText', () => {
  it('takes whole letters and their shadow even when the box cuts through them', () => {
    const img = image(520, 260, () => NAVY);
    letters(img, 40, 100, 60, 5, YELLOW, [4, 8, 20]);
    // Drawn box clips the letters' tops and bottoms
    const cover = coverText(img, { x0: 40, y0: 115, x1: 440, y1: 150 })!;

    expect(cover.box.y0).toBeLessThanOrEqual(100);
    expect(cover.box.y1).toBeGreaterThanOrEqual(164);
    expect(cover.capHeight).toBeGreaterThanOrEqual(58);
    expect(cover.capHeight).toBeLessThanOrEqual(66);
    expect(cover.lineCount).toBe(1);
    expect(diff(cover.textColors[0], YELLOW)).toBeLessThan(10);
    expect(diff(cover.background, NAVY)).toBeLessThan(3);

    const out = applyCover(img, cover);
    for (let y = 90; y < 175; y++) {
      for (let x = 30; x < 480; x++) {
        expect(diff(pixel(out, x, y), NAVY)).toBeLessThan(8);
      }
    }
  });

  it('leaves the line above alone when the cover reaches into it', () => {
    const img = image(520, 260, () => NAVY);
    letters(img, 40, 40, 52, 5, YELLOW); // ends at y=92
    letters(img, 40, 100, 60, 5, YELLOW);
    const cover = coverText(img, { x0: 30, y0: 96, x1: 460, y1: 170 })!;
    expect(cover.box.y0).toBeLessThan(92); // the cover's margin overlaps the upper line...
    const out = applyCover(img, cover);
    for (let y = 40; y < 92; y++) {
      for (let x = 30; x < 480; x++) {
        expect(pixel(out, x, y)).toEqual(pixel(img, x, y)); // ...but doesn't touch it
      }
    }
    expect(diff(pixel(out, 50, 130), NAVY)).toBeLessThan(8);
  });

  it('follows a gradient background', () => {
    const grad = (_x: number, y: number): RGB => {
      const t = y / 259;
      return [20 + 70 * t, 30 + 30 * t, 60 - 20 * t].map(Math.round) as RGB;
    };
    const img = image(520, 260, grad);
    letters(img, 40, 90, 70, 5, WHITE);
    const cover = coverText(img, { x0: 30, y0: 80, x1: 470, y1: 170 })!;
    const out = applyCover(img, cover);
    for (let y = 85; y < 165; y++) {
      for (let x = 35; x < 460; x++) {
        expect(diff(pixel(out, x, y), grad(x, y))).toBeLessThan(12);
      }
    }
  });

  it('measures two lines', () => {
    const img = image(400, 300, () => [101, 16, 13]);
    letters(img, 30, 60, 50, 4, YELLOW);
    letters(img, 30, 140, 50, 4, YELLOW);
    const cover = coverText(img, { x0: 20, y0: 50, x1: 300, y1: 200 })!;
    expect(cover.lineCount).toBe(2);
    expect(cover.capHeight).toBeGreaterThanOrEqual(48);
    expect(cover.capHeight).toBeLessThanOrEqual(54);
    expect(cover.linePitch).toBeCloseTo(80, -1);
  });

  it('keeps the page outside the letters (transparent patch pixels)', () => {
    const img = image(520, 260, () => NAVY);
    letters(img, 40, 100, 60, 2, YELLOW);
    const cover = coverText(img, { x0: 20, y0: 80, x1: 500, y1: 190 })!;
    const W = cover.box.x1 - cover.box.x0;
    // far right of the drawn box holds no letters
    const p = ((140 - cover.box.y0) * W + (480 - cover.box.x0)) * 4;
    expect(cover.patch[p + 3]).toBe(0);
  });

  it('clears the whole box when nothing in it looks like text', () => {
    const img = image(200, 200, () => NAVY);
    rect(img, 90, 90, 110, 110, [30, 40, 60]); // faint smudge, not text
    const cover = coverText(img, { x0: 60, y0: 60, x1: 140, y1: 140 })!;
    const out = applyCover(img, cover);
    expect(diff(pixel(out, 100, 100), NAVY)).toBeLessThan(4);
  });

  it('takes the dot of a "!" that falls outside the drawn box', () => {
    const img = image(520, 260, () => NAVY);
    letters(img, 40, 100, 60, 4, YELLOW);
    rect(img, 300, 100, 312, 145, YELLOW); // the bar of a "!"
    rect(img, 300, 150, 312, 160, YELLOW); // its dot, below the box drawn
    const cover = coverText(img, { x0: 30, y0: 95, x1: 330, y1: 146 })!;
    const out = applyCover(img, cover);
    expect(diff(pixel(out, 306, 155), NAVY)).toBeLessThan(8);
  });

  it('never repaints with the soft edge of a neighbouring line', () => {
    const img = image(520, 300, () => NAVY);
    letters(img, 40, 40, 60, 5, YELLOW); // line above, ends at y=100
    letters(img, 40, 108, 60, 5, YELLOW);
    const soft = blurImage(img, 2); // anti-aliased edges, as in a real picture
    const cover = coverText(soft, { x0: 30, y0: 112, x1: 470, y1: 160 })!;
    const out = applyCover(soft, cover);
    // the repainted band just under the upper line stays navy, with no yellow glow
    for (let y = 106; y < 175; y++) {
      for (let x = 40; x < 450; x++) {
        if (diff(pixel(out, x, y), pixel(soft, x, y)) === 0) continue; // not repainted
        expect(diff(pixel(out, x, y), NAVY)).toBeLessThan(14);
      }
    }
  });

  it('finds a soft drop shadow and takes it with the letters', () => {
    const BG: RGB = [70, 110, 170];
    const img = image(520, 260, () => BG);
    // letters casting a blurred shadow 6px down and 3px right, 70% dark
    const mask = image(520, 260, () => [0, 0, 0]);
    letters(mask, 43, 106, 60, 5, [255, 255, 255]);
    const shade = blurImage(mask, 3);
    for (let i = 0; i < 520 * 260; i++) {
      const k = 1 - 0.7 * (shade.data[i * 4] / 255);
      for (let c = 0; c < 3; c++) img.data[i * 4 + c] = Math.round(BG[c] * k);
    }
    letters(img, 40, 100, 60, 5, YELLOW);
    const cover = coverText(img, { x0: 30, y0: 90, x1: 470, y1: 170 })!;
    expect(cover.shadow).not.toBeNull();
    expect(cover.shadow!.dy).toBeGreaterThanOrEqual(3);
    expect(cover.shadow!.dy).toBeLessThanOrEqual(9);
    expect(cover.shadow!.opacity).toBeGreaterThan(0.4);
    const out = applyCover(img, cover);
    for (let y = 95; y < 180; y++) {
      for (let x = 35; x < 470; x++) {
        expect(diff(pixel(out, x, y), BG)).toBeLessThan(16);
      }
    }
  });

  it('reports no shadow for letters without one', () => {
    const img = image(520, 260, () => [70, 110, 170]);
    letters(img, 40, 100, 60, 5, YELLOW);
    expect(coverText(img, { x0: 30, y0: 90, x1: 470, y1: 170 })!.shadow).toBeNull();
  });

  it('hands back the letters it took, as a mask over their box', () => {
    const img = image(520, 260, () => NAVY);
    letters(img, 40, 100, 60, 2, YELLOW);
    const cover = coverText(img, { x0: 20, y0: 80, x1: 300, y1: 190 })!;
    const box = cover.inkBox!;
    expect(box).toEqual({ x0: 40, y0: 100, x1: 40 + 36 + 11 + 36, y1: 160 });
    const w = box.x1 - box.x0;
    expect(cover.inkMask![(130 - box.y0) * w + (42 - box.x0)]).toBe(1); // a stem
    expect(cover.inkMask![(110 - box.y0) * w + (60 - box.x0)]).toBe(0); // inside the H
  });

  it('refuses a box too small to hold text', () => {
    const img = image(50, 50, () => NAVY);
    expect(coverText(img, { x0: 10, y0: 10, x1: 12, y1: 30 })).toBeNull();
  });
});

describe('helpers', () => {
  it('dilate grows a pixel into a square', () => {
    const m = new Uint8Array(25);
    m[12] = 1;
    const out = dilate(m, 5, 5, 1);
    expect(Array.from(out)).toEqual([
      0, 0, 0, 0, 0,
      0, 1, 1, 1, 0,
      0, 1, 1, 1, 0,
      0, 1, 1, 1, 0,
      0, 0, 0, 0, 0,
    ]);
  });

  it('pullPush keeps known pixels and fills the rest from them', () => {
    const W = 8;
    const H = 4;
    const rgb = new Float32Array(W * H * 3);
    const w = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      rgb.set([10, 20, 30], (y * W) * 3);
      w[y * W] = 1;
      rgb.set([10, 20, 30], (y * W + W - 1) * 3);
      w[y * W + W - 1] = 1;
    }
    const out = pullPush(rgb, w, W, H);
    for (let i = 0; i < W * H; i++) {
      expect(out[i * 3]).toBeCloseTo(10, 3);
      expect(out[i * 3 + 2]).toBeCloseTo(30, 3);
    }
  });

  it('rgbToHex', () => {
    expect(rgbToHex([253, 223, 1])).toBe('#FDDF01');
  });
});
