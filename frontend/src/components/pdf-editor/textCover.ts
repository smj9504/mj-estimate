/**
 * Paint lettering out of a picture so new text can go in its place.
 *
 * Given the page as pixels and the box a person drew around some text, this
 * finds the letters (and their drop shadow) and repaints just those pixels from
 * the background around them. The result is a patch with transparent pixels
 * everywhere it didn't change, so the page stays sharp outside the letters.
 *
 * How it decides what is text:
 *  - Background: the colour along the box's sides (just outside them), taking
 *    the side colour most sides agree on, so a side that cuts through letters is
 *    outvoted.
 *  - Text colours: the main colours inside the box that are clearly not the
 *    background.
 *  - The box grows past any side that still crosses letters, so a box drawn a
 *    little too tight still takes whole letters; only letter shapes that touch
 *    the drawn box are removed, so the line above or below is left alone.
 *  - Shadow: pixels next to the letters that are the background, only darker
 *    (or that differ from the background estimate more than the picture's own
 *    grain), are repainted too.
 *  - Repainting uses pull-push interpolation from the untouched pixels, which
 *    follows gradients and photos; background-coloured pixels count far more
 *    than other things nearby, so neighbouring text doesn't bleed in.
 */

export interface RGBAImage {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

/** Pixel rectangle; x1/y1 exclusive */
export interface PxRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export type RGB = [number, number, number];

/** A drop shadow under the old letters, in pixels of the analysed image */
export interface ShadowFit {
  /** Offset of the shadow from the letters */
  dx: number;
  dy: number;
  /** Gaussian blur (standard deviation) */
  blur: number;
  /** How dark it is at full strength, 0-1 */
  opacity: number;
}

export interface CoverResult {
  /** Area the patch spans (the drawn box, grown to take whole letters and their shadow) */
  box: PxRect;
  /** RGBA pixels for `box`; alpha 0 where the page is kept */
  patch: Uint8ClampedArray;
  background: RGB;
  /** Text colours, most used first */
  textColors: RGB[];
  /** The old letters, or null when none were found */
  inkBox: PxRect | null;
  /** The old letters as a mask over `inkBox` (1 = letter), for reading them and matching fonts */
  inkMask: Uint8Array | null;
  /** Height of one line of the old capitals */
  capHeight: number;
  lineCount: number;
  /** Distance between the tops of consecutive lines, when there are 2+ */
  linePitch: number | null;
  /** The old letters' drop shadow, when they had one */
  shadow: ShadowFit | null;
}

const NEAR_TEXT = 60; // a pixel this close to a text colour counts as text...
const FAR_FROM_BG = 60; // ...as long as it's this far from the background
const TEXT_VS_BG = 90; // a text colour must differ from the background at least this much
const SAME_SIDE = 40; // side pixels this close to a colour "agree" with it

function dist(r: number, g: number, b: number, c: RGB): number {
  const dr = r - c[0];
  const dg = g - c[1];
  const db = b - c[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function medianRGB(img: RGBAImage, offsets: Int32Array): RGB {
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  for (let i = 0; i < offsets.length; i++) {
    const o = offsets[i];
    hist[0][img.data[o]]++;
    hist[1][img.data[o + 1]]++;
    hist[2][img.data[o + 2]]++;
  }
  const half = offsets.length / 2;
  return hist.map((h) => {
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += h[v];
      if (acc >= half) return v;
    }
    return 255;
  }) as RGB;
}

/** Pixel offsets of the four lines `d` pixels outside the box (those inside the image) */
function sideLines(img: RGBAImage, b: PxRect, d: number): Int32Array[] {
  const W = img.width;
  const H = img.height;
  const X0 = Math.max(0, b.x0 - d);
  const X1 = Math.min(W, b.x1 + d);
  const Y0 = Math.max(0, b.y0 - d);
  const Y1 = Math.min(H, b.y1 + d);
  const row = (y: number) => {
    const a = new Int32Array(X1 - X0);
    for (let x = X0; x < X1; x++) a[x - X0] = (y * W + x) * 4;
    return a;
  };
  const col = (x: number) => {
    const a = new Int32Array(Y1 - Y0);
    for (let y = Y0; y < Y1; y++) a[y - Y0] = (y * W + x) * 4;
    return a;
  };
  const out: Int32Array[] = [];
  if (b.y0 - d >= 0) out.push(row(b.y0 - d));
  if (b.y1 - 1 + d < H) out.push(row(b.y1 - 1 + d));
  if (b.x0 - d >= 0) out.push(col(b.x0 - d));
  if (b.x1 - 1 + d < W) out.push(col(b.x1 - 1 + d));
  return out.filter((l) => l.length > 0);
}

/** Up to `k` colour clusters with at least 8% of the samples, most common first */
function kmeans(samples: number[], k = 3, iterations = 8): { color: RGB; share: number }[] {
  let n = samples.length / 3;
  let px = samples;
  if (n > 4000) {
    const step = n / 4000;
    px = [];
    for (let i = 0; i < 4000; i++) {
      const j = Math.floor(i * step) * 3;
      px.push(samples[j], samples[j + 1], samples[j + 2]);
    }
    n = 4000;
  }
  // Farthest-point start: each new centre is the sample farthest from the
  // centres so far, so two text colours (white and yellow) never start merged
  const centers: RGB[] = [[px[0], px[1], px[2]]];
  const nearest = new Float32Array(n).fill(Infinity);
  while (centers.length < k) {
    const last = centers[centers.length - 1];
    let far = 0;
    for (let i = 0; i < n; i++) {
      nearest[i] = Math.min(nearest[i], dist(px[i * 3], px[i * 3 + 1], px[i * 3 + 2], last));
      if (nearest[i] > nearest[far]) far = i;
    }
    if (nearest[far] === 0) break;
    centers.push([px[far * 3], px[far * 3 + 1], px[far * 3 + 2]]);
  }
  k = centers.length;
  const label = new Int32Array(n);
  for (let it = 0; it < iterations; it++) {
    const sums = centers.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) {
      let best = 0;
      let bestD = Infinity;
      for (let j = 0; j < k; j++) {
        const d = dist(px[i * 3], px[i * 3 + 1], px[i * 3 + 2], centers[j]);
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      }
      label[i] = best;
      const s = sums[best];
      s[0] += px[i * 3];
      s[1] += px[i * 3 + 1];
      s[2] += px[i * 3 + 2];
      s[3]++;
    }
    sums.forEach((s, j) => {
      if (s[3]) centers[j] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]];
    });
  }
  const counts = new Array(k).fill(0);
  for (let i = 0; i < n; i++) counts[label[i]]++;
  return centers
    .map((color, j) => ({ color, share: counts[j] / n }))
    .filter((c) => c.share >= 0.08)
    .sort((a, b) => b.share - a.share);
}

