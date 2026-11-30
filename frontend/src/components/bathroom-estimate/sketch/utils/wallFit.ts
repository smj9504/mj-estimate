/**
 * Fixtures and the walls:
 * - What stands on the floor (a tub, shower, vanity or toilet) stays inside
 *   the walls. Moved near one it meets it, and it never goes past one:
 *   moved, turned, or made bigger. A freestanding tub isn't drawn to them.
 * - What's set in a wall or hung on one (a door, opening, window, mirror,
 *   wall light, wall cabinet or niche) is always on a wall: turned to it, and
 *   slid along it between its corners.
 * Ceiling lights and soffits go anywhere.
 *
 * A wall's line on the plan is its face. A stretch of a room's outline with
 * no wall drawn on it counts as a wall, but for a room within a room (that
 * side is open).
 */

import type {
  BEDimensions, BEFixture, BEPoint, BERoom, BESketchData, BEWall,
} from '../../../../types/bathroomSketch';
import { isWallLight } from '../../fixtureRows';
import { clipPolygon } from './beGeometry';
import { pointInPolygon, pointInside, wallFaces } from './beRoomDetect';

/** Closer to a wall than this when let go, it goes to the wall (inches) */
const PULL_IN = 6;
/** A side dragged by its handle: closer than this, it goes to the wall */
const HANDLE_PULL_IN = 3;
/** A wall measured this much short of a fixture's size still takes it: a 60" tub between walls drawn 59 3/4" apart */
const SLACK_IN = 0.25;
/** Hung things keep to their wall until another is this much nearer */
const STAY_IN = 6;
const MIN_STANDS_IN = 12;
const MIN_HUNG_IN = 4;

const EPS = 0.05; // px
/** A wall this far (px) off a line is along it; so is a gap this long between walls in line */
const ALONG_PX = 8;

interface Line { a: BEPoint; b: BEPoint }

/** One side of a straight run of wall, between its corners (and any wall that meets it there) */
interface Face {
  a: BEPoint;
  /** Unit, along it from `a` */
  u: BEPoint;
  /** Unit, away from the wall on this side */
  n: BEPoint;
  len: number;
}

export interface WallPlan {
  ppf: number;
  walls: BEWall[];
  lines: Line[];
  /** Every area the walls or a room's outline close, smallest first */
  areas: BEPoint[][];
  /** Where things hang: each side broken where a wall meets it on that side */
  faces: Face[];
  /** Where doors and windows go: broken where a wall meets it on either side */
  through: Face[];
}

export type FitKind = 'stands' | 'hung' | null;

/** How a fixture keeps to the walls; null when it doesn't (ceiling lights, soffits) */
export function fitKind(f: Pick<BEFixture, 'type' | 'properties'>): FitKind {
  switch (f.type) {
    case 'bathtub': case 'shower': case 'vanity': case 'toilet':
      return 'stands';
    case 'door': case 'window': case 'mirror': case 'cabinet': case 'niche':
      return 'hung';
    case 'light':
      return isWallLight(f.properties?.lightType) ? 'hung' : null;
    default:
      return null;
  }
}

/** How a fixture's change came about: what it's drawn to and kept from follows */
export type FitBy =
  /** Dragged: meets a wall it's near */
  | 'drag'
  /** By a handle: the sides that moved stop at the walls */
  | 'handles'
  /** By the arrow keys: kept inside the walls, but free to stand off one */
  | 'nudge';

// ── Points ──

const dot = (p: BEPoint, q: BEPoint) => p.x * q.x + p.y * q.y;
const sub = (p: BEPoint, q: BEPoint): BEPoint => ({ x: p.x - q.x, y: p.y - q.y });
const at = (p: BEPoint, u: BEPoint, k: number): BEPoint => ({ x: p.x + u.x * k, y: p.y + u.y * k });
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const hundredth = (v: number) => Math.round(v * 100) / 100;

/** Degrees in 0–360 */
const degrees = (deg: number) => {
  const d = Math.round((((deg % 360) + 360) % 360) * 1000) / 1000;
  return d === 360 ? 0 : d;
};
/** How far apart two directions are, 0–180 degrees */
const apart = (a: number, b: number) => {
  const d = degrees(a - b);
  return Math.min(d, 360 - d);
};

