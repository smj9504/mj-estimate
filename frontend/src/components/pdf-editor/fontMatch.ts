/**
 * Which of the editor's fonts looks most like some old lettering.
 *
 * Once the old text has been read (so we know what it says), each font draws
 * that same text and is compared with the old letters, line by line:
 *  - both are scaled to the same height (the same text has the same capitals,
 *    ascenders and descenders, so heights correspond);
 *  - the drawn line is stretched to whatever width lines its letters up best
 *    with the old ones (found from the columns' ink), and its shape is scored
 *    by overlap there, so stray marks beside the old text don't count;
 *  - how much it had to be stretched counts against it: a font whose natural
 *    width is off looks wrong even when its letter shapes are close.
 * The same comparison gives the size each font needs to match the old letters.
 */
import type { EditorFont } from './fonts';

/** Ink coverage 0-1, row by row */
export interface GrayImage {
  data: Float32Array;
  width: number;
  height: number;
}

/** Draw `text` in `font` at `sizePx` and return its ink cropped to the letters (null if nothing drew) */
export type RenderText = (text: string, font: EditorFont, sizePx: number) => GrayImage | null;

export interface FontMatch {
  id: string;
  /** 0-1, higher is closer */
  score: number;
  /** Font size, in the old letters' pixels, that makes this font's letters as tall as the old ones */
  sizePx: number;
}

const NORM_HEIGHT = 40;
const RENDER_PX = 100;
const STRETCHES = Array.from({ length: 19 }, (_, i) => 0.8 + i * 0.025);
/** Score lost per unit of |ln(stretch)| */
const WIDTH_PENALTY = 2.5;

/** Rows holding a line of letters: [first, last] pairs */
export function maskLines(mask: Uint8Array, W: number, H: number): [number, number][] {
  const minPerRow = Math.max(1, W * 0.005);
  const runs: [number, number][] = [];
  let start = -1;
  for (let y = 0; y <= H; y++) {
    let c = 0;
    if (y < H) for (let x = 0; x < W; x++) c += mask[y * W + x];
    if (c > minPerRow) {
      if (start < 0) start = y;
    } else if (start >= 0) {
      runs.push([start, y - 1]);
      start = -1;
    }
  }
  // drop specks; merge a run that's just an i-dot or accent row with the line below it
  const tall = Math.max(...runs.map(([a, b]) => b - a + 1), 0);
  const merged: [number, number][] = [];
  for (const r of runs) {
    const h = r[1] - r[0] + 1;
    const last = merged[merged.length - 1];
    if (h < tall * 0.35) {
      if (last && r[0] - last[1] < tall * 0.25) last[1] = r[1];
      else merged.push([...r] as [number, number]);
      continue;
    }
    if (last && last[1] - last[0] + 1 < tall * 0.35 && r[0] - last[1] < tall * 0.25) last[1] = r[1];
    else merged.push([...r] as [number, number]);
  }
  return merged.filter(([a, b]) => b - a + 1 >= tall * 0.35);
}

function crop(img: GrayImage, threshold = 0.2): GrayImage | null {
  let x0 = img.width;
  let y0 = img.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (img.data[y * img.width + x] > threshold) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const data = new Float32Array(w * h);
  for (let y = 0; y < h; y++) data.set(img.data.subarray((y0 + y) * img.width + x0, (y0 + y) * img.width + x0 + w), y * w);
  return { data, width: w, height: h };
}

/** Area-averaging resample along one axis */
function resample1(src: Float32Array, n: number, count: number, stride: number, step: number, out: number, outStride: number, outStep: number, dst: Float32Array) {
  // src elements: index = line*stride + i*step, i < n; dst: line*outStride + j*outStep, j < out
  const scale = n / out;
  for (let line = 0; line < count; line++) {
    for (let j = 0; j < out; j++) {
      const a = j * scale;
      const b = (j + 1) * scale;
      let sum = 0;
      let i = Math.floor(a);
      while (i < b && i < n) {
        const lo = Math.max(a, i);
        const hi = Math.min(b, i + 1);
        sum += src[line * stride + i * step] * (hi - lo);
        i++;
      }
      dst[line * outStride + j * outStep] = sum / (b - a);
    }
  }
}