function findColors(img: RGBAImage, box: PxRect): { bg: RGB; tcs: RGB[] } {
  const H = box.y1 - box.y0;
  let lines = sideLines(img, box, Math.max(3, Math.floor(H * 0.06)));
  if (!lines.length) lines = sideLines(img, box, 0);
  const d = img.data;
  const support = (c: RGB) =>
    lines.reduce((sum, line) => {
      let near = 0;
      for (let i = 0; i < line.length; i++) {
        const o = line[i];
        if (dist(d[o], d[o + 1], d[o + 2], c) < SAME_SIDE) near++;
      }
      return sum + near / line.length;
    }, 0);
  const medians = lines.map((l) => medianRGB(img, l));
  let bg: RGB = medians[0] ?? [255, 255, 255];
  let best = -1;
  medians.forEach((m) => {
    const s = support(m);
    if (s > best) {
      best = s;
      bg = m;
    }
  });

  const far: number[] = [];
  for (let y = box.y0; y < box.y1; y++) {
    for (let x = box.x0; x < box.x1; x++) {
      const o = (y * img.width + x) * 4;
      if (dist(d[o], d[o + 1], d[o + 2], bg) > FAR_FROM_BG) far.push(d[o], d[o + 1], d[o + 2]);
    }
  }
  if (far.length / 3 < 20) return { bg, tcs: [] };
  const clusters = kmeans(far);
  let tcs = clusters.filter((c) => dist(...c.color, bg) > TEXT_VS_BG).map((c) => c.color);
  if (!tcs.length && clusters.length) {
    const farthest = clusters.reduce((a, b) => (dist(...b.color, bg) > dist(...a.color, bg) ? b : a));
    tcs = [farthest.color];
  }
  return { bg, tcs };
}

/** A darker copy of the background: the colour a shadow on it has */
function isShadowOf(c: RGB, bg: RGB): boolean {
  const bgDot = bg[0] * bg[0] + bg[1] * bg[1] + bg[2] * bg[2];
  if (bgDot < 900) return false; // nearly black: nothing shows a shadow
  const k = (c[0] * bg[0] + c[1] * bg[1] + c[2] * bg[2]) / bgDot;
  return k > 0.05 && k < 0.85 && dist(...c, [k * bg[0], k * bg[1], k * bg[2]]) < 30;
}

/**
 * On a light enough background a dark shadow is far enough from it to look like
 * a second text colour. Drop such a colour when it's a darker copy of the
 * background and nearly all of it hugs the real letters; a word of its own in
 * that colour stays text.
 */
function dropShadowColors(img: RGBAImage, box: PxRect, bg: RGB, tcs: RGB[]): RGB[] {
  const main = tcs.filter((c) => !isShadowOf(c, bg));
  const shades = tcs.filter((c) => isShadowOf(c, bg));
  if (!main.length || !shades.length) return tcs;
  const W = box.x1 - box.x0;
  const H = box.y1 - box.y0;
  const letters = new Uint8Array(W * H);
  const shade = new Uint8Array(W * H);
  const d = img.data;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const o = ((box.y0 + y) * img.width + box.x0 + x) * 4;
      if (dist(d[o], d[o + 1], d[o + 2], bg) <= FAR_FROM_BG) continue;
      if (main.some((c) => dist(d[o], d[o + 1], d[o + 2], c) < NEAR_TEXT)) letters[y * W + x] = 1;
      else if (shades.some((c) => dist(d[o], d[o + 1], d[o + 2], c) < NEAR_TEXT)) shade[y * W + x] = 1;
    }
  }
  const near = dilate(letters, W, H, Math.max(3, Math.round(H * 0.12)));
  let all = 0;
  let hugging = 0;
  for (let i = 0; i < W * H; i++) {
    if (!shade[i]) continue;
    all++;
    if (near[i]) hugging++;
  }
  return all && hugging / all > 0.85 ? main : tcs;
}

