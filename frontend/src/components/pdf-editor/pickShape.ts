/**
 * Pick a shape that is part of a page picture (a sparkle, a quote sign, an
 * icon) so it can be moved or taken away.
 *
 * A click takes the patch of colour under the pointer, plus:
 *  - the rest of the same see-through shape where it crosses onto another
 *    background. A half-white sparkle is light yellow over a yellow bar and
 *    grey over a black one; across the bar's edge its colour changes by a
 *    fixed share of the background's change, and that share tells how solid
 *    it is. Lettering it merely touches changes colour where the background
 *    doesn't, so it's left alone.
 *  - its soft or anti-aliased edge: pixels that are a mix of the shape and
 *    the background behind it.
 *  - identical small pieces right beside it, when it's a mark much smaller
 *    than the shapes next to it (the two strokes of a quote sign, a colon),
 *    but never a letter's twin in a word.
 * A box takes every shape that lies entirely inside it.
 *
 * What was behind the shape is worked out along straight lines across the
 * hole, trusting the directions whose two ends agree, so a straight edge
 * behind it (the edge of a coloured bar) stays straight.
 */
import { boxBlur1, clampRect, dilate, grainLevel, luma, pullPush, PxRect, RGB, RGBAImage, rng } from './textCover';

export interface PickPoint {
  x: number;
  y: number;
}

export interface PickRequest {
  /** Clicks, in pixels of the image */
  points: PickPoint[];
  /** Boxes drawn around shapes, in pixels of the image */
  boxes: PxRect[];
}

export interface ShapePick {
  /** Area the result spans, in pixels of the image */
  box: PxRect;
  /** RGBA for `box`: the shape painted out with what was behind it; alpha 0 where the page is kept */
  patch: Uint8ClampedArray;
  /** RGBA for `box`: the shape alone, see-through where it was, for drawing it somewhere else */
  cutout: Uint8ClampedArray;
  /** 1 where the shape is, over `box` */
  mask: Uint8Array;
  /** How solid the shape is (1 = not see-through) */
  opacity: number;
}

/** A click takes neighbouring pixels this close (RGB distance) to the colour clicked */
const WAND_TOL = 40;
/** A patch of even colour: connected pixels this close to the colour it starts from (never drifting along a fade) */
const PATCH_TOL = 40;
/** Patches this close (pixels) can be one shape */
const NEAR = 4;
/** Grain (see grainLevel) from which a background counts as a photo rather than flat artwork */
const TEXTURED = 4;
/** A click on something this big is a click on the background */
const MAX_SHARE = 0.2;

/** Straight lines the background is followed along: whole-pixel steps, so each walk is exact */
const LINES: [number, number][] = [
  [1, 0],
  [2, 1],
  [1, 1],
  [1, 2],
  [0, 1],
  [-1, 2],
  [-1, 1],
  [-2, 1],
];

function d3(r: number, g: number, b: number, r2: number, g2: number, b2: number): number {
  const dr = r - r2;
  const dg = g - g2;
  const db = b - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function median(values: number[]): number {
  const s = values.slice().sort((a, b) => a - b);
  return s[s.length >> 1];
}

interface Blob {
  pixels: number[];
  x0: number;
  y0: number;
  x1: number; // exclusive
  y1: number;
  color: RGB;
  touchesBound: boolean;
}

function blobGap(a: { x0: number; y0: number; x1: number; y1: number }, b: { x0: number; y0: number; x1: number; y1: number }) {
  const gx = Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1));
  const gy = Math.max(0, Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1));
  return Math.max(gx, gy);
}

/** Pixels connected to (x, y) whose colour passes `keep`, inside `bound` */
function floodBlob(
  img: RGBAImage,
  x: number,
  y: number,
  bound: PxRect,
  keep: (o: number) => boolean,
  visited: Uint8Array,
  eight = false,
): Blob {
  const W = img.width;
  const d = img.data;
  const pixels: number[] = [];
  let x0 = x;
  let y0 = y;
  let x1 = x;
  let y1 = y;
  let touchesBound = false;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  const stack = [y * W + x];
  visited[y * W + x] = 1;
  while (stack.length) {
    const i = stack.pop()!;
    pixels.push(i);
    const px = i % W;
    const py = (i - px) / W;
    sr += d[i * 4];
    sg += d[i * 4 + 1];
    sb += d[i * 4 + 2];
    if (px < x0) x0 = px;
    if (px > x1) x1 = px;
    if (py < y0) y0 = py;
    if (py > y1) y1 = py;
    if (px === bound.x0 || py === bound.y0 || px === bound.x1 - 1 || py === bound.y1 - 1) touchesBound = true;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || (!eight && dx && dy)) continue;
        const nx = px + dx;
        const ny = py + dy;
        if (nx < bound.x0 || ny < bound.y0 || nx >= bound.x1 || ny >= bound.y1) continue;
        const j = ny * W + nx;
        if (visited[j] || !keep(j * 4)) continue;
        visited[j] = 1;
        stack.push(j);
      }
    }
  }
  const n = pixels.length;
  return { pixels, x0, y0, x1: x1 + 1, y1: y1 + 1, color: [sr / n, sg / n, sb / n], touchesBound };
}

/** The colour clicked: per-channel median of the 3x3 around it (a click on an edge pixel still finds the shape) */
function colorAt(img: RGBAImage, x: number, y: number): RGB {
  const r: number[] = [];
  const g: number[] = [];
  const b: number[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const px = Math.min(img.width - 1, Math.max(0, x + dx));
      const py = Math.min(img.height - 1, Math.max(0, y + dy));
      const o = (py * img.width + px) * 4;
      r.push(img.data[o]);
      g.push(img.data[o + 1]);
      b.push(img.data[o + 2]);
    }
  }
  return [median(r), median(g), median(b)];
}

/**
 * The patch of colour under a click, with identical small pieces beside it.
 * Null when the click is on the background (or nothing there stands out).
 */
