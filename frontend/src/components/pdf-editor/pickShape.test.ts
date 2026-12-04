import { describe, expect, it } from 'vitest';
import { lineFill, patchFill, pickShape, ShapePick } from './pickShape';
import { RGB, RGBAImage, rng } from './textCover';

const YELLOW: RGB = [252, 219, 2];
const BLACK: RGB = [4, 4, 4];
const WHITE: RGB = [250, 250, 250];

function image(W: number, H: number, color: (x: number, y: number) => RGB): RGBAImage {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const c = color(x, y);
      const o = (y * W + x) * 4;
      data[o] = c[0];
      data[o + 1] = c[1];
      data[o + 2] = c[2];
      data[o + 3] = 255;
    }
  }
  return { data, width: W, height: H };
}

/** Paint where `inside` holds, `share` of `color` over what's there (soft edges from 4x4 supersampling) */
function paint(img: RGBAImage, inside: (x: number, y: number) => boolean, color: RGB, share = 1) {
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      let hits = 0;
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) if (inside(x + (sx + 0.5) / 4, y + (sy + 0.5) / 4)) hits++;
      if (!hits) continue;
      const a = (share * hits) / 16;
      const o = (y * img.width + x) * 4;
      for (let k = 0; k < 3; k++) img.data[o + k] = Math.round(color[k] * a + img.data[o + k] * (1 - a));
    }
  }
}

const box = (x0: number, y0: number, x1: number, y1: number) => (x: number, y: number) =>
  x >= x0 && x < x1 && y >= y0 && y < y1;

function pixel(img: RGBAImage, x: number, y: number): RGB {
  const o = (y * img.width + x) * 4;
  return [img.data[o], img.data[o + 1], img.data[o + 2]];
}

function close(a: RGB, b: RGB, tol = 8) {
  return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
}

/** The page with the shape painted out, and optionally drawn again dx/dy away */
function apply(img: RGBAImage, pick: ShapePick, dx?: number, dy?: number): RGBAImage {
  const out = { ...img, data: img.data.slice() };
  const W = pick.box.x1 - pick.box.x0;
  const H = pick.box.y1 - pick.box.y0;
  const draw = (src: Uint8ClampedArray, ox: number, oy: number) => {
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const p = (y * W + x) * 4;
        const a = src[p + 3] / 255;
        const X = pick.box.x0 + x + ox;
        const Y = pick.box.y0 + y + oy;
        if (!a || X < 0 || Y < 0 || X >= img.width || Y >= img.height) continue;
        const o = (Y * img.width + X) * 4;
        for (let k = 0; k < 3; k++) out.data[o + k] = Math.round(src[p + k] * a + out.data[o + k] * (1 - a));
      }
    }
  };
  draw(pick.patch, 0, 0);
  if (dx !== undefined && dy !== undefined) draw(pick.cutout, dx, dy);
  return out;
}

function inMask(pick: ShapePick, x: number, y: number) {
  const W = pick.box.x1 - pick.box.x0;
  if (x < pick.box.x0 || y < pick.box.y0 || x >= pick.box.x1 || y >= pick.box.y1) return false;
  return !!pick.mask[(y - pick.box.y0) * W + (x - pick.box.x0)];
}

/**
 * A yellow bar over a black one, a half-white sparkle (a diamond) across the
 * edge between them, a black letter above it and a white one below, each
 * touching one of its tips
 */
function sparkleFlyer() {
  const img = image(220, 160, (_x, y) => (y < 80 ? YELLOW : BLACK));
  paint(img, box(92, 12, 112, 51), BLACK); // letter above, touching the top tip
  paint(img, box(96, 109, 106, 150), WHITE); // letter below, touching the bottom tip
  const diamond = (x: number, y: number) => Math.abs(x - 102) / 42 + Math.abs(y - 80) / 30 <= 1;
  paint(img, diamond, [255, 255, 255], 0.5);
  return { img, diamond };
}