/** Into a fixture's own directions (its right, its front) and back; turns about the plan's origin */
const frame = (rotation: number) => {
  const rad = ((rotation || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    into: (p: BEPoint): BEPoint => ({ x: p.x * cos + p.y * sin, y: -p.x * sin + p.y * cos }),
    back: (p: BEPoint): BEPoint => ({ x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos }),
  };
};

// ── The walls ──

/** Where a room's outline has no wall along it */
function bareEdges(room: BERoom, walls: BEWall[]): Line[] {
  const bare: Line[] = [];
  room.boundary.forEach((p, i) => {
    const q = room.boundary[(i + 1) % room.boundary.length];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    if (len < 1) return;
    const u = { x: (q.x - p.x) / len, y: (q.y - p.y) / len };
    const n = { x: -u.y, y: u.x };
    const covered = walls
      .filter((w) => [w.start, w.end].every((e) => Math.abs(dot(sub(e, p), n)) <= ALONG_PX))
      .map((w) => [dot(sub(w.start, p), u), dot(sub(w.end, p), u)].sort((s, t) => s - t))
      .sort((s, t) => s[0] - t[0]);
    let from = 0;
    for (const [s, e] of [...covered, [len, len]]) {
      if (Math.min(s, len) - from > ALONG_PX) bare.push({ a: at(p, u, from), b: at(p, u, Math.min(s, len)) });
      from = Math.max(from, e);
    }
  });
  return bare;
}

/** Straight runs of wall, pieces in line end to end as one, each side of each broken where walls meet it */
function facesOf(lines: Line[], eitherSide: boolean): Face[] {
  const groups: { a: BEPoint; u: BEPoint; n: BEPoint; spans: number[][] }[] = [];
  const longFirst = [...lines].sort((p, q) => Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y) - Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y));
  for (const l of longFirst) {
    const len = Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y);
    const own = groups.find((g) => [l.a, l.b].every((e) => Math.abs(dot(sub(e, g.a), g.n)) <= 1)
      && Math.abs(dot(sub(l.b, l.a), g.u)) > len * 0.99);
    const g = own ?? (() => {
      const u = { x: (l.b.x - l.a.x) / len, y: (l.b.y - l.a.y) / len };
      const made = { a: l.a, u, n: { x: -u.y, y: u.x }, spans: [] as number[][] };
      groups.push(made);
      return made;
    })();
    g.spans.push([dot(sub(l.a, g.a), g.u), dot(sub(l.b, g.a), g.u)].sort((s, t) => s - t));
  }

  const faces: Face[] = [];
  for (const g of groups) {
    const runs: number[][] = [];
    for (const s of [...g.spans].sort((p, q) => p[0] - q[0])) {
      const last = runs[runs.length - 1];
      if (last && s[0] <= last[1] + ALONG_PX) last[1] = Math.max(last[1], s[1]);
      else runs.push([...s]);
    }
    // Where another wall meets this line, and on which side it runs off
    const meets: { t: number; left: boolean; right: boolean }[] = [];
    for (const l of lines) {
      const s0 = dot(sub(l.a, g.a), g.n);
      const s1 = dot(sub(l.b, g.a), g.n);
      if (Math.max(Math.abs(s0), Math.abs(s1)) <= 2) continue;
      if (s0 * s1 > 0 && Math.min(Math.abs(s0), Math.abs(s1)) > 2) continue;
      const t0 = dot(sub(l.a, g.a), g.u);
      const t1 = dot(sub(l.b, g.a), g.u);
      const k = Math.abs(s1 - s0) < 1e-6 ? 0 : clamp(-s0 / (s1 - s0), 0, 1);
      meets.push({ t: t0 + (t1 - t0) * k, left: Math.max(s0, s1) > 2, right: Math.min(s0, s1) < -2 });
    }
    for (const [lo, hi] of runs) {
      for (const side of [1, -1]) {
        const cuts = meets
          .filter((m) => m.t > lo + 2 && m.t < hi - 2 && (eitherSide || (side > 0 ? m.left : m.right)))
          .map((m) => m.t)
          .sort((p, q) => p - q);
        let from = lo;
        for (const to of [...cuts, hi]) {
          if (to - from > 2) {
            faces.push({ a: at(g.a, g.u, from), u: g.u, n: side > 0 ? g.n : { x: -g.n.x, y: -g.n.y }, len: to - from });
          }
          from = to;
        }
      }
    }
  }
  return faces;
}

function areaPx2(poly: BEPoint[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const j = (i + 1) % poly.length;
    s += poly[i].x * poly[j].y - poly[j].x * poly[i].y;
  }
  return Math.abs(s) / 2;
}

const plans = new WeakMap<BEWall[], WallPlan & { rooms: BERoom[] }>();

/** The sketch's walls, read once for each set of walls and rooms */
export function wallPlan(d: Pick<BESketchData, 'walls' | 'rooms' | 'settings'>): WallPlan {
  const ppf = d.settings.pixelsPerFoot;
  const known = plans.get(d.walls);
  if (known && known.rooms === d.rooms && known.ppf === ppf) return known;
  const outlined = d.rooms.filter((r) => r.boundary.length >= 3);
  const lines = [
    ...d.walls.map((w) => ({ a: w.start, b: w.end })),
    ...outlined.filter((r) => !r.parentRoomId).flatMap((r) => bareEdges(r, d.walls)),
  ].filter((l) => Math.hypot(l.b.x - l.a.x, l.b.y - l.a.y) >= 1);
  const areas = [...outlined.map((r) => r.boundary), ...wallFaces(d.walls).map((f) => f.boundary)]
    .sort((p, q) => areaPx2(p) - areaPx2(q));
  const plan = {
    ppf, walls: d.walls, rooms: d.rooms, lines, areas,
    faces: facesOf(lines, false), through: facesOf(lines, true),
  };
  plans.set(d.walls, plan);
  return plan;
}

/** The smallest closed area a point is in, or -1 */
const areaAt = (plan: WallPlan, p: BEPoint) => plan.areas.findIndex((poly) => pointInPolygon(p, poly));

// ── What stands on the floor: a box, in its own directions ──

interface Box { x0: number; x1: number; y0: number; y1: number }

const middle = (b: Box): BEPoint => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });
const boxAt = (c: BEPoint, w: number, h: number): Box => ({ x0: c.x - w / 2, x1: c.x + w / 2, y0: c.y - h / 2, y1: c.y + h / 2 });