export function clickedPieces(img: RGBAImage, p: PickPoint): number[] | null {
  const IW = img.width;
  const IH = img.height;
  let x = Math.round(p.x);
  let y = Math.round(p.y);
  if (x < 0 || y < 0 || x >= IW || y >= IH) return null;
  const d = img.data;
  const at = (px: number, py: number): RGB => {
    const o = (py * IW + px) * 4;
    return [d[o], d[o + 1], d[o + 2]];
  };
  // A click a pixel or two off a tiny mark (a 3 px water drop) still finds it:
  // on plain background, move to the pixel nearby that stands out most from it
  {
    const r: number[] = [];
    const g: number[] = [];
    const b: number[] = [];
    for (let t = -6; t <= 6; t++) {
      for (const [px, py] of [
        [x + t, y - 6],
        [x + t, y + 6],
        [x - 6, y + t],
        [x + 6, y + t],
      ]) {
        if (px < 0 || py < 0 || px >= IW || py >= IH) continue;
        const c = at(px, py);
        r.push(c[0]);
        g.push(c[1]);
        b.push(c[2]);
      }
    }
    if (r.length) {
      const ring: RGB = [median(r), median(g), median(b)];
      const here = at(x, y);
      if (d3(here[0], here[1], here[2], ring[0], ring[1], ring[2]) < WAND_TOL) {
        let best = 60;
        let bx = x;
        let by = y;
        for (let dy = -4; dy <= 4; dy++) {
          for (let dx = -4; dx <= 4; dx++) {
            const px = x + dx;
            const py = y + dy;
            if (px < 0 || py < 0 || px >= IW || py >= IH) continue;
            const c = at(px, py);
            const dd = d3(c[0], c[1], c[2], ring[0], ring[1], ring[2]) - 2 * Math.hypot(dx, dy);
            if (dd > best) {
              best = dd;
              bx = px;
              by = py;
            }
          }
        }
        x = bx;
        y = by;
      }
    }
  }
  // the colour clicked: the 3x3 median, unless the mark is too thin for that
  let S = colorAt(img, x, y);
  const own = at(x, y);
  if (d3(S[0], S[1], S[2], own[0], own[1], own[2]) > WAND_TOL) S = own;
  const near = (o: number) => d3(d[o], d[o + 1], d[o + 2], S[0], S[1], S[2]) <= WAND_TOL;
  if (!near((y * IW + x) * 4)) return null;

  let blob: Blob | null = null;
  for (let R = 160; ; R *= 2) {
    const bound = clampRect({ x0: x - R, y0: y - R, x1: x + R + 1, y1: y + R + 1 }, IW, IH);
    blob = floodBlob(img, x, y, bound, near, new Uint8Array(IW * IH));
    const whole = bound.x0 === 0 && bound.y0 === 0 && bound.x1 === IW && bound.y1 === IH;
    if (!blob.touchesBound || whole) break;
  }
  const bw = blob.x1 - blob.x0;
  const bh = blob.y1 - blob.y0;
  if (blob.pixels.length > MAX_SHARE * IW * IH || bw >= 0.6 * IW || bh >= 0.6 * IH) return null;
  // A sizeable patch with a photo's grain is a click on the photo, not on a
  // shape (shapes are flat colour): taking it would repaint half the photo
  if (blob.pixels.length > 0.004 * IW * IH) {
    let rough = 0;
    let n = 0;
    const member = new Set(blob.pixels);
    for (const i of blob.pixels) {
      if (!member.has(i + 1)) continue;
      const o = i * 4;
      rough += Math.abs(luma(d[o], d[o + 1], d[o + 2]) - luma(d[o + 4], d[o + 5], d[o + 6]));
      n++;
    }
    if (n && rough / n > 3) return null;
  }

  // What stands out from the background around the piece: its siblings and its bigger neighbours
  const ring: number[][] = [[], [], []];
  for (let px = blob.x0 - 3; px < blob.x1 + 3; px++) {
    for (const py of [blob.y0 - 3, blob.y1 + 2]) {
      if (px < 0 || py < 0 || px >= IW || py >= IH) continue;
      const o = (py * IW + px) * 4;
      ring[0].push(d[o]);
      ring[1].push(d[o + 1]);
      ring[2].push(d[o + 2]);
    }
  }
  for (let py = blob.y0 - 3; py < blob.y1 + 3; py++) {
    for (const px of [blob.x0 - 3, blob.x1 + 2]) {
      if (px < 0 || py < 0 || px >= IW || py >= IH) continue;
      const o = (py * IW + px) * 4;
      ring[0].push(d[o]);
      ring[1].push(d[o + 1]);
      ring[2].push(d[o + 2]);
    }
  }
  let pieces = blob.pixels.slice();
  if (!ring[0].length) return pieces;
  const bg: RGB = [median(ring[0]), median(ring[1]), median(ring[2])];
  if (d3(S[0], S[1], S[2], bg[0], bg[1], bg[2]) < WAND_TOL) return pieces;

  // around it: three times its size, and never less than 12 px (a drop's brightest pixel can be all the colour clicked)
  const s = Math.max(4, Math.max(bw, bh));
  const hood = clampRect({ x0: blob.x0 - 3 * s, y0: blob.y0 - 3 * s, x1: blob.x1 + 3 * s, y1: blob.y1 + 3 * s }, IW, IH);
  const visited = new Uint8Array(IW * IH);
  const standsOut = (o: number) => d3(d[o], d[o + 1], d[o + 2], bg[0], bg[1], bg[2]) > 60;
  if (!standsOut((y * IW + x) * 4)) return pieces;
  // The piece as it stands out, soft edge and all, so it's measured like the pieces around it
  const whole = floodBlob(img, x, y, hood, standsOut, visited, true);
  // A tiny mark (a water drop) is often shaded, white to grey: all of what
  // stands out there is the mark, not just the part the colour clicked
  if (blob.pixels.length < 400 && whole.pixels.length <= Math.max(6 * blob.pixels.length + 50, 600)) pieces = whole.pixels.slice();
  const others: Blob[] = [];
  for (let py = hood.y0; py < hood.y1; py++) {
    for (let px = hood.x0; px < hood.x1; px++) {
      const i = py * IW + px;
      if (visited[i] || !standsOut(i * 4)) continue;
      const other = floodBlob(img, px, py, hood, standsOut, visited, true);
      if (other.pixels.length >= 3) others.push(other);
    }
  }
  // Only a mark much smaller than what's beside it (punctuation next to lettering) takes its twins
  const wh = whole.y1 - whole.y0;
  const small = others.some((o) => o.y1 - o.y0 >= 1.4 * wh && blobGap(o, whole) <= 1.2 * (o.y1 - o.y0));
  if (!small) return pieces;
  const taken: Blob[] = [whole];
  let added = true;
  while (added && taken.length < 6) {
    added = false;
    for (const o of others) {
      if (taken.includes(o)) continue;
      // the same colour: a good share of it is the colour clicked (its soft edge isn't)
      let same = 0;
      for (const i of o.pixels) if (near(i * 4)) same++;
      if (same < 0.35 * o.pixels.length) continue;
      const ow = o.x1 - o.x0;
      const oh = o.y1 - o.y0;
      const twin = taken.some((t) => {
        const tw = t.x1 - t.x0;
        const th = t.y1 - t.y0;
        return (
          Math.max(oh, th) <= 1.35 * Math.min(oh, th) &&
          Math.max(ow, tw) <= 1.6 * Math.max(2, Math.min(ow, tw)) &&
          Math.max(o.pixels.length, t.pixels.length) <= 1.8 * Math.min(o.pixels.length, t.pixels.length) &&
          blobGap(o, t) <= 0.8 * Math.max(th, tw)
        );
      });
      if (twin) {
        taken.push(o);
        // its body; the soft edge is found with the rest of the shape's
        for (const i of o.pixels) if (near(i * 4)) pieces.push(i);
        added = true;
      }
    }
  }
  return pieces;
}

/** Mean colour of the known (weight 1) pixels in each pixel's 3x3: what a walk across the hole finds at its end */
function knownColors(rgb: Float32Array, known: Uint8Array, W: number, H: number): Float32Array {
  const out = new Float32Array(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!known[i]) continue;
      let n = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          const j = yy * W + xx;
          if (!known[j]) continue;
          r += rgb[j * 3];
          g += rgb[j * 3 + 1];
          b += rgb[j * 3 + 2];
          n++;
        }
      }
      out[i * 3] = r / n;
      out[i * 3 + 1] = g / n;
      out[i * 3 + 2] = b / n;
    }
  }
  return out;
}