function makeTextish(bg: RGB, tcs: RGB[]) {
  return (r: number, g: number, b: number): boolean => {
    if (dist(r, g, b, bg) <= FAR_FROM_BG) return false;
    for (const c of tcs) if (dist(r, g, b, c) < NEAR_TEXT) return true;
    return false;
  };
}

/** Grow each side of the box until it no longer crosses text (within limits) */
function growPastText(
  img: RGBAImage,
  box: PxRect,
  textish: (r: number, g: number, b: number) => boolean,
): PxRect {
  const { width: IW, height: IH, data: d } = img;
  const H = box.y1 - box.y0;
  const W = box.x1 - box.x0;
  const out = { ...box };
  (['top', 'bottom', 'left', 'right'] as const).forEach((side) => {
    const vert = side === 'top' || side === 'bottom';
    const lim = Math.max(8, Math.floor(H * (vert ? 0.6 : 1.0)));
    const n = vert ? W : H;
    const tol = Math.max(2, Math.floor(n * 0.002));
    const hist: number[] = [];
    let pick = 0;
    let settled = false;
    for (let k = 0; k <= lim; k++) {
      const pos =
        side === 'top' ? box.y0 - k : side === 'bottom' ? box.y1 - 1 + k : side === 'left' ? box.x0 - k : box.x1 - 1 + k;
      if (pos < 0 || pos >= (vert ? IH : IW)) {
        settled = true; // text runs to the edge of the page
        break;
      }
      let count = 0;
      if (vert) {
        for (let x = box.x0; x < box.x1; x++) {
          const o = (pos * IW + x) * 4;
          if (textish(d[o], d[o + 1], d[o + 2])) count++;
        }
      } else {
        for (let y = box.y0; y < box.y1; y++) {
          const o = (y * IW + pos) * 4;
          if (textish(d[o], d[o + 1], d[o + 2])) count++;
        }
      }
      hist.push(count);
      pick = k;
      if (count <= tol) {
        settled = true;
        break;
      }
    }
    if (!settled) pick = hist.indexOf(Math.min(...hist)); // never cleared: take the cleanest line
    if (side === 'top') out.y0 = box.y0 - pick;
    else if (side === 'bottom') out.y1 = box.y1 + pick;
    else if (side === 'left') out.x0 = box.x0 - pick;
    else out.x1 = box.x1 + pick;
  });
  return out;
}

/** Runs of rows holding text: [first row, last row] pairs */
function textRows(mask: Uint8Array, W: number, H: number): [number, number][] {
  const minPerRow = Math.max(2, W * 0.01);
  const gap = Math.max(2, Math.floor(H * 0.03));
  const runs: [number, number][] = [];
  let start = -1;
  let last = -10;
  for (let y = 0; y < H; y++) {
    let c = 0;
    for (let x = 0; x < W; x++) c += mask[y * W + x];
    if (c > minPerRow) {
      if (start < 0) start = y;
      last = y;
    } else if (start >= 0 && y - last > gap) {
      runs.push([start, last]);
      start = -1;
    }
  }
  if (start >= 0) runs.push([start, last]);
  return runs.filter(([a, b]) => b - a >= Math.max(3, H * 0.05));
}

/** Square dilation by radius r */
export function dilate(m: Uint8Array, W: number, H: number, r: number): Uint8Array {
  if (r <= 0) return m.slice();
  const tmp = new Uint8Array(W * H);
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let cnt = 0;
    for (let x = 0; x <= Math.min(r, W - 1); x++) cnt += m[row + x];
    for (let x = 0; x < W; x++) {
      tmp[row + x] = cnt > 0 ? 1 : 0;
      if (x + r + 1 < W) cnt += m[row + x + r + 1];
      if (x - r >= 0) cnt -= m[row + x - r];
    }
  }
  for (let x = 0; x < W; x++) {
    let cnt = 0;
    for (let y = 0; y <= Math.min(r, H - 1); y++) cnt += tmp[y * W + x];
    for (let y = 0; y < H; y++) {
      out[y * W + x] = cnt > 0 ? 1 : 0;
      if (y + r + 1 < H) cnt += tmp[(y + r + 1) * W + x];
      if (y - r >= 0) cnt -= tmp[(y - r) * W + x];
    }
  }
  return out;
}

/**
 * Fill every pixel from the weighted pixels around it (pull-push): known
 * pixels (weight 1) stay as they are, unknown ones (weight 0) get a smooth
 * blend of what surrounds them.
 */