export function resample(img: GrayImage, w: number, h: number): GrayImage {
  const tmp = new Float32Array(w * img.height);
  resample1(img.data, img.width, img.height, img.width, 1, w, w, 1, tmp);
  const data = new Float32Array(w * h);
  resample1(tmp, img.height, w, 1, w, h, 1, w, data);
  return { data, width: w, height: h };
}

function soften(img: GrayImage): Float32Array {
  const { data, width: W, height: H } = img;
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          s += data[yy * W + xx];
          n++;
        }
      }
      out[y * W + x] = s / n;
    }
  }
  return out;
}

function columnSums(img: GrayImage): Float32Array {
  const p = new Float32Array(img.width);
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) p[x] += img.data[y * img.width + x];
  return p;
}

function rowProfile(img: GrayImage): Float32Array {
  const p = new Float32Array(img.height);
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) p[y] += img.data[y * img.width + x];
  const max = Math.max(...p, 1e-6);
  for (let y = 0; y < img.height; y++) p[y] /= max;
  return p;
}

function resampleProfile(p: Float32Array, n: number): Float32Array {
  const out = new Float32Array(n);
  resample1(p, p.length, 1, p.length, 1, n, n, 1, out);
  return out;
}

/**
 * The rows of an old line that hold the same letters as a drawn one. The same
 * text has the same pattern of ink down its rows (capitals, x-height,
 * descenders), so the drawn line's pattern is fitted into the old line's rows;
 * a mark sticking out above or below the old letters (a sparkle, a swash) is
 * left outside the fit.
 */
export function fitRows(old: GrayImage, drawn: GrayImage): GrayImage {
  const po = rowProfile(old);
  const pd = rowProfile(drawn);
  const H = old.height;
  let best = { score: -1, y0: 0, h: H };
  for (let h = Math.max(3, Math.round(H * 0.55)); h <= H; h++) {
    const p = resampleProfile(pd, h);
    for (let y0 = 0; y0 + h <= H; y0++) {
      // over all the old rows: old ink left outside the fit counts against it
      let mn = 0;
      let mx = 0;
      for (let y = 0; y < H; y++) {
        const d = y >= y0 && y < y0 + h ? p[y - y0] : 0;
        mn += Math.min(d, po[y]);
        mx += Math.max(d, po[y]);
      }
      const score = mx > 0 ? mn / mx : 0;
      if (score > best.score + 1e-9) best = { score, y0, h };
    }
  }
  if (best.y0 === 0 && best.h === H) return old;
  const c = crop({ data: old.data.slice(best.y0 * old.width, (best.y0 + best.h) * old.width), width: old.width, height: best.h }, 0.5);
  return c ?? old;
}

/**
 * How well a drawn line matches an old one: the best overlap over stretches,
 * less the stretch it took. Both crops are any size; heights are matched here.
 */