/**
 * For every pixel, the first known pixel walking backwards along (sx, sy)
 * (-1 when the walk leaves the area first) and how many steps away it is.
 */
function walk(known: Uint8Array, W: number, H: number, sx: number, sy: number, hit: Int32Array, steps: Int32Array) {
  const yForward = sy > 0 || (sy === 0 && sx > 0);
  for (let k = 0; k < H; k++) {
    const y = yForward ? k : H - 1 - k;
    for (let m = 0; m < W; m++) {
      // a row walked along itself goes the way the steps go
      const x = sy === 0 && sx < 0 ? W - 1 - m : m;
      const i = y * W + x;
      if (known[i]) {
        hit[i] = i;
        steps[i] = 0;
        continue;
      }
      const qx = x - sx;
      const qy = y - sy;
      if (qx < 0 || qy < 0 || qx >= W || qy >= H) {
        hit[i] = -1;
        continue;
      }
      const q = qy * W + qx;
      hit[i] = hit[q];
      steps[i] = steps[q] + 1;
    }
  }
}

/**
 * Fill the `hole` pixels with what's around them, along straight lines: each
 * line through a pixel gives the blend of its two ends, and lines whose ends
 * agree count far more, so edges and stripes behind the hole carry on across it.
 */
export function lineFill(rgb: Float32Array, hole: Uint8Array, W: number, H: number, sigma: number): Float32Array {
  const N = W * H;
  const known = new Uint8Array(N);
  let holes = 0;
  for (let i = 0; i < N; i++) {
    known[i] = hole[i] ? 0 : 1;
    if (hole[i]) holes++;
  }
  const out = rgb.slice();
  if (!holes) return out;
  const ends = knownColors(rgb, known, W, H);
  const hitA = new Int32Array(N);
  const hitB = new Int32Array(N);
  const stA = new Int32Array(N);
  const stB = new Int32Array(N);
  const best = new Float32Array(N).fill(Infinity);
  const sum = new Float32Array(N * 3);
  const wsum = new Float32Array(N);

  for (let pass = 0; pass < 2; pass++) {
    for (const [sx, sy] of LINES) {
      walk(known, W, H, sx, sy, hitA, stA);
      walk(known, W, H, -sx, -sy, hitB, stB);
      const len = Math.hypot(sx, sy);
      for (let i = 0; i < N; i++) {
        if (!hole[i]) continue;
        const a = hitA[i];
        const b = hitB[i];
        if (a < 0 || b < 0) continue;
        const e = d3(ends[a * 3], ends[a * 3 + 1], ends[a * 3 + 2], ends[b * 3], ends[b * 3 + 1], ends[b * 3 + 2]);
        if (pass === 0) {
          if (e < best[i]) best[i] = e;
          continue;
        }
        const t1 = stA[i] * len;
        const t2 = stB[i] * len;
        const z = (e - best[i]) / sigma;
        const w = Math.exp(-z * z) / (t1 + t2);
        const f1 = t2 / (t1 + t2);
        const f2 = t1 / (t1 + t2);
        for (let k = 0; k < 3; k++) sum[i * 3 + k] += w * (ends[a * 3 + k] * f1 + ends[b * 3 + k] * f2);
        wsum[i] += w;
      }
    }
  }

  let fallback: Float32Array | null = null;
  for (let i = 0; i < N; i++) {
    if (!hole[i]) continue;
    if (wsum[i] > 0) {
      for (let k = 0; k < 3; k++) out[i * 3 + k] = sum[i * 3 + k] / wsum[i];
      continue;
    }
    // No line crosses the hole here (it runs off the area): blend from all around
    if (!fallback) {
      const weight = new Float32Array(N);
      for (let j = 0; j < N; j++) weight[j] = known[j];
      fallback = pullPush(rgb, weight, W, H);
    }
    for (let k = 0; k < 3; k++) out[i * 3 + k] = fallback[i * 3 + k];
  }
  return out;
}

/**
 * Fill the `hole` pixels by copying the picture around them, a pixel at a time
 * from the hole's edge inwards: each takes the pixel whose 7x7 surroundings best
 * match what's already there, trying first to carry on copying from where its
 * neighbours copied from. A photo's grain and texture carry on across the
 * hole instead of being smoothed over. With a `guide` (a smooth fill of the
 * hole), a copied pixel must also come from somewhere of about the guide's
 * colour there (blurred, so its grain is free), so nothing from a different
 * part of the picture wanders in.
 */