export function pullPush(rgb: Float32Array, weight: Float32Array, W: number, H: number): Float32Array {
  const levels: { c: Float32Array; w: Float32Array; W: number; H: number }[] = [];
  let c = new Float32Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    c[i * 3] = rgb[i * 3] * weight[i];
    c[i * 3 + 1] = rgb[i * 3 + 1] * weight[i];
    c[i * 3 + 2] = rgb[i * 3 + 2] * weight[i];
  }
  let w = weight.slice();
  let cw = W;
  let ch = H;
  levels.push({ c, w, W: cw, H: ch });
  while (Math.min(cw, ch) > 1) {
    const W2 = (cw + 1) >> 1;
    const H2 = (ch + 1) >> 1;
    const c2 = new Float32Array(W2 * H2 * 3);
    const w2 = new Float32Array(W2 * H2);
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const i = y * cw + x;
        const j = (y >> 1) * W2 + (x >> 1);
        w2[j] += w[i];
        c2[j * 3] += c[i * 3];
        c2[j * 3 + 1] += c[i * 3 + 1];
        c2[j * 3 + 2] += c[i * 3 + 2];
      }
    }
    c = c2;
    w = w2;
    cw = W2;
    ch = H2;
    levels.push({ c, w, W: cw, H: ch });
  }

  const top = levels[levels.length - 1];
  let col = new Float32Array(top.W * top.H * 3);
  for (let i = 0; i < top.W * top.H; i++) {
    const ww = Math.max(top.w[i], 1e-6);
    col[i * 3] = top.c[i * 3] / ww;
    col[i * 3 + 1] = top.c[i * 3 + 1] / ww;
    col[i * 3 + 2] = top.c[i * 3 + 2] / ww;
  }
  let colW = top.W;
  let colH = top.H;
  for (let l = levels.length - 2; l >= 0; l--) {
    const L = levels[l];
    const next = new Float32Array(L.W * L.H * 3);
    for (let y = 0; y < L.H; y++) {
      const ys = (y + 0.5) / 2 - 0.5;
      const yf = Math.floor(ys);
      const fy = ys - yf;
      const ya = Math.min(colH - 1, Math.max(0, yf));
      const yb = Math.min(colH - 1, Math.max(0, yf + 1));
      for (let x = 0; x < L.W; x++) {
        const xs = (x + 0.5) / 2 - 0.5;
        const xf = Math.floor(xs);
        const fx = xs - xf;
        const xa = Math.min(colW - 1, Math.max(0, xf));
        const xb = Math.min(colW - 1, Math.max(0, xf + 1));
        const i = y * L.W + x;
        const alpha = Math.min(L.w[i], 1);
        const ww = Math.max(L.w[i], 1e-6);
        for (let k = 0; k < 3; k++) {
          const up =
            col[(ya * colW + xa) * 3 + k] * (1 - fy) * (1 - fx) +
            col[(ya * colW + xb) * 3 + k] * (1 - fy) * fx +
            col[(yb * colW + xa) * 3 + k] * fy * (1 - fx) +
            col[(yb * colW + xb) * 3 + k] * fy * fx;
          next[i * 3 + k] = (L.c[i * 3 + k] / ww) * alpha + up * (1 - alpha);
        }
      }
    }
    col = next;
    colW = L.W;
    colH = L.H;
  }
  return col;
}

/** Mean over a (2r+1)² square, edges clamped */
function boxBlur(rgb: Float32Array, W: number, H: number, r: number): Float32Array {
  const tmp = new Float32Array(rgb.length);
  const out = new Float32Array(rgb.length);
  const n = 2 * r + 1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let k = 0; k < 3; k++) {
        let s = 0;
        for (let dx = -r; dx <= r; dx++) s += rgb[(y * W + Math.min(W - 1, Math.max(0, x + dx))) * 3 + k];
        tmp[(y * W + x) * 3 + k] = s / n;
      }
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      for (let k = 0; k < 3; k++) {
        let s = 0;
        for (let dy = -r; dy <= r; dy++) s += tmp[(Math.min(H - 1, Math.max(0, y + dy)) * W + x) * 3 + k];
        out[(y * W + x) * 3 + k] = s / n;
      }
    }
  }
  return out;
}

export function luma(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** Mean over a (2r+1) run along rows then columns, single channel, edges clamped (O(N) for any r) */
export function boxBlur1(src: Float32Array, W: number, H: number, r: number): Float32Array {
  if (r <= 0) return src.slice();
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const n = 2 * r + 1;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    let s = 0;
    for (let k = -r; k <= r; k++) s += src[row + Math.min(W - 1, Math.max(0, k))];
    for (let x = 0; x < W; x++) {
      tmp[row + x] = s / n;
      s += src[row + Math.min(W - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < W; x++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += tmp[Math.min(H - 1, Math.max(0, k)) * W + x];
    for (let y = 0; y < H; y++) {
      out[y * W + x] = s / n;
      s += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x];
    }
  }
  return out;
}

/** Gaussian blur of one channel with standard deviation `sigma`; outside the image counts as 0 */
export function gaussBlur(src: Float32Array, W: number, H: number, sigma: number): Float32Array {
  if (sigma < 0.3) return src.slice();
  if (sigma > 3) {
    // three box passes approximate a Gaussian; pad so the edges fade to 0 like the kernel path
    const pad = Math.ceil(sigma * 3);
    const PW = W + 2 * pad;
    const PH = H + 2 * pad;
    let p = new Float32Array(PW * PH);
    for (let y = 0; y < H; y++) p.set(src.subarray(y * W, (y + 1) * W), (y + pad) * PW + pad);
    const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2));
    for (let k = 0; k < 3; k++) p = boxBlur1(p, PW, PH, r);
    const out = new Float32Array(W * H);
    for (let y = 0; y < H; y++) out.set(p.subarray((y + pad) * PW + pad, (y + pad) * PW + pad + W), y * W);
    return out;
  }
  const R = Math.ceil(sigma * 3);
  const kernel = new Float32Array(2 * R + 1);
  let ks = 0;
  for (let k = -R; k <= R; k++) {
    kernel[k + R] = Math.exp(-(k * k) / (2 * sigma * sigma));
    ks += kernel[k + R];
  }
  for (let k = 0; k < kernel.length; k++) kernel[k] /= ks;
  const tmp = new Float32Array(W * H);
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let k = -R; k <= R; k++) {
        const xx = x + k;
        if (xx >= 0 && xx < W) s += src[y * W + xx] * kernel[k + R];
      }
      tmp[y * W + x] = s;
    }
  }
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0;
      for (let k = -R; k <= R; k++) {
        const yy = y + k;
        if (yy >= 0 && yy < H) s += tmp[yy * W + x] * kernel[k + R];
      }
      out[y * W + x] = s;
    }
  }
  return out;
}