describe('pickShape', () => {
  it('takes a see-through shape whole where it crosses onto another background, and nothing it touches', () => {
    const { img, diamond } = sparkleFlyer();
    const pick = pickShape(img, { points: [{ x: 102, y: 68 }], boxes: [] })!;
    expect(pick).not.toBeNull();
    // both halves: over the yellow bar and over the black one
    expect(inMask(pick, 102, 68)).toBe(true);
    expect(inMask(pick, 102, 92)).toBe(true);
    expect(inMask(pick, 70, 80)).toBe(true);
    // not the letters its tips touch
    expect(inMask(pick, 102, 30)).toBe(false);
    expect(inMask(pick, 101, 130)).toBe(false);
    let n = 0;
    for (const v of pick.mask) n += v;
    let area = 0;
    for (let y = 0; y < 160; y++) for (let x = 0; x < 220; x++) if (diamond(x + 0.5, y + 0.5)) area++;
    expect(n).toBeGreaterThan(area * 0.9);
    expect(n).toBeLessThan(area * 1.25);
    expect(pick.opacity).toBeCloseTo(0.5, 1);
  });

  it('lifts a see-through shape off what was behind it, edge and all', () => {
    const { img } = sparkleFlyer();
    const pick = pickShape(img, { points: [{ x: 102, y: 68 }], boxes: [] })!;
    const out = apply(img, pick);
    for (const [x, y] of [
      [102, 66],
      [80, 78],
      [124, 78],
    ]) {
      expect(close(pixel(out, x, y), YELLOW)).toBe(true);
    }
    for (const [x, y] of [
      [102, 95],
      [80, 82],
      [124, 82],
    ]) {
      expect(close(pixel(out, x, y), BLACK)).toBe(true);
    }
    // the letters it touched are untouched
    expect(close(pixel(out, 102, 48), BLACK)).toBe(true);
    expect(close(pixel(out, 101, 112), WHITE)).toBe(true);
  });

  it('moves a see-through shape and it stays see-through over its new background', () => {
    const { img } = sparkleFlyer();
    const pick = pickShape(img, { points: [{ x: 102, y: 68 }], boxes: [] })!;
    // drawn back where it was, the picture is as it started
    const same = apply(img, pick, 0, 0);
    let worst = 0;
    for (let i = 0; i < img.data.length; i += 4) {
      for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(same.data[i + k] - img.data[i + k]));
    }
    expect(worst).toBeLessThanOrEqual(12);
    // moved up and left, clear of the letter, its middle is half white over the yellow bar
    const moved = apply(img, pick, -60, -40);
    const half = YELLOW.map((c) => Math.round(c + (255 - c) * 0.5)) as RGB;
    expect(close(pixel(moved, 42, 40), half, 10)).toBe(true);
    // and where it was is the bars again
    expect(close(pixel(moved, 102, 70), YELLOW)).toBe(true);
    expect(close(pixel(moved, 102, 90), BLACK)).toBe(true);
  });

  it('takes both strokes of a quote sign beside bigger lettering, but never a letter and its twin', () => {
    const img = image(200, 100, () => BLACK);
    for (const x of [20, 45, 70]) paint(img, box(x, 25, x + 20, 75), WHITE); // letters, the first two alike
    paint(img, box(100, 25, 106, 40), YELLOW); // the quote sign's two strokes
    paint(img, box(110, 25, 116, 40), YELLOW);
    const quote = pickShape(img, { points: [{ x: 102, y: 30 }], boxes: [] })!;
    expect(inMask(quote, 102, 30)).toBe(true);
    expect(inMask(quote, 112, 30)).toBe(true);
    expect(inMask(quote, 30, 50)).toBe(false);
    const after = apply(img, quote);
    expect(close(pixel(after, 103, 32), BLACK)).toBe(true);
    expect(close(pixel(after, 113, 32), BLACK)).toBe(true);

    const letter = pickShape(img, { points: [{ x: 30, y: 50 }], boxes: [] })!;
    expect(inMask(letter, 30, 50)).toBe(true);
    expect(inMask(letter, 55, 50)).toBe(false);
  });

  it('picks nothing when the click is on the background', () => {
    const img = image(200, 100, () => BLACK);
    paint(img, box(20, 25, 40, 75), WHITE);
    expect(pickShape(img, { points: [{ x: 150, y: 50 }], boxes: [] })).toBeNull();
  });

  it('a box takes every shape inside it and nothing it cuts through', () => {
    const img = image(200, 100, () => BLACK);
    paint(img, (x, y) => (x - 60) ** 2 + (y - 50) ** 2 <= 36, YELLOW); // two dots inside
    paint(img, (x, y) => (x - 80) ** 2 + (y - 50) ** 2 <= 36, WHITE);
    paint(img, box(95, 20, 140, 80), WHITE); // a block the box cuts through
    const pick = pickShape(img, { points: [], boxes: [{ x0: 45, y0: 30, x1: 110, y1: 70 }] })!;
    expect(inMask(pick, 60, 50)).toBe(true);
    expect(inMask(pick, 80, 50)).toBe(true);
    expect(inMask(pick, 100, 50)).toBe(false);
  });

  it('paints a solid shape out with what was around it, keeping a straight edge behind it straight', () => {
    const img = image(200, 120, (_x, y) => (y < 60 ? YELLOW : BLACK));
    paint(img, (x, y) => (x - 100) ** 2 + (y - 60) ** 2 <= 18 ** 2, WHITE);
    const pick = pickShape(img, { points: [{ x: 100, y: 60 }], boxes: [] })!;
    expect(pick.opacity).toBe(1);
    const out = apply(img, pick);
    for (const x of [86, 100, 114]) {
      expect(close(pixel(out, x, 57), YELLOW, 12)).toBe(true);
      expect(close(pixel(out, x, 62), BLACK, 12)).toBe(true);
    }
    // moved, it's the same white disc
    const moved = apply(img, pick, 60, 0);
    expect(close(pixel(moved, 160, 60), WHITE)).toBe(true);
  });
});