/** The part of a line in a box (its ends), or null */
function partIn({ a, b }: Line, box: Box): Line | null {
  let t0 = 0;
  let t1 = 1;
  const d = sub(b, a);
  for (const [p, q] of [[-d.x, a.x - box.x0], [d.x, box.x1 - a.x], [-d.y, a.y - box.y0], [d.y, box.y1 - a.y]]) {
    if (Math.abs(p) < 1e-9) {
      if (q < 0) return null;
    } else if (p < 0) t0 = Math.max(t0, q / p);
    else t1 = Math.min(t1, q / p);
  }
  return t1 - t0 > 1e-6 ? { a: at(a, d, t0), b: at(a, d, t1) } : null;
}

/** No wall runs through the box, give or take `give` px at its edges */
function isClear(lines: Line[], box: Box, give = EPS): boolean {
  const inner = { x0: box.x0 + give, x1: box.x1 - give, y0: box.y0 + give, y1: box.y1 - give };
  if (inner.x1 <= inner.x0 || inner.y1 <= inner.y0) return true;
  return !lines.some((l) => partIn(l, inner));
}

type Side = 'west' | 'east' | 'north' | 'south';

/** How far out a side of the box can go before a wall: its place there, ±Infinity with none */
function reach(lines: Line[], box: Box, side: Side, give: number): number {
  const level = side === 'west' || side === 'east';
  const out = side === 'east' || side === 'south' ? 1 : -1;
  const from = side === 'west' ? box.x0 : side === 'east' ? box.x1 : side === 'north' ? box.y0 : box.y1;
  const strip: Box = level
    ? { x0: -Infinity, x1: Infinity, y0: box.y0 + EPS, y1: box.y1 - EPS }
    : { x0: box.x0 + EPS, x1: box.x1 - EPS, y0: -Infinity, y1: Infinity };
  let best = Infinity;
  for (const l of lines) {
    const part = partIn(l, strip);
    if (!part) continue;
    const ends = [part.a, part.b].map((p) => (level ? p.x : p.y) * out);
    const near = Math.min(...ends);
    if (near >= from * out - give - EPS && near < best) best = near;
  }
  return best * out;
}

/** `size` of the room between lo and hi, as near `mid` as it can be; over it by no more than `slack`, all of `size` */
function window1(lo: number, hi: number, size: number, mid: number, slack: number): [number, number] {
  const room = hi - lo;
  if (size > room && size - room <= slack) return [(lo + hi - size) / 2, (lo + hi + size) / 2];
  const s = Math.min(size, room);
  const start = clamp(mid - s / 2, lo, hi - s);
  return [start, start + s];
}

/**
 * The nearest place to `c` (the box's middle) where no wall runs through the
 * box, in `area` when it's given. Every such place nearest another is against
 * a wall or two: the lines its middle runs along when it's against each wall,
 * and where they cross, are all there is to try.
 */
function nearestClear(
  plan: WallPlan, lines: Line[], c: BEPoint, w: number, h: number,
  back: (p: BEPoint) => BEPoint, area: number, give: number,
): BEPoint | null {
  const ok = (p: BEPoint) => isClear(lines, boxAt(p, w, h), give) && (area < 0 || areaAt(plan, back(p)) === area);
  if (ok(c)) return c;
  // A hair inside the give, so a place against a wall reads as clear
  const hw = Math.max(0, w / 2 - (give - EPS));
  const hh = Math.max(0, h / 2 - (give - EPS));
  const rails = new Map<string, { n: BEPoint; k: number }>();
  const rail = (n: BEPoint, k: number) => rails.set(`${n.x.toFixed(5)},${n.y.toFixed(5)},${k.toFixed(2)}`, { n, k });
  for (const { a, b } of lines) {
    rail({ x: 1, y: 0 }, Math.min(a.x, b.x) - hw);
    rail({ x: 1, y: 0 }, Math.max(a.x, b.x) + hw);
    rail({ x: 0, y: 1 }, Math.min(a.y, b.y) - hh);
    rail({ x: 0, y: 1 }, Math.max(a.y, b.y) + hh);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const n = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
    if (Math.min(Math.abs(n.x), Math.abs(n.y)) > 1e-4) {
      const off = Math.abs(n.x) * hw + Math.abs(n.y) * hh;
      rail(n, dot(n, a) - off);
      rail(n, dot(n, a) + off);
    }
  }
  let best: BEPoint | null = null;
  let bestD = Infinity;
  const tryAt = (p: BEPoint) => {
    const d = Math.hypot(p.x - c.x, p.y - c.y);
    if (d < bestD - 1e-9 && ok(p)) {
      best = p;
      bestD = d;
    }
  };
  const all = Array.from(rails.values());
  for (const r of all) tryAt(at(c, r.n, r.k - dot(r.n, c)));
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const p = all[i];
      const q = all[j];
      const det = p.n.x * q.n.y - p.n.y * q.n.x;
      if (Math.abs(det) < 1e-6) continue;
      tryAt({ x: (p.k * q.n.y - q.k * p.n.y) / det, y: (p.n.x * q.k - q.n.x * p.k) / det });
    }
  }
  return best;
}

/** The sides of it that go to a wall it's near */
function pulledSides(f: BEFixture): Side[] {
  if (f.type === 'bathtub' && f.properties.bathtubSubType === 'freestanding') return [];
  if (f.type === 'toilet') return ['north'];
  return ['north', 'south', 'west', 'east'];
}