/** `src` moved by (dx, dy) whole pixels; what comes in from outside is 0 */
function shifted(src: Float32Array, W: number, H: number, dx: number, dy: number): Float32Array {
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const sy = y - dy;
    if (sy < 0 || sy >= H) continue;
    for (let x = 0; x < W; x++) {
      const sx = x - dx;
      if (sx >= 0 && sx < W) out[y * W + x] = src[sy * W + sx];
    }
  }
  return out;
}

/**
 * Find the drop shadow the letters `t` cast: `darkening` (how much darker than the
 * background each pixel is, 0-1) is modelled as opacity × blur(shift(letters)),
 * trying offsets up to ~30% of the cap height and a range of softness. Returns
 * null when no such shadow explains the darkening well.
 */
export function fitShadow(
  t: Uint8Array,
  darkening: Float32Array,
  valid: Uint8Array,
  W: number,
  H: number,
  capHeight: number,
): ShadowFit | null {
  // Work on a grid where the capitals are ~24 cells tall
  const f = Math.max(1, Math.round(capHeight / 24));
  const w = Math.ceil(W / f);
  const h = Math.ceil(H / f);
  const T = new Float32Array(w * h);
  const D = new Float32Array(w * h);
  const cells = new Float32Array(w * h);
  const validCells = new Float32Array(w * h);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const j = Math.floor(y / f) * w + Math.floor(x / f);
      cells[j]++;
      T[j] += t[i];
      if (valid[i]) {
        validCells[j]++;
        D[j] += darkening[i];
      }
    }
  }
  const idx: number[] = [];
  let sumD = 0;
  let sumDD = 0;
  for (let j = 0; j < w * h; j++) {
    T[j] /= cells[j];
    if (validCells[j] >= 0.75 * cells[j]) {
      D[j] /= validCells[j];
      idx.push(j);
      sumD += D[j];
      sumDD += D[j] * D[j];
    }
  }
  const n = idx.length;
  const varD = sumDD - (sumD * sumD) / n;
  if (n < 20 || varD <= 1e-6) return null;
  // darkening ~ a * shadow + c: the constant soaks up a background estimate that's a little off
  const R = Math.max(2, Math.ceil((0.2 * capHeight) / f));
  let best = { gain: 0, a: 0, dx: 0, dy: 0, sigma: 0 };
  for (const sigma of [0.5, 1, 1.75, 2.75, 4]) {
    const S = gaussBlur(T, w, h, sigma);
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        let sS = 0;
        let sSS = 0;
        let sSD = 0;
        for (const j of idx) {
          const x = (j % w) - dx;
          const y = Math.floor(j / w) - dy;
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          const v = S[y * w + x];
          sS += v;
          sSS += v * v;
          sSD += v * D[j];
        }
        const varS = sSS - (sS * sS) / n;
        const cov = sSD - (sS * sumD) / n;
        if (varS < 1e-6 || cov <= 0) continue;
        const gain = (cov * cov) / varS;
        if (gain > best.gain) best = { gain, a: cov / varS, dx, dy, sigma };
      }
    }
  }
  // Too faint, too dark to be real, or explains too little of the darkening to be a shadow
  if (best.a < 0.12 || best.a > 1.6 || best.gain / varD < 0.35) return null;
  return { dx: best.dx * f, dy: best.dy * f, blur: best.sigma * f, opacity: Math.min(1, best.a) };
}

/** Deterministic pseudo-random numbers (mulberry32) */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Typical size of the fine grain in a picture: robust spread of luma minus its local mean */
export function grainLevel(L: Float32Array, W: number, H: number, use: (i: number) => boolean): number {
  const local = boxBlur1(L, W, H, 2);
  const hist = new Uint32Array(1024);
  let n = 0;
  for (let i = 0; i < W * H; i++) {
    if (!use(i)) continue;
    hist[Math.min(1023, Math.round(Math.abs(L[i] - local[i]) * 8))]++;
    n++;
  }
  if (!n) return 0;
  let acc = 0;
  for (let v = 0; v < 1024; v++) {
    acc += hist[v];
    if (acc >= n / 2) return (v / 8) * 1.4826;
  }
  return 0;
}