export function patchFill(
  rgb: Float32Array,
  hole: Uint8Array,
  W: number,
  H: number,
  seed: number,
  guide?: Float32Array,
): Float32Array {
  const R = 3;
  const N = W * H;
  const out = rgb.slice();
  const near = dilate(hole, W, H, R);
  // where a patch can be copied from: the whole 7x7 is picture, not hole
  const isSource = (q: number) => {
    const x = q % W;
    const y = (q - x) / W;
    return x >= R && y >= R && x < W - R && y < H - R && !near[q];
  };
  let x0 = W;
  let y0 = H;
  let x1 = 0;
  let y1 = 0;
  const done = new Uint8Array(N);
  const order: number[] = [];
  let frontier: number[] = [];
  for (let i = 0; i < N; i++) {
    if (!hole[i]) {
      done[i] = 1;
      continue;
    }
    const x = i % W;
    const y = (i - x) / W;
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
    if ((x > 0 && !hole[i - 1]) || (x < W - 1 && !hole[i + 1]) || (y > 0 && !hole[i - W]) || (y < H - 1 && !hole[i + W])) {
      frontier.push(i);
    }
  }
  // fill order: layer by layer from the edge inwards
  const queued = new Uint8Array(N);
  for (const i of frontier) queued[i] = 1;
  while (frontier.length) {
    for (const i of frontier) order.push(i);
    const next: number[] = [];
    for (const i of frontier) {
      const x = i % W;
      const y = (i - x) / W;
      for (const j of [x > 0 ? i - 1 : -1, x < W - 1 ? i + 1 : -1, y > 0 ? i - W : -1, y < H - 1 ? i + W : -1]) {
        if (j < 0 || !hole[j] || queued[j]) continue;
        queued[j] = 1;
        next.push(j);
      }
    }
    frontier = next;
  }
  const reach = Math.max(20, Math.min(120, 2 * Math.max(x1 - x0, y1 - y0)));
  // a big hole (a box dragged over a photo) looks at fewer places per pixel, to stay quick
  const looks = order.length > 40000 ? 12 : 40;
  const rand = rng(seed);
  const from = new Int32Array(N).fill(-1);
  // each source's colour without its grain (7x7 mean; a source's 7x7 is all picture)
  let soft: Float32Array | null = null;
  if (guide) {
    soft = new Float32Array(N * 3);
    for (let k = 0; k < 3; k++) {
      const ch = new Float32Array(N);
      for (let i = 0; i < N; i++) ch[i] = rgb[i * 3 + k];
      const b = boxBlur1(ch, W, H, R);
      for (let i = 0; i < N; i++) soft[i * 3 + k] = b[i];
    }
  }
  const cost = (p: number, q: number, limit: number) => {
    let sum = 0;
    let n = 0;
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) {
        const pp = p + dy * W + dx;
        if (pp < 0 || pp >= N || !done[pp]) continue;
        const px = (p % W) + dx;
        if (px < 0 || px >= W) continue;
        const qq = q + dy * W + dx;
        const a = out[pp * 3] - rgb[qq * 3];
        const b = out[pp * 3 + 1] - rgb[qq * 3 + 1];
        const c = out[pp * 3 + 2] - rgb[qq * 3 + 2];
        sum += a * a + b * b + c * c;
        n++;
        if (sum > limit * 49) return Infinity;
      }
    }
    return n ? sum / n : Infinity;
  };
  let fallback: Float32Array | null = null;
  for (const p of order) {
    const px = p % W;
    const py = (p - px) / W;
    let best = -1;
    let bestCost = Infinity;
    const tryQ = (q: number) => {
      if (q < 0 || q >= N || !isSource(q)) return;
      let off = 0;
      if (guide && soft) {
        const a = soft[q * 3] - guide[p * 3];
        const b = soft[q * 3 + 1] - guide[p * 3 + 1];
        const c2 = soft[q * 3 + 2] - guide[p * 3 + 2];
        off = 2 * (a * a + b * b + c2 * c2);
        if (off >= bestCost) return;
      }
      const c = cost(p, q, bestCost - off) + off;
      if (c < bestCost) {
        bestCost = c;
        best = q;
      }
    };
    // carry on from where the neighbours copied from
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = px + dx;
        const ny = py + dy;
        if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const f = from[ny * W + nx];
        if (f < 0) continue;
        const qx = (f % W) - dx;
        const qy = Math.floor(f / W) - dy;
        if (qx >= 0 && qy >= 0 && qx < W && qy < H) tryQ(qy * W + qx);
      }
    }
    // and look around for a better match
    for (let k = 0; k < looks; k++) {
      const qx = px + Math.round((rand() * 2 - 1) * reach);
      const qy = py + Math.round((rand() * 2 - 1) * reach);
      if (qx >= 0 && qy >= 0 && qx < W && qy < H) tryQ(qy * W + qx);
    }
    if (best >= 0) {
      const bx = best % W;
      const by = (best - bx) / W;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        if (bx + dx >= 0 && by + dy >= 0 && bx + dx < W && by + dy < H) tryQ((by + dy) * W + bx + dx);
      }
    }
    if (best < 0) {
      // nowhere to copy from: blend from around it
      if (!fallback) {
        const weight = new Float32Array(N);
        for (let i = 0; i < N; i++) weight[i] = hole[i] ? 0 : 1;
        fallback = pullPush(rgb, weight, W, H);
      }
      for (let k = 0; k < 3; k++) out[p * 3 + k] = fallback[p * 3 + k];
    } else {
      for (let k = 0; k < 3; k++) out[p * 3 + k] = rgb[best * 3 + k];
      from[p] = best;
    }
    done[p] = 1;
  }
  return out;
}

interface Patch {
  pixels: number[]; // indices in the area looked at
  I: RGB; // mean colour
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Touches the edge of the area looked at */
  atBorder: boolean;
  /** Every pixel is inside a drawn box, and none on its edge */
  insideBox: number; // index of the box, or -1
  /** Crosses the edge of this drawn box (-1: none) */
  edgeBox: number;
}

/**
 * What a patch sits on: the per-channel median of the pixels 2-3 px outside
 * it, leaving out `skip` (the shape picked so far). Null if nothing's there,
 * or, with `level`, if it isn't an even background: 5-6 px out looks
 * different (the next band of a glow, not a coloured bar).
 */
function behind(p: Patch, rgb: Float32Array, skip: Uint8Array, W: number, H: number, level = false): RGB | null {
  const rx0 = Math.max(0, p.x0 - 7);
  const ry0 = Math.max(0, p.y0 - 7);
  const rx1 = Math.min(W, p.x1 + 7);
  const ry1 = Math.min(H, p.y1 + 7);
  const sw = rx1 - rx0;
  const sh = ry1 - ry0;
  const sub = new Uint8Array(sw * sh);
  for (const i of p.pixels) {
    const x = i % W;
    const y = (i - x) / W;
    sub[(y - ry0) * sw + (x - rx0)] = 1;
  }
  const ringMedian = (inner: number, outer: number): RGB | null => {
    const dIn = dilate(sub, sw, sh, inner);
    const dOut = dilate(sub, sw, sh, outer);
    const r: number[] = [];
    const g: number[] = [];
    const b: number[] = [];
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const k = y * sw + x;
        if (!dOut[k] || dIn[k]) continue;
        const i = (y + ry0) * W + (x + rx0);
        if (skip[i]) continue;
        r.push(rgb[i * 3]);
        g.push(rgb[i * 3 + 1]);
        b.push(rgb[i * 3 + 2]);
      }
    }
    return r.length < 3 ? null : [median(r), median(g), median(b)];
  };
  const near = ringMedian(1, 3);
  if (!near || !level) return near;
  const far = ringMedian(4, 6);
  if (far && d3(near[0], near[1], near[2], far[0], far[1], far[2]) > 16) return null;
  return near;
}

/**
 * Two patches of one see-through shape over two backgrounds: the shape's
 * colour changes by a fixed share k of the background's change (k = 1 - how
 * solid it is; 0 for a solid shape). Null when they aren't one shape.
 */
function overlayShare(Ir: RGB, Br: RGB, Iq: RGB, Bq: RGB): number | null {
  const dI = [Ir[0] - Iq[0], Ir[1] - Iq[1], Ir[2] - Iq[2]];
  const dB = [Br[0] - Bq[0], Br[1] - Bq[1], Br[2] - Bq[2]];
  const bb = dB[0] * dB[0] + dB[1] * dB[1] + dB[2] * dB[2];
  // the same background: nothing says they belong together
  if (bb < 40 * 40) return null;
  const k = (dI[0] * dB[0] + dI[1] * dB[1] + dI[2] * dB[2]) / bb;
  const res = Math.hypot(dI[0] - k * dB[0], dI[1] - k * dB[1], dI[2] - k * dB[2]);
  if (k < -0.05 || k > 0.95 || res > 30) return null;
  return Math.max(0, k);
}

/**
 * Work out the shape(s) a person picked and what was behind them.
 * Null when nothing there stands out from its background.
 */