/** A fixture's box and the walls, in its own directions */
function boxed(plan: WallPlan, f: BEFixture) {
  const { into, back } = frame(f.rotation);
  const k = plan.ppf / 12;
  const w = f.dimensions.width * k;
  const h = f.dimensions.height * k;
  return {
    into,
    back,
    w,
    h,
    c: into(f.position),
    box: boxAt(into(f.position), w, h),
    lines: plan.lines.map((l) => ({ a: into(l.a), b: into(l.b) })),
    /** The fixture on this box, its size as it was where the box's is */
    on: (b: Box): BEFixture => {
      const size = (px: number, was: number) => (Math.abs(px / k - was) < 0.01 ? was : hundredth(px / k));
      return {
        ...f,
        position: back(middle(b)),
        dimensions: { width: size(b.x1 - b.x0, f.dimensions.width), height: size(b.y1 - b.y0, f.dimensions.height) },
      };
    },
  };
}

/** Moved up to the walls it's near: front to back, then side to side */
function pulled(plan: WallPlan, f: BEFixture): BEFixture {
  const { lines, back, box: start, on } = boxed(plan, f);
  const sides = pulledSides(f);
  const within = (PULL_IN / 12) * plan.ppf;
  const give = (SLACK_IN / 12) * plan.ppf;
  let box = start;
  const gap = (side: Side) => {
    if (!sides.includes(side)) return Infinity;
    const to = reach(lines, box, side, give);
    const from = side === 'west' ? box.x0 : side === 'east' ? box.x1 : side === 'north' ? box.y0 : box.y1;
    return Math.max(0, side === 'west' || side === 'north' ? from - to : to - from);
  };
  for (const [lo, hi] of [['north', 'south'], ['west', 'east']] as [Side, Side][]) {
    const before = gap(lo);
    const after = gap(hi);
    const d = Math.min(before, after);
    // Nearer than a hundredth of a px is there already
    if (d > within || d < 0.01) continue;
    const by = before <= after ? -d : d;
    const moved = lo === 'north'
      ? { ...box, y0: box.y0 + by, y1: box.y1 + by }
      : { ...box, x0: box.x0 + by, x1: box.x1 + by };
    if (isClear(lines, moved, give + EPS)
      && areaAt(plan, back(middle(moved))) === areaAt(plan, back(middle(box)))) box = moved;
  }
  return box === start ? f : on(box);
}

/**
 * Too big for where it is: as much of it as the walls there leave, out from
 * its middle. A toilet, which only comes at its size, is left as it is.
 */
function squeezed(plan: WallPlan, f: BEFixture): BEFixture {
  if (f.type === 'toilet') return f;
  const { lines, c, w, h, on } = boxed(plan, f);
  const slack = (SLACK_IN / 6) * plan.ppf;
  const dot1 = boxAt(c, 0.5, 0.5);
  if (!isClear(lines, dot1, 0)) return f;
  const wide = (b: Box): Box => {
    const [x0, x1] = window1(reach(lines, b, 'west', 0), reach(lines, b, 'east', 0), w, c.x, slack);
    return { ...b, x0, x1 };
  };
  const deep = (b: Box): Box => {
    const [y0, y1] = window1(reach(lines, b, 'north', 0), reach(lines, b, 'south', 0), h, c.y, slack);
    return { ...b, y0, y1 };
  };
  const size = (b: Box) => (b.x1 - b.x0) * (b.y1 - b.y0);
  const [first, second] = [deep(wide(dot1)), wide(deep(dot1))];
  const best = size(second) > size(first) + 1 ? second : first;
  const min = (MIN_STANDS_IN / 12) * plan.ppf;
  return best.x1 - best.x0 < min || best.y1 - best.y0 < min ? f : on(best);
}

/** The nearest place inside the walls at its size: in the first of `areas` with room for it */
function cleared(plan: WallPlan, f: BEFixture, areas: number[]): BEFixture | null {
  const { lines, c, w, h, back } = boxed(plan, f);
  for (const area of areas) {
    for (const give of [EPS, (SLACK_IN / 12) * plan.ppf]) {
      const p = nearestClear(plan, lines, c, w, h, back, area, give);
      if (p) return p === c ? f : { ...f, position: back(p) };
    }
  }
  return null;
}

function movedStands(plan: WallPlan, before: BEFixture, after: BEFixture, pull: boolean): BEFixture {
  // Over another room, into it if it fits there; out of every room, it stays in its own
  const areas = Array.from(new Set([areaAt(plan, after.position), areaAt(plan, before.position)])).filter((i) => i >= 0);
  const placed = cleared(plan, after, areas.length ? areas : [-1]);
  if (placed) return pull ? pulled(plan, placed) : placed;
  // It's bigger than the room it's in: as much of it as fits
  return squeezed(plan, areaAt(plan, after.position) < 0 ? { ...after, position: before.position } : after);
}

/**
 * Turned: by quarter turns, still against the walls it was against (its back's
 * and its left's first), else about its middle; moved off the walls if it has
 * to be. Null with no room to turn.
 */