/** Largest channel difference from `clean` inside a rectangle, after the shape is painted out */
function worstLeft(out: RGBAImage, clean: RGBAImage, x0: number, y0: number, x1: number, y1: number) {
  let worst = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const o = (y * out.width + x) * 4;
      for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(out.data[o + k] - clean.data[o + k]));
    }
  }
  return worst;
}

/** A wooden-looking surface: vertical streaks plus fine grain */
function grainy(W: number, H: number) {
  const rand = rng(7);
  const streak = Array.from({ length: W }, () => rand() * 30 - 15);
  return image(W, H, (x) => {
    const n = rand() * 24 - 12 + streak[x];
    return [Math.round(120 + n), Math.round(85 + n * 0.8), Math.round(60 + n * 0.6)];
  });
}

/** Spread of each pixel from the mean of its 3x3: the fine grain of an area */
function grain(img: RGBAImage, x0: number, y0: number, x1: number, y1: number) {
  let sum = 0;
  let n = 0;
  for (let y = y0 + 1; y < y1 - 1; y++) {
    for (let x = x0 + 1; x < x1 - 1; x++) {
      let m = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) m += pixel(img, x + dx, y + dy)[0];
      sum += Math.abs(pixel(img, x, y)[0] - m / 9);
      n++;
    }
  }
  return sum / n;
}