export function clampRect(r: PxRect, W: number, H: number): PxRect {
  return {
    x0: Math.max(0, Math.min(W, Math.round(r.x0))),
    y0: Math.max(0, Math.min(H, Math.round(r.y0))),
    x1: Math.max(0, Math.min(W, Math.round(r.x1))),
    y1: Math.max(0, Math.min(H, Math.round(r.y1))),
  };
}

/**
 * Work out a cover for the text inside `drawn` (pixels of `img`).
 * Returns null for a box too small to hold text.
 */
export function coverText(img: RGBAImage, drawn: PxRect): CoverResult | null {
  const IW = img.width;
  const IH = img.height;
  const box = clampRect(drawn, IW, IH);
  if (box.x1 - box.x0 < 4 || box.y1 - box.y0 < 4) return null;
  const d = img.data;

  const found = findColors(img, box);
  const bg = found.bg;
  const tcs = dropShadowColors(img, box, bg, found.tcs);
  const textish = makeTextish(bg, tcs);

  // Size up the old letters
  const ex = growPastText(img, box, textish);
  const exW = ex.x1 - ex.x0;
  const exH = ex.y1 - ex.y0;
  const exMask = new Uint8Array(exW * exH);
  for (let y = 0; y < exH; y++) {
    for (let x = 0; x < exW; x++) {
      const o = ((ex.y0 + y) * IW + ex.x0 + x) * 4;
      exMask[y * exW + x] = textish(d[o], d[o + 1], d[o + 2]) ? 1 : 0;
    }
  }
  const runs = textRows(exMask, exW, exH);
  let minCol = -1;
  let maxCol = -1;
  const minPerCol = Math.max(1, exH * 0.03);
  for (let x = 0; x < exW; x++) {
    let c = 0;
    for (let y = 0; y < exH; y++) c += exMask[y * exW + x];
    if (c > minPerCol) {
      if (minCol < 0) minCol = x;
      maxCol = x;
    }
  }
  const heights = runs.map(([a, b]) => b - a + 1).sort((a, b) => a - b);
  const capHeight = heights.length
    ? heights.length % 2
      ? heights[(heights.length - 1) / 2]
      : (heights[heights.length / 2 - 1] + heights[heights.length / 2]) / 2
    : exH * 0.6;
  // Room for the letters' shadow and halo around them; the patch is transparent
  // wherever nothing changes, so a generous box costs nothing on the page
  const margin = Math.round(capHeight * 0.3) + 2;
  let inkBox: PxRect | null = null;
  let fb: PxRect = box;
  if (runs.length && minCol >= 0) {
    inkBox = {
      x0: ex.x0 + minCol,
      y0: ex.y0 + runs[0][0],
      x1: ex.x0 + maxCol + 1,
      y1: ex.y0 + runs[runs.length - 1][1] + 1,
    };
    fb = clampRect(
      {
        x0: Math.min(box.x0, inkBox.x0 - margin),
        y0: Math.min(box.y0, inkBox.y0 - margin),
        x1: Math.max(box.x1, inkBox.x1 + margin),
        y1: Math.max(box.y1, inkBox.y1 + margin),
      },
      IW,
      IH,
    );
  }

  // Work region: the cover plus a little context around it
  const M = 6;
  const R = clampRect({ x0: fb.x0 - M, y0: fb.y0 - M, x1: fb.x1 + M, y1: fb.y1 + M }, IW, IH);
  const W = R.x1 - R.x0;
  const H = R.y1 - R.y0;
  const N = W * H;
  const rgb = new Float32Array(N * 3);
  const tAll = new Uint8Array(N);
  const inside = new Uint8Array(N);
  const inDrawn = new Uint8Array(N);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const gx = R.x0 + x;
      const gy = R.y0 + y;
      const o = (gy * IW + gx) * 4;
      rgb[i * 3] = d[o];
      rgb[i * 3 + 1] = d[o + 1];
      rgb[i * 3 + 2] = d[o + 2];
      tAll[i] = textish(d[o], d[o + 1], d[o + 2]) ? 1 : 0;
      inside[i] = gx >= fb.x0 && gx < fb.x1 && gy >= fb.y0 && gy < fb.y1 ? 1 : 0;
      inDrawn[i] = gx >= box.x0 && gx < box.x1 && gy >= box.y0 && gy < box.y1 ? 1 : 0;
    }
  }

  // Letter shapes: the ones that touch the drawn box, plus small marks sitting
  // within those letters' line (the dot of an i, ! or ?), so the line above or
  // below is left alone
  const joined = dilate(tAll, W, H, 1);
  const label = new Int32Array(N).fill(-1);
  const comps: { x0: number; y0: number; x1: number; y1: number; touches: boolean }[] = [];
  const stack = new Int32Array(N);
  for (let s = 0; s < N; s++) {
    if (!joined[s] || label[s] >= 0) continue;
    const id = comps.length;
    const c = { x0: W, y0: H, x1: -1, y1: -1, touches: false };
    let sp = 0;
    stack[sp++] = s;
    label[s] = id;
    while (sp) {
      const p = stack[--sp];
      const px = p % W;
      const py = (p - px) / W;
      if (px < c.x0) c.x0 = px;
      if (px > c.x1) c.x1 = px;
      if (py < c.y0) c.y0 = py;
      if (py > c.y1) c.y1 = py;
      if (inDrawn[p]) c.touches = true;
      for (let dy = -1; dy <= 1; dy++) {
        const qy = py + dy;
        if (qy < 0 || qy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const qx = px + dx;
          if (qx < 0 || qx >= W) continue;
          const q = qy * W + qx;
          if (joined[q] && label[q] < 0) {
            label[q] = id;
            stack[sp++] = q;
          }
        }
      }
    }
    comps.push(c);
  }
  const keepComp = comps.map((c) => c.touches);
  let lineTop = H;
  let lineBottom = -1;
  comps.forEach((c, k) => {
    if (!keepComp[k]) return;
    lineTop = Math.min(lineTop, c.y0);
    lineBottom = Math.max(lineBottom, c.y1);
  });
  if (lineBottom >= 0) {
    const slack = capHeight * 0.12;
    const bx0 = box.x0 - R.x0 - capHeight;
    const bx1 = box.x1 - R.x0 + capHeight;
    comps.forEach((c, k) => {
      if (keepComp[k]) return;
      if (c.y0 >= lineTop - slack && c.y1 <= lineBottom + slack && c.x1 >= bx0 && c.x0 <= bx1) keepComp[k] = true;
    });
  }
  const t = new Uint8Array(N);
  let anyText = false;
  for (let i = 0; i < N; i++) {
    if (tAll[i] && inside[i] && label[i] >= 0 && keepComp[label[i]]) {
      t[i] = 1;
      anyText = true;
    }
  }

  let md: Uint8Array;
  if (anyText) {
    md = dilate(t, W, H, Math.max(2, Math.round(capHeight * 0.05)));
  } else {
    md = inDrawn.slice(); // nothing recognisable as text: clear the whole drawn box
  }
  for (let i = 0; i < N; i++) md[i] &= inside[i];

  // Other lettering nearby, with its soft edge: never used to repaint, and never touched
  const otherText = dilate(tAll, W, H, 2);

  // How much an untouched pixel counts when repainting: background colours
  // fully, things a little off it (photo texture, gradients) somewhat, and
  // other lettering (with its anti-aliased edge) next to nothing, so a
  // neighbouring line never bleeds into the fill.
  const sourceWeight = new Float32Array(N);
  const setSourceWeight = (i: number) => {
    const dd = dist(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], bg);
    sourceWeight[i] = otherText[i]
      ? 1e-4
      : dd < FAR_FROM_BG
        ? 1
        : Math.max(1e-4, Math.exp(-(((dd - FAR_FROM_BG) / 40) ** 2)));
  };
  for (let i = 0; i < N; i++) setSourceWeight(i);
  const weight = (mask: Uint8Array) => {
    const w = new Float32Array(N);
    for (let i = 0; i < N; i++) if (!mask[i]) w[i] = sourceWeight[i];
    return w;
  };

  // Drop shadow: fit one to how much darker the pixels around the letters are
  // than the background, then lift the soft part of it back to the background
  // (keeping whatever texture is underneath) and repaint the dark part
  let shadow: ShadowFit | null = null;
  const restored = new Uint8Array(N);
  if (anyText) {
    const wide = dilate(md, W, H, Math.max(6, Math.round(capHeight * 0.3)));
    for (let i = 0; i < N; i++) wide[i] &= inside[i];
    const around = pullPush(rgb, weight(wide), W, H);
    const darkening = new Float32Array(N);
    const valid = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      if (!wide[i] || otherText[i] || (md[i] && t[i])) continue;
      const lb = luma(around[i * 3], around[i * 3 + 1], around[i * 3 + 2]);
      if (lb < 10) continue;
      darkening[i] = Math.max(-0.5, Math.min(1, 1 - luma(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]) / lb));
      valid[i] = 1;
    }
    // Look just around the letters (a shadow sits close to them), but not at
    // their own soft edge
    const edge = dilate(t, W, H, 2);
    const near = dilate(t, W, H, Math.max(4, Math.round(capHeight * 0.22)));
    for (let i = 0; i < N; i++) if (edge[i] || !near[i]) valid[i] = 0;
    shadow = fitShadow(t, darkening, valid, W, H, capHeight);
    if (shadow) {
      const tf = new Float32Array(N);
      for (let i = 0; i < N; i++) tf[i] = t[i];
      const P = gaussBlur(shifted(tf, W, H, shadow.dx, shadow.dy), W, H, shadow.blur);
      for (let i = 0; i < N; i++) {
        if (!inside[i] || md[i] || otherText[i]) continue;
        const p = P[i] * shadow.opacity;
        if (p > 0.35) {
          md[i] = 1;
        } else if (p > 0.01) {
          const k = 1 / (1 - p);
          rgb[i * 3] = Math.min(255, rgb[i * 3] * k);
          rgb[i * 3 + 1] = Math.min(255, rgb[i * 3 + 1] * k);
          rgb[i * 3 + 2] = Math.min(255, rgb[i * 3 + 2] * k);
          restored[i] = 1;
          setSourceWeight(i);
        }
      }
    }
  }

  // Whatever shadow or halo is left next to the letters
  const band = dilate(md, W, H, Math.max(4, Math.round(capHeight * 0.15)));
  for (let i = 0; i < N; i++) band[i] &= inside[i];
  const bgEstimate = pullPush(rgb, weight(band), W, H);
  const blurred = boxBlur(rgb, W, H, 2);
  const grain = new Uint32Array(512);
  let grainCount = 0;
  for (let i = 0; i < N; i++) {
    if (band[i]) continue;
    const g = Math.round(
      dist(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2], [blurred[i * 3], blurred[i * 3 + 1], blurred[i * 3 + 2]]),
    );
    grain[Math.min(511, g)]++;
    grainCount++;
  }
  let noise = 5;
  if (grainCount) {
    let acc = 0;
    for (let v = 0; v < 512; v++) {
      acc += grain[v];
      if (acc >= grainCount / 2) {
        noise = v;
        break;
      }
    }
  }
  const residLimit = Math.max(8, 3 * noise);
  const bgDot = Math.max(1, bg[0] * bg[0] + bg[1] * bg[1] + bg[2] * bg[2]);
  const halo = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    if (!band[i] || md[i] || (otherText[i] && !t[i])) continue;
    const r = rgb[i * 3];
    const g = rgb[i * 3 + 1];
    const b = rgb[i * 3 + 2];
    const est: RGB = [bgEstimate[i * 3], bgEstimate[i * 3 + 1], bgEstimate[i * 3 + 2]];
    if (dist(r, g, b, est) <= residLimit) continue;
    const kk = (r * bg[0] + g * bg[1] + b * bg[2]) / bgDot;
    const shadowLike = kk > 0.08 && kk < 0.97 && dist(r, g, b, [kk * bg[0], kk * bg[1], kk * bg[2]]) < 25;
    if (dist(r, g, b, bg) < FAR_FROM_BG || shadowLike) halo[i] = 1;
  }
  const haloGrown = dilate(halo, W, H, 1);
  // (never spreading onto other lettering nearby)
  for (let i = 0; i < N; i++) if (haloGrown[i] && inside[i] && (halo[i] || !otherText[i])) md[i] = 1;

  // Repaint
  const w = weight(md);
  let total = 0;
  for (let i = 0; i < N; i++) total += w[i];
  const fill = total > 0 ? pullPush(rgb, w, W, H) : null;

  // Put the picture's grain back on the repainted pixels, so they don't look smoothed over
  const L = new Float32Array(N);
  for (let i = 0; i < N; i++) L[i] = luma(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
  const level = grainLevel(L, W, H, (i) => !band[i] && !otherText[i]);
  let grainField: Float32Array | null = null;
  if (fill && level >= 1) {
    const rand = rng(R.x0 * 73856093 + R.y0 * 19349663 + W * 83492791);
    let g = new Float32Array(N);
    for (let i = 0; i < N; i++) g[i] = rand() + rand() + rand() + rand() - 2; // ~normal
    g = boxBlur1(g, W, H, 1); // a little coarser than single pixels, like picture grain
    const measured = grainLevel(g, W, H, () => true);
    if (measured > 0) {
      const k = level / measured;
      for (let i = 0; i < N; i++) g[i] *= k;
      grainField = g;
    }
  }

  const FW = fb.x1 - fb.x0;
  const FH = fb.y1 - fb.y0;
  const patch = new Uint8ClampedArray(FW * FH * 4);
  for (let y = 0; y < FH; y++) {
    for (let x = 0; x < FW; x++) {
      const i = (fb.y0 - R.y0 + y) * W + (fb.x0 - R.x0 + x);
      const o = (y * FW + x) * 4;
      if (md[i]) {
        const n = grainField ? grainField[i] : 0;
        patch[o] = (fill ? fill[i * 3] : bg[0]) + n;
        patch[o + 1] = (fill ? fill[i * 3 + 1] : bg[1]) + n;
        patch[o + 2] = (fill ? fill[i * 3 + 2] : bg[2]) + n;
        patch[o + 3] = 255;
      } else if (restored[i]) {
        patch[o] = rgb[i * 3];
        patch[o + 1] = rgb[i * 3 + 1];
        patch[o + 2] = rgb[i * 3 + 2];
        patch[o + 3] = 255;
      }
    }
  }

  // The old letters, measured from the shapes actually taken
  let inkMask: Uint8Array | null = null;
  if (anyText) {
    let x0 = W;
    let y0 = H;
    let x1 = -1;
    let y1 = -1;
    for (let i = 0; i < N; i++) {
      if (!t[i]) continue;
      const x = i % W;
      const y = (i - x) / W;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    inkBox = { x0: R.x0 + x0, y0: R.y0 + y0, x1: R.x0 + x1 + 1, y1: R.y0 + y1 + 1 };
    const mw = x1 - x0 + 1;
    inkMask = new Uint8Array(mw * (y1 - y0 + 1));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) inkMask[(y - y0) * mw + (x - x0)] = t[y * W + x];
  }

  let linePitch: number | null = null;
  if (runs.length >= 2) {
    linePitch = (runs[runs.length - 1][0] - runs[0][0]) / (runs.length - 1);
  }
  return {
    box: fb,
    patch,
    background: bg.map(Math.round) as RGB,
    textColors: tcs.map((c) => c.map(Math.round) as RGB),
    inkBox,
    inkMask,
    capHeight,
    lineCount: Math.max(1, runs.length),
    linePitch,
    shadow,
  };
}

export function rgbToHex([r, g, b]: RGB): string {
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}