function turnedStands(plan: WallPlan, before: BEFixture, after: BEFixture): BEFixture | null {
  const quarters = degrees(after.rotation - before.rotation) / 90;
  let to = after;
  if (pulledSides(after).length && Number.isInteger(quarters)) {
    const { lines, box, back, c } = boxed(plan, before);
    const give = (SLACK_IN / 12) * plan.ppf + EPS;
    const on = (side: Side, from: number) => Math.abs(reach(lines, box, side, give) - from) <= give;
    // Its new width and depth, the way it was turned
    const k = plan.ppf / 12;
    const { width, height } = after.dimensions;
    const [w, h] = quarters % 2 ? [height * k, width * k] : [width * k, height * k];
    const turned = back({
      x: on('west', box.x0) ? box.x0 + w / 2 : on('east', box.x1) ? box.x1 - w / 2 : c.x,
      y: on('north', box.y0) ? box.y0 + h / 2 : on('south', box.y1) ? box.y1 - h / 2 : c.y,
    });
    to = { ...after, position: turned };
  }
  const placed = cleared(plan, to, [areaAt(plan, before.position)]);
  return placed && pulled(plan, placed);
}

/**
 * Given a size: sides against a wall stay there (its back, and its left,
 * first), and it grows away from them, up to the walls on the other side.
 */
function resizedStands(plan: WallPlan, before: BEFixture, after: BEFixture): BEFixture {
  const { lines, box: start, on } = boxed(plan, before);
  const give = (SLACK_IN / 12) * plan.ppf;
  if (!isClear(lines, start, give + EPS)) return movedStands(plan, before, after, false);
  const k = plan.ppf / 12;
  let box = start;
  const span = (lo: Side, hi: Side, from: number, to: number, size: number): [number, number] => {
    const min = Math.min(from, reach(lines, box, lo, give));
    const max = Math.max(to, reach(lines, box, hi, give));
    const onLo = from - min <= give + EPS;
    const onHi = max - to <= give + EPS;
    const mid = onLo ? from + size / 2 : onHi ? to - size / 2 : (from + to) / 2;
    return window1(min, max, size, mid, 2 * give);
  };
  const width = () => {
    const [x0, x1] = span('west', 'east', box.x0, box.x1, after.dimensions.width * k);
    box = { ...box, x0, x1 };
  };
  const depth = () => {
    const [y0, y1] = span('north', 'south', box.y0, box.y1, after.dimensions.height * k);
    box = { ...box, y0, y1 };
  };
  // What gets smaller first, so the other has the room it leaves
  if (after.dimensions.height < before.dimensions.height) { depth(); width(); } else { width(); depth(); }
  return { ...on(box), ...without(after) };
}

/** A fixture but for its place and size */
const without = ({ position: _p, dimensions: _d, ...rest }: BEFixture) => rest;

/** Sides moved by their handles: each stops at the first wall, or meets one it's left near */
function pulledByHandles(plan: WallPlan, before: BEFixture, after: BEFixture): BEFixture {
  const { lines, into, box: was, on } = boxed(plan, before);
  const k = plan.ppf / 12;
  const give = SLACK_IN * k;
  const min = MIN_STANDS_IN * k;
  const want = boxAt(into(after.position), after.dimensions.width * k, after.dimensions.height * k);
  const core: Box = {
    x0: Math.max(was.x0, want.x0), x1: Math.min(was.x1, want.x1), y0: Math.max(was.y0, want.y0), y1: Math.min(was.y1, want.y1),
  };
  if (core.x1 - core.x0 < 1 || core.y1 - core.y0 < 1 || !isClear(lines, core, give + EPS)) {
    return movedStands(plan, before, after, false);
  }
  let box = core;
  const near = pulledSides(after).length ? HANDLE_PULL_IN * k : 0;
  /** One direction: its low and high side, then to the inch when neither is at a wall */
  const span = (lo: Side, hi: Side, wasSpan: number[], wantSpan: number[], coreSpan: number[]): [number, number] => {
    const limits = [Math.min(coreSpan[0], reach(lines, box, lo, give)), Math.max(coreSpan[1], reach(lines, box, hi, give))];
    const moved = [0, 1].map((i) => Math.abs(wantSpan[i] - wasSpan[i]) > 0.5);
    const onWall = [0, 1].map((i) => moved[i]
      && (Math.abs(limits[i] - wantSpan[i]) <= near || (i === 0 ? wantSpan[0] < limits[0] : wantSpan[1] > limits[1])));
    const out = [0, 1].map((i) => (!moved[i] ? wasSpan[i] : onWall[i] ? limits[i] : wantSpan[i]));
    const size = Math.max(min, Math.round((out[1] - out[0]) / k) * k);
    if (moved[0] && !onWall[0]) out[0] = Math.max(limits[0], out[1] - size);
    else if (moved[1] && !onWall[1]) out[1] = Math.min(limits[1], out[0] + size);
    return [out[0], out[1]];
  };
  const [x0, x1] = span('west', 'east', [was.x0, was.x1], [want.x0, want.x1], [core.x0, core.x1]);
  box = { ...box, x0, x1 };
  const [y0, y1] = span('north', 'south', [was.y0, was.y1], [want.y0, want.y1], [core.y0, core.y1]);
  box = { ...box, y0, y1 };
  return { ...on(box), ...without(after) };
}

// ── What's in a wall or hung on one ──

/** Its edge on the wall, in its own directions: a door's closed panel (front), a window's middle line, else its back */
const wallEdge = (f: BEFixture): 1 | 0 | -1 => (f.type === 'door' ? 1 : f.type === 'window' ? 0 : -1);

/** The same either way round: a window, or an opening with no door in it */
const eitherWay = (f: BEFixture) => f.type === 'window' || (f.type === 'door' && !!f.properties.noSlab);