describe('pickShape: soft, thin and small shapes, and photos', () => {
  it('takes a see-through sparkle whose points taper to hairlines, points and all', () => {
    const clean = image(240, 160, (_x, y) => (y < 80 ? YELLOW : BLACK));
    const img = { ...clean, data: clean.data.slice() };
    // an astroid: four points that narrow to nothing
    paint(img, (x, y) => Math.abs((x - 120) / 70) ** (2 / 3) + Math.abs((y - 80) / 50) ** (2 / 3) <= 1, [255, 255, 255], 0.5);
    const pick = pickShape(img, { points: [{ x: 120, y: 70 }], boxes: [] })!;
    const out = apply(img, pick);
    // at most the last pixel of a point lying right on the bar's edge stays, faintly
    let left = 0;
    for (let y = 20; y < 140; y++) {
      for (let x = 40; x < 200; x++) {
        const a = pixel(out, x, y);
        const c = pixel(clean, x, y);
        if (Math.max(...a.map((v, k) => Math.abs(v - c[k]))) > 10) left++;
      }
    }
    expect(left).toBeLessThanOrEqual(2);
    expect(worstLeft(out, clean, 40, 20, 200, 140)).toBeLessThanOrEqual(40);
  });

  it('takes a shape with a soft glow, glow and all', () => {
    const NAVY: RGB = [16, 24, 45];
    const clean = image(200, 160, () => NAVY);
    const img = { ...clean, data: clean.data.slice() };
    for (let y = 0; y < 160; y++) {
      for (let x = 0; x < 200; x++) {
        const d = Math.max(0, Math.hypot(x + 0.5 - 100, y + 0.5 - 80) - 20);
        if (d <= 0) continue;
        const a = 0.85 * Math.exp(-(d * d) / (2 * 7 * 7));
        const o = (y * 200 + x) * 4;
        for (let k = 0; k < 3; k++) img.data[o + k] = Math.round(255 * a + NAVY[k] * (1 - a));
      }
    }
    paint(img, (x, y) => Math.hypot(x - 100, y - 80) <= 20, WHITE);
    const pick = pickShape(img, { points: [{ x: 100, y: 80 }], boxes: [] })!;
    expect(worstLeft(apply(img, pick), clean, 40, 20, 160, 140)).toBeLessThanOrEqual(10);
    // moved, it takes its glow along
    const moved = apply(img, pick, 0, 0);
    expect(worstLeft(moved, img, 40, 20, 160, 140)).toBeLessThanOrEqual(12);
  });

  it('over a photo, carries its grain across instead of smoothing it over', () => {
    const clean = grainy(200, 160);
    const img = { ...clean, data: clean.data.slice() };
    paint(img, (x, y) => Math.hypot(x - 100, y - 80) <= 16, WHITE);
    const pick = pickShape(img, { points: [{ x: 100, y: 80 }], boxes: [] })!;
    // only the disc and its edge, not the grain around it
    expect(pick.box.x1 - pick.box.x0).toBeLessThan(44);
    const out = apply(img, pick);
    const around = grain(clean, 20, 20, 70, 140);
    const filled = grain(out, 90, 70, 110, 90);
    expect(filled).toBeGreaterThan(around * 0.6);
    // and the colour is the surface's, no white left
    expect(pixel(out, 100, 80)[0]).toBeLessThan(170);
  });

  it('a click on a photo, not on a shape, picks nothing', () => {
    const img = grainy(300, 300);
    expect(pickShape(img, { points: [{ x: 150, y: 150 }], boxes: [] })).toBeNull();
  });

  it('takes a tiny shaded mark whole, even clicked a pixel or two off it', () => {
    const clean = grainy(120, 100);
    const img = { ...clean, data: clean.data.slice() };
    // a water drop: grey edge, white middle
    paint(img, (x, y) => Math.hypot(x - 60, y - 50) <= 4, [170, 170, 170]);
    paint(img, (x, y) => Math.hypot(x - 59, y - 49) <= 2, [250, 250, 250]);
    const pick = pickShape(img, { points: [{ x: 62, y: 53 }], boxes: [] })!;
    expect(pick).not.toBeNull();
    const out = apply(img, pick);
    for (const [x, y] of [
      [59, 49],
      [60, 53],
      [63, 50],
    ]) {
      expect(pixel(out, x, y)[0]).toBeLessThan(165);
    }
  });
});

describe('patchFill', () => {
  it('carries stripes across a hole', () => {
    const W = 80;
    const H = 60;
    const rgb = new Float32Array(W * H * 3);
    const hole = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const v = x % 6 < 3 ? 200 : 60;
        rgb.set([v, v, v], i * 3);
        if (Math.abs(x - 40) <= 6 && Math.abs(y - 30) <= 6) hole[i] = 1;
      }
    }
    const out = patchFill(rgb, hole, W, H, 1);
    let right = 0;
    let n = 0;
    for (let y = 26; y <= 34; y++) {
      for (let x = 36; x <= 44; x++) {
        n++;
        if (Math.abs(out[(y * W + x) * 3] - (x % 6 < 3 ? 200 : 60)) < 20) right++;
      }
    }
    expect(right / n).toBeGreaterThan(0.9);
  });
});

describe('lineFill', () => {
  it('carries an edge straight across a hole', () => {
    const W = 60;
    const H = 40;
    const rgb = new Float32Array(W * H * 3);
    const hole = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const c = x < 30 ? YELLOW : BLACK;
        rgb.set(c, i * 3);
        if ((x - 30) ** 2 + (y - 20) ** 2 <= 100) hole[i] = 1;
      }
    }
    const out = lineFill(rgb, hole, W, H, 12);
    for (const y of [12, 20, 28]) {
      expect(out[(y * W + 27) * 3 + 1]).toBeCloseTo(YELLOW[1], -1);
      expect(out[(y * W + 33) * 3 + 1]).toBeCloseTo(BLACK[1], -1);
    }
  });
});