export function compareLine(old: GrayImage, drawn: GrayImage): { score: number; stretch: number } {
  const G = NORM_HEIGHT;
  const T = resample(old, Math.max(1, Math.round((old.width * G) / old.height)), G);
  const Ts = soften(T);
  const pT = columnSums(T);
  const naturalW = (drawn.width * G) / drawn.height;
  let best = { score: 0, stretch: 1 };
  for (const s of STRETCHES) {
    const len = Math.max(1, Math.round(naturalW * s));
    const R = resample(drawn, len, G);
    const pR = columnSums(R);
    // line the columns up
    let bestO = 0;
    let bestP = -1;
    const oMin = -Math.round(len * 0.05);
    const oMax = T.width - Math.round(len * 0.95);
    for (let o = oMin; o <= Math.max(oMin, oMax); o++) {
      let mn = 0;
      let mx = 0;
      for (let x = 0; x < len; x++) {
        const t = x + o >= 0 && x + o < T.width ? pT[x + o] : 0;
        mn += Math.min(pR[x], t);
        mx += Math.max(pR[x], t);
      }
      const p = mx > 0 ? mn / mx : 0;
      if (p > bestP) {
        bestP = p;
        bestO = o;
      }
    }
    // overlap of the shapes, over the drawn line's columns only
    const Rs = soften(R);
    let mn = 0;
    let mx = 0;
    for (let y = 0; y < G; y++) {
      for (let x = 0; x < len; x++) {
        const tx = x + bestO;
        const t = tx >= 0 && tx < T.width ? Ts[y * T.width + tx] : 0;
        const r = Rs[y * len + x];
        mn += Math.min(r, t);
        mx += Math.max(r, t);
      }
    }
    const iou = mx > 0 ? mn / mx : 0;
    const score = iou * Math.exp(-WIDTH_PENALTY * Math.abs(Math.log(s)));
    if (score > best.score) best = { score, stretch: s };
  }
  return best;
}

/**
 * Rank `fonts` by how much they look like the old letters in `mask` (W x H, 1 = ink),
 * which say `lines`. Returns [] when the lines can't be paired up with the mask.
 */
export function matchFonts(
  mask: Uint8Array,
  W: number,
  H: number,
  lines: string[],
  fonts: EditorFont[],
  render: RenderText,
): FontMatch[] {
  const text = lines.map((l) => l.trim()).filter(Boolean);
  if (!text.length) return [];
  const rows = maskLines(mask, W, H);
  if (rows.length !== text.length) return [];
  const olds: GrayImage[] = [];
  for (const [y0, y1] of rows) {
    const data = new Float32Array(W * (y1 - y0 + 1));
    for (let i = 0; i < data.length; i++) data[i] = mask[y0 * W + i];
    const c = crop({ data, width: W, height: y1 - y0 + 1 }, 0.5);
    if (!c) return [];
    olds.push(c);
  }
  const results: FontMatch[] = [];
  for (const font of fonts) {
    let score = 0;
    let size = 0;
    let weight = 0;
    let ok = true;
    text.forEach((line, i) => {
      const drawn = render(line, font, RENDER_PX);
      if (!drawn || !ok) {
        ok = false;
        return;
      }
      const old = fitRows(olds[i], drawn);
      const w = olds[i].width;
      score += compareLine(old, drawn).score * w;
      size += ((RENDER_PX * old.height) / drawn.height) * w;
      weight += w;
    });
    if (!ok || !weight) continue;
    results.push({ id: font.id, score: score / weight, sizePx: size / weight });
  }
  return results.sort((a, b) => b.score - a.score);
}

/** Renderer for the browser: canvas text without kerning, as the PDF is written */
export function canvasRenderer(cssFontFor: (font: EditorFont, sizePx: number) => string): RenderText {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return (text, font, sizePx) => {
    if (!ctx) return null;
    ctx.font = cssFontFor(font, sizePx);
    ctx.fontKerning = 'none';
    const w = Math.ceil(ctx.measureText(text).width + sizePx);
    const h = Math.ceil(sizePx * 2);
    canvas.width = Math.max(1, w);
    canvas.height = h;
    ctx.font = cssFontFor(font, sizePx);
    ctx.fontKerning = 'none';
    ctx.fillStyle = '#000';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(text, sizePx / 2, sizePx * 1.4);
    const px = ctx.getImageData(0, 0, canvas.width, h).data;
    const data = new Float32Array(canvas.width * h);
    for (let i = 0; i < data.length; i++) data[i] = px[i * 4 + 3] / 255;
    return crop({ data, width: canvas.width, height: h });
  };
}