const facesFor = (plan: WallPlan, f: BEFixture) => (f.type === 'door' || f.type === 'window' ? plan.through : plan.faces);

/** Turned to a side of a wall: a door swings to that side, the rest face it */
const turnFor = (f: BEFixture, n: BEPoint) => degrees(
  (wallEdge(f) === 1 ? Math.atan2(n.x, -n.y) : Math.atan2(-n.x, n.y)) * (180 / Math.PI),
);

/** The middle of its edge on the wall */
function wallPoint(f: BEFixture, ppf: number): BEPoint {
  const { back } = frame(f.rotation);
  const off = back({ x: 0, y: (wallEdge(f) * f.dimensions.height * ppf) / 24 });
  return { x: f.position.x + off.x, y: f.position.y + off.y };
}

/** On this side of this wall now, give or take a hair */
function isOn(face: Face, f: BEFixture, ppf: number): boolean {
  const turn = apart(f.rotation, turnFor(f, face.n));
  if (turn > 1 && !(f.type === 'window' && turn > 179)) return false;
  const p = sub(wallPoint(f, ppf), face.a);
  const t = dot(p, face.u);
  return Math.abs(dot(p, face.n)) <= 3 && t >= -3 && t <= face.len + 3;
}

/** How deep its box is at this width: a door's is its swing */
const depthAt = (f: BEFixture, width: number) => {
  if (f.type !== 'door' || f.properties.noSlab) return f.dimensions.height;
  return f.properties.doubleDoor ? width / 2 : width;
};

/** Whether this side of a wall is in a room (any side is, with no rooms) */
const facesRoom = (plan: WallPlan, face: Face, t: number) =>
  !plan.areas.length || areaAt(plan, at(at(face.a, face.u, t), face.n, 4)) >= 0;

/** Put on a side of a wall, its middle `t` px along it */
function hungAt(plan: WallPlan, f: BEFixture, face: Face, t: number, widthIn = f.dimensions.width, keepTurn = f.rotation): BEFixture {
  const dimensions: BEDimensions = widthIn === f.dimensions.width
    ? f.dimensions
    : { width: hundredth(widthIn), height: hundredth(depthAt(f, widthIn)) };
  let n = face.n;
  let rotation = turnFor(f, n);
  if (eitherWay(f)) {
    // However it was turned, or else upright
    const other = degrees(rotation + 180);
    const gap = apart(other, keepTurn) - apart(rotation, keepTurn);
    const upright = (deg: number) => deg <= 90 || deg > 270;
    if (Math.abs(gap) > 1 ? gap < 0 : !upright(rotation) && upright(other)) {
      rotation = other;
      n = { x: -n.x, y: -n.y };
    }
  }
  const foot = at(face.a, face.u, t);
  const position = at(foot, n, (Math.abs(wallEdge(f)) * dimensions.height * plan.ppf) / 24);
  const placed: BEFixture = { ...f, position, rotation, dimensions };
  if (f.type !== 'door' && f.type !== 'window') return placed;
  // The wall it's cut in
  const inIt = (w: BEWall) => {
    const len = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y) || 1;
    const u = { x: (w.end.x - w.start.x) / len, y: (w.end.y - w.start.y) / len };
    const p = sub(foot, w.start);
    return Math.abs(p.x * u.y - p.y * u.x) <= 1.5 && dot(p, u) >= -1.5 && dot(p, u) <= len + 1.5
      && Math.abs(dot(u, face.u)) > 0.99;
  };
  const own = plan.walls.find((w) => w.id === f.wallId);
  return { ...placed, wallId: own && inIt(own) ? own.id : plan.walls.find(inIt)?.id };
}

/**
 * On the wall nearest `to` (where its middle is wanted), on the side `to` is
 * on; only a door goes on a wall's outside, and only if it was there. It
 * keeps to the wall it was on (`was`) until another is well nearer. A wall
 * too short for it is passed over, unless they all are.
 */
function hung(
  plan: WallPlan, f: BEFixture, to: BEPoint, was: BEFixture, size: 'keep' | 'cap' | 'trim',
): BEFixture {
  const faces = facesFor(plan, f);
  const k = plan.ppf / 12;
  const w = f.dimensions.width * k;
  const own = faces.find((face) => isOn(face, was, plan.ppf));
  const ownT = own ? dot(sub(wallPoint(was, plan.ppf), own.a), own.u) : 0;
  const outside = f.type === 'door' && !!own && !facesRoom(plan, own, clamp(ownT, 1, own.len - 1));
  const either = eitherWay(f);
  let best: { face: Face; t: number } | null = null;
  let bestScore = Infinity;
  for (const face of faces) {
    const along = dot(sub(to, face.a), face.u);
    const fits = w <= face.len + SLACK_IN * k;
    const t = w < face.len ? clamp(along, w / 2, face.len - w / 2) : face.len / 2;
    // A door swings out of its room only where it's dragged across its own wall
    const acrossOwn = f.type === 'door' && !!own && dot(own.n, face.n) < -0.99
      && Math.abs(dot(sub(face.a, own.a), own.n)) < 1;
    if (!either && !outside && !acrossOwn && face !== own && !facesRoom(plan, face, t)) continue;
    const foot = at(face.a, face.u, t);
    const s = dot(sub(to, face.a), face.n);
    const score = Math.hypot(to.x - foot.x, to.y - foot.y)
      + (s < 0 && !either ? -s : 0)
      - (face === own ? STAY_IN * k : 0)
      // Sized, it stays on its wall; else a wall it fits
      + (size === 'keep' || !own ? (fits ? 0 : 1e6) : face === own ? -1e6 : 0);
    if (score < bestScore) {
      bestScore = score;
      best = { face, t };
    }
  }
  if (!best) return { ...f, position: to };
  const { face, t } = best;
  if (size === 'trim') {
    // By its handles: cut off at the wall's corners, not moved along
    const along = dot(sub(to, face.a), face.u);
    const lo = clamp(along - w / 2, 0, face.len);
    const hi = clamp(along + w / 2, 0, face.len);
    const min = (f.type === 'door' ? MIN_STANDS_IN : MIN_HUNG_IN) * k;
    if (hi - lo >= min && hi - lo < w - EPS) return hungAt(plan, f, face, (lo + hi) / 2, (hi - lo) / k, was.rotation);
  }
  const tooWide = size !== 'keep' && w > face.len + SLACK_IN * k;
  return hungAt(plan, f, face, t, tooWide ? face.len / k : f.dimensions.width, was.rotation);
}