export function pickShape(img: RGBAImage, req: PickRequest): ShapePick | null {
  const IW = img.width;
  const IH = img.height;
  const d = img.data;

  let seedAbs: number[] = [];
  for (const p of req.points) {
    const pieces = clickedPieces(img, p);
    if (pieces) for (const i of pieces) seedAbs.push(i);
  }
  const boxes = req.boxes.map((b) => clampRect(b, IW, IH)).filter((b) => b.x1 - b.x0 >= 3 && b.y1 - b.y0 >= 3);
  if (!seedAbs.length && !boxes.length) return null;

  // What surrounds each box: shapes inside it are what differs from that
  const boxBg: RGB[] = boxes.map((b) => {
    const r: number[] = [];
    const g: number[] = [];
    const bl: number[] = [];
    const take = (x: number, y: number) => {
      if (x < 0 || y < 0 || x >= IW || y >= IH) return;
      const o = (y * IW + x) * 4;
      r.push(d[o]);
      g.push(d[o + 1]);
      bl.push(d[o + 2]);
    };
    for (let t = 1; t <= 2; t++) {
      for (let x = b.x0 - t; x < b.x1 + t; x++) {
        take(x, b.y0 - t);
        take(x, b.y1 - 1 + t);
      }
      for (let y = b.y0 - t; y < b.y1 + t; y++) {
        take(b.x0 - t, y);
        take(b.x1 - 1 + t, y);
      }
    }
    return r.length ? [median(r), median(g), median(bl)] : [255, 255, 255];
  });

  let grow = 1;
  for (let iter = 0; ; iter++) {
    const U = { x0: IW, y0: IH, x1: 0, y1: 0 };
    for (const a of seedAbs) {
      const x = a % IW;
      const y = (a - x) / IW;
      U.x0 = Math.min(U.x0, x);
      U.y0 = Math.min(U.y0, y);
      U.x1 = Math.max(U.x1, x + 1);
      U.y1 = Math.max(U.y1, y + 1);
    }
    for (const b of boxes) {
      U.x0 = Math.min(U.x0, b.x0);
      U.y0 = Math.min(U.y0, b.y0);
      U.x1 = Math.max(U.x1, b.x1);
      U.y1 = Math.max(U.y1, b.y1);
    }
    const m = Math.max(10, Math.min(240, Math.round(0.6 * Math.max(U.x1 - U.x0, U.y1 - U.y0) * grow)));
    const win = clampRect({ x0: U.x0 - m, y0: U.y0 - m, x1: U.x1 + m, y1: U.y1 + m }, IW, IH);
    const W = win.x1 - win.x0;
    const H = win.y1 - win.y0;
    const N = W * H;
    const rgb = new Float32Array(N * 3);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const o = ((win.y0 + y) * IW + win.x0 + x) * 4;
        const i = y * W + x;
        rgb[i * 3] = d[o];
        rgb[i * 3 + 1] = d[o + 1];
        rgb[i * 3 + 2] = d[o + 2];
      }
    }
    const seed = new Uint8Array(N);
    for (const a of seedAbs) {
      const x = (a % IW) - win.x0;
      const y = Math.floor(a / IW) - win.y0;
      if (x >= 0 && y >= 0 && x < W && y < H) seed[y * W + x] = 1;
    }
    const boxOf = new Int32Array(N).fill(-1);
    const boxEdge = new Uint8Array(N);
    boxes.forEach((b, bi) => {
      for (let y = b.y0; y < b.y1; y++) {
        for (let x = b.x0; x < b.x1; x++) {
          const i = (y - win.y0) * W + (x - win.x0);
          boxOf[i] = bi;
          if (x === b.x0 || y === b.y0 || x === b.x1 - 1 || y === b.y1 - 1) boxEdge[i] = 1;
        }
      }
    });

    // Patches of even colour; the clicked pieces are patches of their own
    const label = new Int32Array(N).fill(-1);
    const patches: Patch[] = [];
    const grow4 = (start: number, joins: (i: number, j: number) => boolean, eight: boolean) => {
      const id = patches.length;
      const p: Patch = { pixels: [], I: [0, 0, 0], x0: W, y0: H, x1: 0, y1: 0, atBorder: false, insideBox: boxOf[start], edgeBox: -1 };
      patches.push(p);
      label[start] = id;
      const stack = [start];
      while (stack.length) {
        const i = stack.pop()!;
        const x = i % W;
        const y = (i - x) / W;
        p.pixels.push(i);
        for (let k = 0; k < 3; k++) p.I[k] += rgb[i * 3 + k];
        if (x < p.x0) p.x0 = x;
        if (y < p.y0) p.y0 = y;
        if (x + 1 > p.x1) p.x1 = x + 1;
        if (y + 1 > p.y1) p.y1 = y + 1;
        if (x === 0 || y === 0 || x === W - 1 || y === H - 1) p.atBorder = true;
        if (boxEdge[i] || boxOf[i] !== p.insideBox) p.insideBox = -1;
        if (boxEdge[i]) p.edgeBox = boxOf[i];
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if ((!dx && !dy) || (!eight && dx && dy)) continue;
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const j = ny * W + nx;
            if (label[j] >= 0 || !joins(i, j)) continue;
            label[j] = id;
            stack.push(j);
          }
        }
      }
      const n = p.pixels.length;
      p.I = [p.I[0] / n, p.I[1] / n, p.I[2] / n];
      return id;
    };
    const takenIds = new Set<number>();
    for (let i = 0; i < N; i++) {
      if (seed[i] && label[i] < 0) takenIds.add(grow4(i, (_a, j) => !!seed[j], true));
    }
    for (let i = 0; i < N; i++) {
      if (label[i] >= 0) continue;
      const r0 = rgb[i * 3];
      const g0 = rgb[i * 3 + 1];
      const b0 = rgb[i * 3 + 2];
      grow4(i, (_a, j) => !seed[j] && d3(r0, g0, b0, rgb[j * 3], rgb[j * 3 + 1], rgb[j * 3 + 2]) <= PATCH_TOL, false);
    }
    const L0 = new Float32Array(N);
    for (let i = 0; i < N; i++) L0[i] = luma(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
    // a photo there? Judged where the person pointed: inside the boxes, or just around the clicked pieces
    const nearSeed = dilate(seed, W, H, 12);
    const photo =
      grainLevel(L0, W, H, (i) => (boxes.length ? boxOf[i] >= 0 : nearSeed[i] > 0) && !seed[i]) >= TEXTURED;

    // Inside a box: every patch that stands out from what surrounds the box.
    // Not the soft edge of something crossing the box's edge (the bottom of a
    // headline, a pipe): that edge is part of it. Over a photo, only marks
    // small next to the box (drops, specks), not stretches of the photo itself.
    if (boxes.length) {
      const crossing = new Int32Array(N).fill(-1);
      patches.forEach((p, id) => {
        if (p.edgeBox < 0) return;
        const bg = boxBg[p.edgeBox];
        if (d3(p.I[0], p.I[1], p.I[2], bg[0], bg[1], bg[2]) > 40) for (const i of p.pixels) crossing[i] = id;
      });
      const areaOf = boxes.map((b) => (b.x1 - b.x0) * (b.y1 - b.y0));
      patches.forEach((p, id) => {
        if (p.insideBox < 0 || p.pixels.length < 6) return;
        const bg = boxBg[p.insideBox];
        if (d3(p.I[0], p.I[1], p.I[2], bg[0], bg[1], bg[2]) <= 40) return;
        if (photo) {
          if (p.pixels.length > 0.015 * areaOf[p.insideBox]) return;
          // and it stands out from what's right around it, not just from the box's edge
          const around = behind(p, rgb, seed, W, H);
          if (!around || d3(p.I[0], p.I[1], p.I[2], around[0], around[1], around[2]) <= 60) return;
        }
        // a blend of something crossing the edge and the background, right next to it
        for (const i of p.pixels) {
          const x = i % W;
          const y = (i - x) / W;
          for (let dy = -2; dy <= 2; dy++) {
            for (let dx = -2; dx <= 2; dx++) {
              const nx = x + dx;
              const ny = y + dy;
              if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
              const c = crossing[ny * W + nx];
              if (c < 0) continue;
              const C = patches[c].I;
              const v = [C[0] - bg[0], C[1] - bg[1], C[2] - bg[2]];
              const u = [p.I[0] - bg[0], p.I[1] - bg[1], p.I[2] - bg[2]];
              const vv = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
              const beta = vv ? (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / vv : 0;
              const res = Math.hypot(u[0] - beta * v[0], u[1] - beta * v[1], u[2] - beta * v[2]);
              if (beta > 0.05 && beta < 1.05 && res < Math.max(20, 0.3 * Math.hypot(u[0], u[1], u[2]))) return;
            }
          }
        }
        takenIds.add(id);
      });
    }
    if (!takenIds.size) return null;

    // The rest of a see-through shape, where it runs onto another background.
    // Not over a photo (its grain makes chance matches everywhere), and a box
    // never takes anything outside it.
    const takenMask = new Uint8Array(N);
    for (const id of Array.from(takenIds)) for (const i of patches[id].pixels) takenMask[i] = 1;
    let skip = dilate(takenMask, W, H, 1);
    // how much of the background shows through, weighed by the size of each patch it was seen in
    let shareSum = 0;
    let shareWeight = 0;
    let takenCount = 0;
    for (let i = 0; i < N; i++) takenCount += takenMask[i];
    let wider = false;
    for (let changed = true; changed; ) {
      changed = false;
      const near = dilate(takenMask, W, H, NEAR);
      const candidates = new Set<number>();
      for (let i = 0; i < N; i++) if (near[i] && label[i] >= 0 && !takenIds.has(label[i])) candidates.add(label[i]);
      if (photo) break;
      for (const c of Array.from(candidates)) {
        const P = patches[c];
        if (!seedAbs.length && P.insideBox < 0) continue;
        // slivers along the edge are the soft edge, taken below
        if (P.pixels.length < Math.max(12, 0.02 * takenCount)) continue;
        const Bc = behind(P, rgb, skip, W, H, true);
        if (!Bc) continue;
        for (const q of Array.from(takenIds)) {
          const Q = patches[q];
          if (Q.pixels.length < 12 || blobGap(P, Q) > NEAR) continue;
          const Bq = behind(Q, rgb, skip, W, H, true);
          if (!Bq) continue;
          const k = overlayShare(P.I, Bc, Q.I, Bq);
          if (k === null) continue;
          takenIds.add(c);
          for (const i of P.pixels) takenMask[i] = 1;
          skip = dilate(takenMask, W, H, 1);
          takenCount += P.pixels.length;
          shareSum += k * P.pixels.length;
          shareWeight += P.pixels.length;
          if (P.atBorder) wider = true;
          changed = true;
          break;
        }
      }
    }
    if (wider && iter < 2) {
      // part of the shape runs out of the area looked at: look again, further out
      seedAbs = [];
      for (let i = 0; i < N; i++) {
        if (!takenMask[i]) continue;
        const x = i % W;
        const y = (i - x) / W;
        seedAbs.push((win.y0 + y) * IW + win.x0 + x);
      }
      grow *= 1.6;
      continue;
    }

    // How see-through it is, and its own colour (what's seen = opacity x colour + the rest x background)
    let opacity = 1;
    let F: RGB = [0, 0, 0];
    if (shareWeight && shareSum / shareWeight >= 0.1) {
      opacity = Math.max(0.05, 1 - shareSum / shareWeight);
      let n = 0;
      const acc = [0, 0, 0];
      for (const id of Array.from(takenIds)) {
        const P = patches[id];
        const Bp = behind(P, rgb, skip, W, H);
        if (!Bp) continue;
        for (let k = 0; k < 3; k++) acc[k] += ((P.I[k] - (1 - opacity) * Bp[k]) / opacity) * P.pixels.length;
        n += P.pixels.length;
      }
      if (n) F = acc.map((v) => Math.max(0, Math.min(255, v / n))) as RGB;
      else opacity = 1;
    }
    const seeThrough = opacity < 0.9;

    // A one-pixel seam between the shape's parts (where it crosses a background's
    // edge, say) is the shape too: no colour outside it can be seen from there
    {
      const grown = dilate(takenMask, W, H, 1);
      const gaps = new Uint8Array(N);
      for (let i = 0; i < N; i++) gaps[i] = grown[i] ? 0 : 1;
      const closed = dilate(gaps, W, H, 1);
      for (let i = 0; i < N; i++) if (!closed[i]) takenMask[i] = 1;
    }

    // What's right behind the shape's edge, from the pixels just outside it
    const L = new Float32Array(N);
    for (let i = 0; i < N; i++) L[i] = luma(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
    const around = dilate(takenMask, W, H, 3);
    const clearBorder = (mask: Uint8Array) => {
      for (let x = 0; x < W; x++) {
        mask[x] = 0;
        mask[(H - 1) * W + x] = 0;
      }
      for (let y = 0; y < H; y++) {
        mask[y * W] = 0;
        mask[y * W + W - 1] = 0;
      }
    };
    clearBorder(around);
    // the grain right around the shape (3-12 px out), not of the whole area looked at
    const ring = dilate(takenMask, W, H, 12);
    const noise = grainLevel(L, W, H, (i) => ring[i] > 0 && !around[i]);
    const sigma = Math.max(12, 3 * noise);
    const edgeBg = lineFill(rgb, around, W, H, sigma);

    // Its soft edge: pixels that are a mix of the shape and what's behind. Only
    // pixels well inside the shape count as all shape; the ones along its edge
    // (which a click can take as the same colour) and up to 3 px out are
    // measured, so a moved or lifted shape keeps its smooth edge.
    const inner = new Uint8Array(N);
    let innerCount = 0;
    let shapeCount = 0;
    for (let i = 0; i < N; i++) {
      if (!takenMask[i]) continue;
      shapeCount++;
      const x = i % W;
      const y = (i - x) / W;
      if (x > 0 && y > 0 && x < W - 1 && y < H - 1 && takenMask[i - 1] && takenMask[i + 1] && takenMask[i - W] && takenMask[i + W]) {
        inner[i] = 1;
        innerCount++;
      }
    }
    // a hairline shape has no inside: all of it is shape
    const core = innerCount >= 0.2 * shapeCount ? inner : takenMask;
    // How much of the shape is in pixel j, given the colour `full` it has where
    // it's all shape. What's behind j is looked for away from the shape (ox, oy
    // points out of it): the first colour that has levelled off, so a glow or
    // a point tapering to a hairline is walked past. Looking sideways would find
    // the glow itself, or a hairline's other half; it's only the fallback.
    // Of the colours found, the one that makes j the cleanest mix is behind it.
    // -1 when j isn't such a mix, or differs from what's behind by less than `minDiff`.
    const outside = dilate(takenMask, W, H, 1);
    // the shape's own colours are never what's behind it (a piece of it split off isn't background)
    const shapeColors = Array.from(takenIds).map((id) => patches[id].I);
    const looksLikeShape = (c: RGB) => shapeColors.some((s) => d3(c[0], c[1], c[2], s[0], s[1], s[2]) <= 25);
    const flat = Math.max(6, 3 * noise);
    const behindAlong = (x: number, y: number, dx: number, dy: number): { bg: RGB; levelled: boolean } | null => {
      let first = -1;
      for (let t = 1; t <= 40; t++) {
        const nx = x + dx * t;
        const ny = y + dy * t;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) break;
        const k = ny * W + nx;
        if (outside[k]) continue;
        if (first < 0) first = k;
        const mx = nx + dx;
        const my = ny + dy;
        const fx = nx + 3 * dx;
        const fy = ny + 3 * dy;
        if (mx < 0 || my < 0 || mx >= W || my >= H) break;
        const k1 = my * W + mx;
        const k3 = fx >= 0 && fy >= 0 && fx < W && fy < H ? fy * W + fx : k1;
        if (
          d3(rgb[k * 3], rgb[k * 3 + 1], rgb[k * 3 + 2], rgb[k1 * 3], rgb[k1 * 3 + 1], rgb[k1 * 3 + 2]) <= flat &&
          d3(rgb[k * 3], rgb[k * 3 + 1], rgb[k * 3 + 2], rgb[k3 * 3], rgb[k3 * 3 + 1], rgb[k3 * 3 + 2]) <= flat
        ) {
          const bg: RGB = [rgb[k * 3], rgb[k * 3 + 1], rgb[k * 3 + 2]];
          // a glow fades steadily into what's behind it; a photo's grain goes light, dark, light
          let prev = d3(rgb[(y * W + x) * 3], rgb[(y * W + x) * 3 + 1], rgb[(y * W + x) * 3 + 2], bg[0], bg[1], bg[2]);
          let steady = true;
          for (let u = 1; u < t && steady; u++) {
            const q = (y + dy * u) * W + (x + dx * u);
            const dq = d3(rgb[q * 3], rgb[q * 3 + 1], rgb[q * 3 + 2], bg[0], bg[1], bg[2]);
            if (dq > prev + flat) steady = false;
            prev = Math.min(prev, dq);
          }
          return { bg, levelled: steady };
        }
      }
      // never levels off (a photo): what's right next to the shape
      return first >= 0 ? { bg: [rgb[first * 3], rgb[first * 3 + 1], rgb[first * 3 + 2]], levelled: false } : null;
    };
    const shareAt = (j: number, full: (bg: RGB) => RGB, ox: number, oy: number, minDiff: number): number => {
      const x = j % W;
      const y = (j - x) / W;
      let shapeAround = 0;
      const found: { bg: RGB; out: boolean }[] = [];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          for (let t = 1; t <= 2; t++) {
            const nx = x + dx * t;
            const ny = y + dy * t;
            if (nx >= 0 && ny >= 0 && nx < W && ny < H && takenMask[ny * W + nx]) {
              shapeAround++;
              break;
            }
          }
          const b = behindAlong(x, y, dx, dy);
          // past the soft edge (a glow), only a background that levels off out there counts:
          // in a photo's grain, every pixel would look like a little of the shape.
          // And never j's own colour: that's a look along a glow's band or along
          // some other edge, which would make j read as "none of the shape"
          if (
            b &&
            !looksLikeShape(b.bg) &&
            (b.levelled || !minDiff) &&
            d3(b.bg[0], b.bg[1], b.bg[2], rgb[j * 3], rgb[j * 3 + 1], rgb[j * 3 + 2]) > 10
          ) {
            found.push({ bg: b.bg, out: dx * ox + dy * oy > 0 });
          }
        }
      }
      // Most directions see the real background; one running along a glow sees the glow
      // itself (j's own colour, which would read as "no shape here"): go with the colour
      // the most directions agree on, looking out from the shape first
      for (const outward of [true, false]) {
        const groups: { c: RGB; n: number }[] = [];
        for (const { bg, out } of found) {
          if (out !== outward) continue;
          const g = groups.find((q) => d3(q.c[0], q.c[1], q.c[2], bg[0], bg[1], bg[2]) <= 20);
          if (g) {
            g.c = [(g.c[0] * g.n + bg[0]) / (g.n + 1), (g.c[1] * g.n + bg[1]) / (g.n + 1), (g.c[2] * g.n + bg[2]) / (g.n + 1)];
            g.n++;
          } else groups.push({ c: bg, n: 1 });
        }
        groups.sort((a, b) => b.n - a.n);
        for (const { c: bg } of groups) {
          const f = full(bg);
          const v = [f[0] - bg[0], f[1] - bg[1], f[2] - bg[2]];
          const vv = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
          if (vv < 400) continue;
          const u = [rgb[j * 3] - bg[0], rgb[j * 3 + 1] - bg[1], rgb[j * 3 + 2] - bg[2]];
          const off = Math.hypot(u[0], u[1], u[2]);
          const beta = (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / vv;
          const res = Math.hypot(u[0] - beta * v[0], u[1] - beta * v[1], u[2] - beta * v[2]);
          if (beta >= -0.05 && beta <= 1.1 && off >= minDiff && res <= Math.max(12, 0.25 * off)) {
            return Math.max(0, Math.min(1, beta));
          }
        }
      }
      // a seam inside the shape, too thick to have been closed: no background in reach
      return shapeAround >= 6 ? 1 : -1;
    };
    const share = new Float32Array(N);
    const src = new Int32Array(N).fill(-1);
    const tries = new Uint8Array(N);
    let frontier: number[] = [];
    for (let i = 0; i < N; i++) {
      if (!core[i]) continue;
      share[i] = 1;
      src[i] = i;
      frontier.push(i);
    }
    // 4 px out for the soft edge; then on (up to 40 px) only through pixels that
    // clearly stand apart from what's behind them: a glow, a point tapering to a
    // hairline. Not over a photo: there its grain can't be told from a faint glow.
    const glowDiff = Math.max(5, 2.5 * noise);
    const steps = noise < TEXTURED ? 40 : 4;
    for (let step = 0; step < steps && frontier.length; step++) {
      const next: number[] = [];
      for (const i of frontier) {
        const x = i % W;
        const y = (i - x) / W;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx;
            const ny = y + dy;
            if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const j = ny * W + nx;
            // a pixel turned down from one side gets another look from a couple of others
            if (share[j] > 0 || tries[j] >= 3) continue;
            tries[j]++;
            const s0 = src[i];
            const ox = nx - (s0 % W);
            const oy = ny - Math.floor(s0 / W);
            const minDiff = step < 4 ? 0 : glowDiff;
            let beta = seeThrough
              ? shareAt(
                  j,
                  (bg) => [bg[0] + opacity * (F[0] - bg[0]), bg[1] + opacity * (F[1] - bg[1]), bg[2] + opacity * (F[2] - bg[2])],
                  ox,
                  oy,
                  minDiff,
                )
              : shareAt(j, () => [rgb[s0 * 3], rgb[s0 * 3 + 1], rgb[s0 * 3 + 2]], ox, oy, minDiff);
            // the shape's own edge stays the shape's even when it isn't a plain mix
            if (beta < 0 && takenMask[j]) beta = 1;
            if (beta < 0.03) continue;
            // a glow, or a point tapering to a hairline, keeps fading going out; a faint
            // halo along some other edge (a letter's) stays the same all along
            if (step >= 4 && !takenMask[j] && beta > share[i] - 0.005) continue;
            share[j] = beta;
            src[j] = src[i];
            next.push(j);
          }
        }
      }
      frontier = next;
    }

    // Paint it out. A see-through shape is lifted off what's behind it exactly;
    // a solid one is filled in from what's around it, along straight lines.
    const cut = new Uint8Array(N);
    for (let i = 0; i < N; i++) if (share[i] > 0) cut[i] = 1;
    let fill: Float32Array;
    let grain: Float32Array | null = null;
    if (seeThrough) {
      fill = rgb.slice();
      for (let i = 0; i < N; i++) {
        if (!cut[i]) continue;
        const a = opacity * share[i];
        for (let k = 0; k < 3; k++) {
          fill[i * 3 + k] = a < 0.97 ? (rgb[i * 3 + k] - a * F[k]) / (1 - a) : edgeBg[i * 3 + k];
        }
      }
    } else if (noise >= TEXTURED) {
      // over a photo: copy its texture across, from a wider area around
      const grown = dilate(cut, W, H, 2);
      clearBorder(grown);
      let cx0 = W;
      let cy0 = H;
      let cx1 = 0;
      let cy1 = 0;
      for (let i = 0; i < N; i++) {
        cut[i] = grown[i];
        if (!cut[i]) continue;
        const x = i % W;
        const y = (i - x) / W;
        cx0 = Math.min(cx0, x);
        cy0 = Math.min(cy0, y);
        cx1 = Math.max(cx1, x + 1);
        cy1 = Math.max(cy1, y + 1);
      }
      const pad = Math.max(40, Math.round(1.5 * Math.max(cx1 - cx0, cy1 - cy0)));
      const wide = clampRect(
        { x0: win.x0 + cx0 - pad, y0: win.y0 + cy0 - pad, x1: win.x0 + cx1 + pad, y1: win.y0 + cy1 + pad },
        IW,
        IH,
      );
      const WW = wide.x1 - wide.x0;
      const HW = wide.y1 - wide.y0;
      const rgbW = new Float32Array(WW * HW * 3);
      const holeW = new Uint8Array(WW * HW);
      for (let y = 0; y < HW; y++) {
        for (let x = 0; x < WW; x++) {
          const o = ((wide.y0 + y) * IW + wide.x0 + x) * 4;
          const i = y * WW + x;
          rgbW[i * 3] = d[o];
          rgbW[i * 3 + 1] = d[o + 1];
          rgbW[i * 3 + 2] = d[o + 2];
          const lx = wide.x0 + x - win.x0;
          const ly = wide.y0 + y - win.y0;
          if (lx >= 0 && ly >= 0 && lx < W && ly < H && cut[ly * W + lx]) holeW[i] = 1;
        }
      }
      // The colour comes from the smooth fill along lines; only the fine grain
      // (what's left after a 7x7 blur) comes from the copied patches, so a
      // dark or odd-coloured patch copied in can't leave a blotch
      const smooth = lineFill(rgbW, holeW, WW, HW, sigma);
      const copied = patchFill(rgbW, holeW, WW, HW, win.x0 * 73856093 + win.y0 * 19349663, smooth);
      const grainOf = (k: number) => {
        const ch = new Float32Array(WW * HW);
        for (let i = 0; i < WW * HW; i++) ch[i] = copied[i * 3 + k];
        return boxBlur1(ch, WW, HW, 3);
      };
      const blurred = [grainOf(0), grainOf(1), grainOf(2)];
      fill = rgb.slice();
      for (let i = 0; i < N; i++) {
        if (!cut[i]) continue;
        const x = i % W;
        const y = (i - x) / W;
        const j = (win.y0 + y - wide.y0) * WW + (win.x0 + x - wide.x0);
        // no more grain than the photo has (a seam between copied pieces isn't grain)
        const cap = 3 * noise;
        for (let k = 0; k < 3; k++) {
          fill[i * 3 + k] = smooth[j * 3 + k] + Math.max(-cap, Math.min(cap, copied[j * 3 + k] - blurred[k][j]));
        }
      }
    } else {
      const grown = dilate(cut, W, H, 2);
      clearBorder(grown);
      for (let i = 0; i < N; i++) cut[i] = grown[i];
      fill = lineFill(rgb, cut, W, H, sigma);
      if (noise >= 1) {
        const rand = rng(win.x0 * 73856093 + win.y0 * 19349663 + W * 83492791);
        let g = new Float32Array(N);
        for (let i = 0; i < N; i++) g[i] = rand() + rand() + rand() + rand() - 2;
        g = boxBlur1(g, W, H, 1);
        const measured = grainLevel(g, W, H, () => true);
        if (measured > 0) {
          for (let i = 0; i < N; i++) g[i] *= noise / measured;
          grain = g;
        }
      }
    }

    let x0 = W;
    let y0 = H;
    let x1 = 0;
    let y1 = 0;
    for (let i = 0; i < N; i++) {
      if (!cut[i]) continue;
      const x = i % W;
      const y = (i - x) / W;
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (x + 1 > x1) x1 = x + 1;
      if (y + 1 > y1) y1 = y + 1;
    }
    if (x1 <= x0 || y1 <= y0) return null;
    const BW = x1 - x0;
    const BH = y1 - y0;
    const patch = new Uint8ClampedArray(BW * BH * 4);
    const cutout = new Uint8ClampedArray(BW * BH * 4);
    const mask = new Uint8Array(BW * BH);
    for (let y = 0; y < BH; y++) {
      for (let x = 0; x < BW; x++) {
        const i = (y0 + y) * W + (x0 + x);
        const o = (y * BW + x) * 4;
        if (cut[i]) {
          const n = grain ? grain[i] : 0;
          patch[o] = fill[i * 3] + n;
          patch[o + 1] = fill[i * 3 + 1] + n;
          patch[o + 2] = fill[i * 3 + 2] + n;
          patch[o + 3] = 255;
        }
        const a = share[i] * opacity;
        if (a > 0.02) {
          mask[y * BW + x] = 1;
          for (let k = 0; k < 3; k++) {
            // the shape's own colour: what, at this strength over what's behind, makes the colour seen
            cutout[o + k] = seeThrough ? F[k] : share[i] >= 1 ? rgb[i * 3 + k] : rgb[src[i] * 3 + k];
          }
          cutout[o + 3] = Math.round(a * 255);
        }
      }
    }
    return {
      box: { x0: win.x0 + x0, y0: win.y0 + y0, x1: win.x0 + x1, y1: win.y0 + y1 },
      patch,
      cutout,
      mask,
      opacity,
    };
  }
}