/** To the other side of its wall, where it is along it; null when there's no room there for it, or it's the same either way */
function flipped(plan: WallPlan, f: BEFixture): BEFixture | null {
  if (eitherWay(f)) return null;
  const faces = facesFor(plan, f);
  const own = faces.find((face) => isOn(face, f, plan.ppf));
  if (!own) return null;
  const p = wallPoint(f, plan.ppf);
  const w = (f.dimensions.width / 12) * plan.ppf;
  for (const face of faces) {
    if (dot(face.n, own.n) > -0.99 || Math.abs(dot(sub(p, face.a), face.n)) > 3) continue;
    const t = dot(sub(p, face.a), face.u);
    if (t < 0 || t > face.len || (f.type !== 'door' && !facesRoom(plan, face, t))) continue;
    return hungAt(plan, f, face, w < face.len ? clamp(t, w / 2, face.len - w / 2) : face.len / 2);
  }
  return null;
}

/** Whether it's on a wall now, which then says which way it's turned */
export const isOnWall = (plan: WallPlan, f: BEFixture): boolean =>
  fitKind(f) === 'hung' && facesFor(plan, f).some((face) => isOn(face, f, plan.ppf));

/** Whether it can go to the other side of its wall */
export const canFlip = (plan: WallPlan, f: BEFixture): boolean => fitKind(f) === 'hung' && !!flipped(plan, f);

function fitHung(plan: WallPlan, before: BEFixture, after: BEFixture, by?: FitBy): BEFixture | null {
  const { moved, sized, turned } = changes(before, after);
  if (turned && !moved && !sized) {
    // Its wall says which way it's turned: a quarter turn or more flips it over
    if (isOnWall(plan, before)) return apart(after.rotation, before.rotation) >= 90 ? flipped(plan, before) : null;
    return hung(plan, after, after.position, after, 'keep');
  }
  if (sized && !moved && !turned) {
    // Its edge on the wall stays where it is
    const was = wallPoint(before, plan.ppf);
    const now = wallPoint(after, plan.ppf);
    const position = { x: after.position.x + was.x - now.x, y: after.position.y + was.y - now.y };
    return hung(plan, after, position, { ...after, position }, 'cap');
  }
  if (by === 'handles') return hung(plan, after, after.position, after, 'trim');
  return hung(plan, after, after.position, sized || turned ? after : before, sized ? 'cap' : 'keep');
}

// ── Any fixture ──

function changes(before: BEFixture, after: BEFixture) {
  return {
    moved: Math.hypot(after.position.x - before.position.x, after.position.y - before.position.y) > 1e-6,
    sized: Math.abs(after.dimensions.width - before.dimensions.width) > 1e-6
      || Math.abs(after.dimensions.height - before.dimensions.height) > 1e-6,
    turned: apart(after.rotation || 0, before.rotation || 0) > 1e-6,
  };
}

/**
 * A fixture moved, sized or turned (`after`), kept to the walls; null when it
 * can't be (no room to turn it there). What didn't move isn't touched.
 */
export function fitFixture(plan: WallPlan, before: BEFixture, after: BEFixture, by?: FitBy): BEFixture | null {
  const kind = fitKind(after);
  const { moved, sized, turned } = changes(before, after);
  if (!kind || !plan.lines.length || (!moved && !sized && !turned)) return after;
  if (kind === 'hung') return fitHung(plan, before, after, by);
  if (turned) return turnedStands(plan, before, after);
  if (by === 'handles') return pulledByHandles(plan, before, after);
  if (sized && !moved) return resizedStands(plan, before, after);
  return movedStands(plan, before, after, by === 'drag');
}

// ── A new fixture ──

/** Its corners on the plan, clockwise; `frontIn` inches more in front of it */
function cornersOf(f: BEFixture, ppf: number, frontIn = 0): BEPoint[] {
  const { back } = frame(f.rotation);
  const k = ppf / 12;
  const hw = (f.dimensions.width * k) / 2;
  const hh = (f.dimensions.height * k) / 2;
  return [[-hw, -hh], [hw, -hh], [hw, hh + frontIn * k], [-hw, hh + frontIn * k]].map(([x, y]) => {
    const p = back({ x, y });
    return { x: f.position.x + p.x, y: f.position.y + p.y };
  });
}

/** The room it's in, whichever rooms are within others */
function roomAt(rooms: BERoom[], p: BEPoint): BERoom | undefined {
  return rooms
    .filter((r) => r.boundary.length >= 3 && pointInPolygon(p, r.boundary))
    .sort((a, b) => areaPx2(a.boundary) - areaPx2(b.boundary))[0];
}

/** Steps along a wall a new fixture is tried at, inches */
const TRY_EVERY_IN = 6;

function placesAlong(len: number, w: number, step: number): number[] {
  if (w >= len) return [len / 2];
  const places = [w / 2, len - w / 2, len / 2];
  for (let t = w / 2 + step; t < len - w / 2; t += step) places.push(t);
  return places;
}

/**
 * Where a new fixture goes in its room: on a wall, clear of what's there as
 * far as can be.
 * - On the floor: its back to a wall; a tub or shower where the most of its
 *   sides meet walls (between two, else in a corner), and shorter if the room
 *   is shorter than it.
 * - In or on a wall: the clearest stretch of one, nearest its middle.
 */
export function placeNew(
  d: Pick<BESketchData, 'walls' | 'rooms' | 'settings' | 'fixtures'>, f: BEFixture, room?: BERoom,
): BEFixture {
  const kind = fitKind(f);
  const plan = wallPlan(d);
  if (!kind || !plan.lines.length) return f;
  const ppf = plan.ppf;
  const k = ppf / 12;
  const others = d.fixtures.filter((o) => o.id !== f.id && o.type !== 'soffit' && fitKind(o) !== null);
  const inRoom = (p: BEPoint) => !room || roomAt(d.rooms, p)?.id === room.id;
  const overlap = (a: BEPoint[], b: BEPoint[]) => areaPx2(clipPolygon(a, b)) / (k * k);

  let best: BEFixture | null = null;
  let bestScore = Infinity;
  const consider = (placed: BEFixture, score: number) => {
    if (score < bestScore - 1e-6) {
      best = placed;
      bestScore = score;
    }
  };

  if (kind === 'hung') {
    const w = f.dimensions.width * k;
    // Room for what's in front of it: nothing on the floor under a door's swing, or just before a wall
    const front = f.type === 'door' ? 0 : 12;
    for (const face of facesFor(plan, f)) {
      if (w > face.len + SLACK_IN * k) continue;
      for (const t of placesAlong(face.len, w, TRY_EVERY_IN * k)) {
        if (!inRoom(at(at(face.a, face.u, t), face.n, 4))) continue;
        const placed = hungAt(plan, f, face, t);
        const mine = cornersOf(placed, ppf, front);
        const taken = others.reduce((sum, o) => sum + overlap(cornersOf(o, ppf, fitKind(o) === 'hung' && o.type !== 'door' ? 12 : 0), mine), 0);
        // A door in the wall at the bottom of the plan, the rest at the top, when they're as clear
        const down = f.type === 'door' ? face.n.y : -face.n.y;
        consider(placed, taken * 100 + Math.abs(t - face.len / 2) / k + down * 4);
      }
    }
    return best ?? hung(plan, f, f.position, f, 'keep');
  }

  if (f.type === 'bathtub' && f.properties.bathtubSubType === 'freestanding') {
    return cleared(plan, f, [areaAt(plan, f.position)]) ?? squeezed(plan, f);
  }
  const wet = f.type === 'bathtub' || f.type === 'shower';
  const give = SLACK_IN * k;
  // A toilet's clear floor: 15" either side of its middle, 21" in front
  const clearW = f.type === 'toilet' ? Math.max(30, f.dimensions.width) : f.dimensions.width;
  const floor = others.filter((o) => fitKind(o) === 'stands' || o.type === 'door');
  for (const face of plan.faces) {
    const rotation = turnFor(f, face.n);
    for (const t of placesAlong(face.len, clearW * k, TRY_EVERY_IN * k)) {
      const position = at(at(face.a, face.u, t), face.n, (f.dimensions.height * k) / 2);
      if (!inRoom(position)) continue;
      const placed = { ...f, position, rotation };
      const { lines, box } = boxed(plan, placed);
      if (!isClear(lines, box, give + EPS)) continue;
      const mine = cornersOf({ ...placed, dimensions: { ...f.dimensions, width: clearW } }, ppf, wet ? 0 : 21);
      const taken = floor.reduce((sum, o) => sum + overlap(cornersOf(o, ppf), mine), 0);
      const met = (['west', 'east'] as Side[]).filter((side) =>
        Math.abs(reach(lines, box, side, give) - (side === 'west' ? box.x0 : box.x1)) <= give + EPS).length;
      // As clear as can be; then a tub or shower where it meets the most walls; then the plan's top, its left
      consider(placed, taken * 100 - (wet ? met * 50 : 0) - face.n.y * 4 - face.n.x + (position.x + position.y) * 1e-4);
    }
  }
  if (best) return best;

  // Nowhere takes it whole: as much of it as the room does, whichever way round it's bigger
  const mid = room ? pointInside(room.boundary) ?? f.position : f.position;
  const [level, upright] = [0, 90].map((rotation) => squeezed(plan, { ...f, position: mid, rotation }));
  const size = (o: BEFixture) => o.dimensions.width * o.dimensions.height;
  const fitted = size(upright) > size(level) + 0.01 ? upright : level;
  return pulled(plan, fitted);
}
