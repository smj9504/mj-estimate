/**
 * An island's finish as the plan has it: corners cut at 45° (a clipped
 * corner) or rounded, the finished back and ends its cabinets show, and the
 * decorative posts (pilasters) that stand at its outside corners.
 *
 * - A clipped corner cuts the island itself: the cabinets lose the corner,
 *   the angled face takes a finished panel like the ends, and the top
 *   follows it 1.5" out. `size_in` is how far back along each side the
 *   cabinets are cut.
 * - A rounded corner is the countertop's alone, `size_in` its radius, never
 *   so big that it would leave a cabinet's corner out from under it.
 * - Faces: the outline's sides that aren't door fronts, each a back (along
 *   the cabinets' backs) or an end (the sides and the clipped faces), with
 *   where its panels break: at each cabinet behind it, and no panel wider
 *   than PANEL_MAX_IN. A dishwasher standing in the island's run is part of
 *   it: the back runs on across the dishwasher's, panelled like the rest,
 *   and an angled joint beside it is filled like a cabinet's.
 * - Posts: at every outside corner of the outline, and with
 *   'corners_between' at each break between back panels too. With 'custom'
 *   each stands where the Sketch put it (IslandDesign.placed): on a corner
 *   or anywhere along a finished side, and gone once that side no longer
 *   shows (a cabinet or a wall against it, its cabinet deleted).
 *
 * The top's square feet stay the plan's islandTopPieces measure: a slab is
 * bought, and a top priced, as the full rectangle; each cut corner is a
 * fee of its own. Plan pixels throughout, like cabinetSketchLayout.
 */

import type { CabinetSketchAppliance, CabinetSketchCabinet, CabinetSketchWall } from '../../../types/cabinetSketch';
import { dishwashersInRuns } from './cabinetCountertop';
import {
  TOP_EDGE_OVERHANG_IN,
  inToPx,
  islandTopPieces,
  jointFillersAmong,
  pointOnCabinet,
  polygonUnion,
  pxToIn,
  signedArea2,
  type PresetCatalog,
} from './cabinetSketchLayout';

export interface P {
  x: number;
  y: number;
}

/** What the island's back and ends are finished in: a flat panel, shaker frames on it, or beadboard. */
export type IslandPanelStyle = 'flat' | 'shaker' | 'beadboard';
/**
 * Where decorative posts stand: none, at the outside corners, there and
 * between the back panels, or each where the Sketch places it ('custom').
 */
export type IslandPostRule = 'none' | 'corners' | 'corners_between' | 'custom';
export type IslandCornerName = 'back_left' | 'back_right' | 'front_right' | 'front_left';
export type IslandCornerKind = 'clip' | 'round';

/** One cut corner of the island, saved with the sketch: a corner of one of its cabinets, as seen from the doors. */
export interface IslandCornerCut {
  cabinet_id: string;
  corner: IslandCornerName;
  kind: IslandCornerKind;
  /** A clip's cut back along each side, or a round's radius, inches. */
  size_in: number;
}

/**
 * A post placed by hand on the Sketch, saved with it: where it stands on the
 * island's side, in the frame of the cabinet it stands against (inches along
 * the cabinet's width, and from its back toward its doors), so it moves with
 * the island.
 */
export interface IslandPostMark {
  cabinet_id: string;
  x_in: number;
  y_in: number;
}

/** What the drawings need to draw the island's finish. */
export interface IslandDesign {
  seatingIn: number;
  corners: IslandCornerCut[];
  style: IslandPanelStyle;
  posts: IslandPostRule;
  /** The posts the Sketch placed, for 'custom'; null (never placed by hand) starts them at the corners. */
  placed?: IslandPostMark[] | null;
}

export const PLAIN_ISLAND: IslandDesign = { seatingIn: 0, corners: [], style: 'flat', posts: 'none' };

export const ISLAND_PANEL_STYLES: { value: IslandPanelStyle; label: string }[] = [
  { value: 'flat', label: 'Flat panel' },
  { value: 'shaker', label: 'Shaker frame panels' },
  { value: 'beadboard', label: 'Beadboard' },
];
export const ISLAND_POST_RULES: { value: IslandPostRule; label: string }[] = [
  { value: 'none', label: 'No posts' },
  { value: 'corners', label: 'At the corners' },
  { value: 'corners_between', label: 'Corners + between back panels' },
  { value: 'custom', label: 'Placed on the Sketch' },
];

export const CLIP_DEFAULT_IN = 10;
export const ROUND_DEFAULT_IN = 3;
/** A post's face, and how far it stands out past the cabinets' side, inches. */
export const POST_IN = 3.5;
export const POST_PROUD_IN = 1.25;
/** No finished panel section is wider than this, inches. */
export const PANEL_MAX_IN = 36;

const CORNER_NAMES: IslandCornerName[] = ['back_left', 'back_right', 'front_right', 'front_left'];
export const CORNER_LABELS: Record<IslandCornerName, string> = {
  back_left: 'Back left',
  back_right: 'Back right',
  front_right: 'Front right',
  front_left: 'Front left',
};

const add = (a: P, b: P): P => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y });
const mul = (a: P, k: number): P => ({ x: a.x * k, y: a.y * k });
const dot = (a: P, b: P) => a.x * b.x + a.y * b.y;
const cross = (a: P, b: P) => a.x * b.y - a.y * b.x;
const len = (a: P) => Math.hypot(a.x, a.y);
const unit = (a: P): P => {
  const l = len(a);
  return l > 0 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
};
const mid = (a: P, b: P): P => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
/** Outward normal of a side a→b of a positively wound loop (cabinetSketchLayout.polygonUnion's winding). */
const outward = (a: P, b: P): P => unit({ x: b.y - a.y, y: -(b.x - a.x) });

const islandFloor = (cabinets: CabinetSketchCabinet[]) =>
  cabinets.filter((c) => c.location === 'island' && c.cab_type !== 'wall');

const cornerLocal = (c: CabinetSketchCabinet, name: IslandCornerName): [number, number] =>
  name === 'back_left' ? [0, 0] : name === 'back_right' ? [c.width, 0] : name === 'front_right' ? [c.width, c.height] : [0, c.height];

/** Distance from a point to the line through `a` along the unit `u`. */
const distToLine = (p: P, a: P, u: P) => Math.abs(cross(u, sub(p, a)));

function distToSegment(p: P, a: P, b: P): number {
  const d = sub(b, a);
  const l2 = dot(d, d);
  const t = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), d) / l2)) : 0;
  return len(sub(p, add(a, mul(d, t))));
}

function findVertex(loops: P[][], p: P, tol: number): { loop: number; i: number } | null {
  for (let l = 0; l < loops.length; l++) {
    const i = loops[l].findIndex((q) => len(sub(q, p)) <= tol);
    if (i >= 0) return { loop: l, i };
  }
  return null;
}

const around = (loop: P[], i: number) => ({
  prev: loop[(i - 1 + loop.length) % loop.length],
  at: loop[i],
  next: loop[(i + 1) % loop.length],
});

/** Where the infinite lines p + s·d and q + t·e cross; null when parallel. */
function crossing(p: P, d: P, q: P, e: P): P | null {
  const den = cross(d, e);
  if (Math.abs(den) < 1e-12) return null;
  return add(p, mul(d, cross(sub(q, p), e) / den));
}

/** A polygon less what lies past the line through `p` (`n` its outward normal): Sutherland–Hodgman, one edge. */
export function clipHalfPlane<T extends P>(poly: T[], p: P, n: P, make: (q: P) => T = (q) => q as T): T[] {
  const out: T[] = [];
  const side = (q: P) => dot(sub(q, p), n);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const sa = side(a);
    const sb = side(b);
    if (sa <= 1e-9) out.push(a);
    if ((sa <= 1e-9) !== (sb <= 1e-9)) {
      const t = sa / (sa - sb);
      out.push(make(add(a, mul(sub(b, a), t))));
    }
  }
  return out;
}

const area = (poly: P[]) => Math.abs(signedArea2(poly)) / 2;

/** The rounded corner at `at` (between `prev` and `next`), radius r: its points from one tangent to the other. */
function fillet(prev: P, at: P, next: P, r: number, segments = 8): P[] {
  const u1 = unit(sub(at, prev));
  const u2 = unit(sub(next, at));
  const turn = Math.acos(Math.max(-1, Math.min(1, dot(u1, u2))));
  const half = (Math.PI - turn) / 2;
  if (half <= 0 || r <= 0) return [at];
  const t = r / Math.tan(half);
  const p1 = sub(at, mul(u1, t));
  const p2 = add(at, mul(u2, t));
  const center = add(at, mul(unit(sub(u2, u1)), r / Math.sin(half)));
  const a1 = Math.atan2(p1.y - center.y, p1.x - center.x);
  const a2 = Math.atan2(p2.y - center.y, p2.x - center.x);
  let sweep = a2 - a1;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  while (sweep < -Math.PI) sweep += 2 * Math.PI;
  const pts: P[] = [];
  for (let k = 0; k <= segments; k++) {
    const a = a1 + (sweep * k) / segments;
    pts.push({ x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) });
  }
  return pts;
}

/** Point in a simple polygon, either winding. */
function inPolygon(p: P, poly: P[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** The biggest radius the top's corner at `at` takes: it fits its sides and leaves `body` under the top. */
function maxRound(prev: P, at: P, next: P, body: P, scalePx: number): number {
  const u1 = unit(sub(at, prev));
  const u2 = unit(sub(next, at));
  const half = (Math.PI - Math.acos(Math.max(-1, Math.min(1, dot(u1, u2))))) / 2;
  const room = Math.min(len(sub(at, prev)), len(sub(next, at))) * 0.9;
  const fits = (r: number) => {
    if (r / Math.tan(half) > room) return false;
    // What rounding takes off: the corner, out to the arc.
    const gone = [at, ...fillet(prev, at, next, r)];
    return !inPolygon(body, gone);
  };
  let lo = 0;
  let hi = inToPx(24, scalePx);
  if (fits(hi)) return 24;
  for (let k = 0; k < 24; k++) {
    const m = (lo + hi) / 2;
    if (fits(m)) lo = m;
    else hi = m;
  }
  return Math.floor(pxToIn(lo, scalePx) * 2) / 2;
}

interface Body {
  /** The island's floor cabinets: the corners a clip or a round goes on. */
  island: CabinetSketchCabinet[];
  /** Its dishwashers (dishwashersInRuns), as boxes: no box side of their own to show where the island is finished. */
  dishwashers: CabinetSketchCabinet[];
  loops: P[][];
  /** The drawn walls, as segments with half their thickness: a side against one is not finished. */
  walls: { a: P; b: P; half: number }[];
  /** Door fronts: each island cabinet's, and the tapered fillers between fronts at an angled joint. */
  fronts: [P, P][];
  backs: { cabinet: CabinetSketchCabinet; a: P; b: P }[];
  tol: number;
}

function bodyOf(cabinets: CabinetSketchCabinet[], scalePx: number, { walls = [], appliances = [], presets = {} }: IslandContext): Body {
  const island = islandFloor(cabinets);
  const dishwashers = island.length
    ? dishwashersInRuns(cabinets, appliances, presets, scalePx).filter((d) => d.location === 'island')
    : [];
  const boxes = [...island, ...dishwashers];
  const rects = boxes.map((c) => [
    pointOnCabinet(c, 0, 0),
    pointOnCabinet(c, c.width, 0),
    pointOnCabinet(c, c.width, c.height),
    pointOnCabinet(c, 0, c.height),
  ]);
  const fillers = jointFillersAmong(boxes, scalePx, walls);
  const loops = polygonUnion([...rects, ...fillers.map((f) => f.wedge)]);
  return {
    island,
    dishwashers,
    loops,
    fronts: [
      ...boxes.map((c) => [pointOnCabinet(c, 0, c.height), pointOnCabinet(c, c.width, c.height)] as [P, P]),
      // A door-side filler's outer sides: across from one front corner to the other, by way of the mitre if it has one.
      ...fillers.filter((f) => f.atFront).flatMap((f) => f.wedge.slice(1, -1).map((p, i) => [p, f.wedge[i + 2]] as [P, P])),
    ],
    backs: boxes.map((c) => ({ cabinet: c, a: pointOnCabinet(c, 0, 0), b: pointOnCabinet(c, c.width, 0) })),
    walls: walls.map((w) => ({ a: { x: w.start_x, y: w.start_y }, b: { x: w.end_x, y: w.end_y }, half: (w.thickness || 0) / 2 })),
    tol: inToPx(0.5, scalePx),
  };
}

/** A side or a point up against a drawn wall: within an inch of its face. */
const atWall = (body: Body, p: P) =>
  body.walls.some((w) => distToSegment(p, w.a, w.b) <= w.half + body.tol * 2);

const isFront = (body: Body, a: P, b: P) => {
  const m = mid(a, b);
  return body.fronts.some(([p, q]) => distToSegment(m, p, q) <= body.tol);
};

/** A side that shows: not a door front, not against a wall. */
const finished = (body: Body, a: P, b: P) => !isFront(body, a, b) && !atWall(body, mid(a, b));

/**
 * The top's corner over a cabinets' corner: the outside corner of the top
 * nearest it, past it and no farther off than the overhangs reach.
 */
function topCornerOver(top: P[][], at: P, n1: P, n2: P, reach: number): { loop: number; i: number } | null {
  let best: { loop: number; i: number; d: number } | null = null;
  const out = add(n1, n2);
  top.forEach((loop, l) => {
    if (signedArea2(loop) <= 0) return;
    loop.forEach((q, i) => {
      const { prev, next } = around(loop, i);
      if (cross(sub(q, prev), sub(next, q)) <= 0) return;
      const d = len(sub(q, at));
      if (d > reach || dot(sub(q, at), out) < 0) return;
      if (!best || d < best.d) best = { loop: l, i, d };
    });
  });
  return best ? { loop: (best as { loop: number }).loop, i: (best as { i: number }).i } : null;
}

/** Where an island corner can be cut, and how far. */
export interface IslandCornerSpot {
  cabinet_id: string;
  corner: IslandCornerName;
  /** The cabinets' corner, and the top's corner grown from it (null when the top has none there). */
  body: P;
  top: P | null;
  /** Finished faces on both sides (no doors), so a clip may cut the cabinets there. */
  clip: boolean;
  maxClipIn: number;
  maxRoundIn: number;
}

function topLoops(cabinets: CabinetSketchCabinet[], scalePx: number, seatingIn: number): P[][] {
  return polygonUnion(islandTopPieces(cabinets, scalePx, seatingIn));
}

function spotsOf(body: Body, top: P[][], scalePx: number, seatingIn: number): IslandCornerSpot[] {
  const reach = inToPx(Math.max(seatingIn, TOP_EDGE_OVERHANG_IN) + TOP_EDGE_OVERHANG_IN + 1, scalePx);
  const found: (IslandCornerSpot & { prev: P; next: P })[] = [];
  for (const c of body.island) {
    for (const corner of CORNER_NAMES) {
      const [lx, ly] = cornerLocal(c, corner);
      const at = pointOnCabinet(c, lx, ly);
      const hit = findVertex(body.loops, at, body.tol);
      if (!hit || signedArea2(body.loops[hit.loop]) <= 0) continue;
      if (found.some((s) => len(sub(s.body, at)) <= body.tol)) continue;
      const { prev, next } = around(body.loops[hit.loop], hit.i);
      const d1 = sub(at, prev);
      const d2 = sub(next, at);
      // An outside corner, square or near it.
      if (cross(d1, d2) <= 0 || Math.abs(dot(unit(d1), unit(d2))) > 0.5) continue;
      const topAt = topCornerOver(top, at, outward(prev, at), outward(at, next), reach);
      const t = topAt ? around(top[topAt.loop], topAt.i) : null;
      found.push({
        cabinet_id: c.id,
        corner,
        body: at,
        top: t ? t.at : null,
        clip: finished(body, prev, at) && finished(body, at, next) && !!t,
        maxClipIn: 0,
        maxRoundIn: t ? maxRound(t.prev, t.at, t.next, at, scalePx) : 0,
        prev,
        next,
      });
    }
  }
  // A clip may take a side up to 2" short of its far end, or half of it when the far end can be clipped too.
  const clippable = (p: P) => found.some((s) => s.clip && len(sub(s.body, p)) <= body.tol);
  return found.map(({ prev, next, ...spot }) => {
    const room = [prev, next].map((end) => {
      const l = pxToIn(len(sub(end, spot.body)), scalePx);
      return clippable(end) ? l / 2 - 1 : l - 2;
    });
    return { ...spot, maxClipIn: spot.clip ? Math.max(0, Math.min(24, Math.floor(Math.min(...room)))) : 0 };
  });
}

/**
 * What else islandShape and islandCornerSpots go by: the drawn walls, the
 * appliances and the catalog (for a dishwasher standing in the island's
 * run), and the island top's outline as the plan draws it.
 */
export interface IslandContext {
  walls?: CabinetSketchWall[];
  appliances?: CabinetSketchAppliance[];
  presets?: PresetCatalog;
  /** The island top's outline before any corner is cut; islandTopPieces' by default. */
  top?: P[][];
}

/** The corners of the island's cabinets a clip or a round can go on, for the Sketch's corner controls. */
export function islandCornerSpots(
  cabinets: CabinetSketchCabinet[],
  scalePx: number,
  seatingIn = 0,
  context: IslandContext = {}
): IslandCornerSpot[] {
  const body = bodyOf(cabinets, scalePx, context);
  const { top } = context;
  if (body.island.length === 0) return [];
  return spotsOf(body, top ?? topLoops(cabinets, scalePx, seatingIn), scalePx, seatingIn);
}

/** A finished side of the island: a back or an end, its outward normal, and where its panels break (px from a). */
export interface IslandFace {
  a: P;
  b: P;
  kind: 'back' | 'end';
  out: P;
  breaks: number[];
  lengthIn: number;
  /** Stretches along it (px from a) with no cabinet side behind: a dishwasher's back or side, panelled in any style. */
  bare: [number, number][];
}

/** A decorative post, its plan outline (a square) and the way its front faces. */
export interface IslandPost {
  outline: P[];
  center: P;
  /** Where it stands on the island: a corner of the outline, or a point along a finished side. */
  at: P;
  /** The same, as a post placed by hand is saved; null when no cabinet is under it. */
  mark: IslandPostMark | null;
}

/** A half-plane a clipped corner keeps of a cabinet: what lies past the line through `p`, along `n`, is cut away. */
export interface IslandCut {
  cabinet_id: string;
  p: P;
  n: P;
}

export interface IslandShape {
  /** The cabinets' outline, clipped corners cut. */
  body: P[][];
  /** The countertop's outline, clipped and rounded corners cut. */
  top: P[][];
  clipped: number;
  rounded: number;
  cuts: IslandCut[];
  faces: IslandFace[];
  posts: IslandPost[];
  /** Where a post could be added: each outside corner and panel break with none standing there yet. */
  postSpots: IslandPost[];
  /**
   * The post a plan point would place, for dragging one: on the finished
   * side nearest it, caught by a corner within 4" or a panel break within
   * 3", else at the whole inch. Null with no finished side.
   */
  postAt: (p: P) => IslandPost | null;
  /** Linear feet of finished back and of finished ends (the clipped faces among them). */
  backLf: number;
  endLf: number;
}

const EMPTY: IslandShape = {
  body: [],
  top: [],
  clipped: 0,
  rounded: 0,
  cuts: [],
  faces: [],
  posts: [],
  postSpots: [],
  postAt: () => null,
  backLf: 0,
  endLf: 0,
};

/** Catches a dragged post: a corner this near the pointer, then a panel break this near, inches. */
const POST_CORNER_SNAP_IN = 4;
const POST_BREAK_SNAP_IN = 3;
/** A saved post stands on a finished side only within this of it, inches: farther, the side is gone. */
const POST_ON_SIDE_IN = 1;

/** The island as the design finishes it: see the file comment. */
export function islandShape(
  cabinets: CabinetSketchCabinet[],
  scalePx: number,
  design: IslandDesign = PLAIN_ISLAND,
  context: IslandContext = {}
): IslandShape {
  const body = bodyOf(cabinets, scalePx, context);
  const drawnTop = context.top;
  if (body.island.length === 0) return EMPTY;
  const top = drawnTop ?? topLoops(cabinets, scalePx, design.seatingIn);
  const spots = spotsOf(body, top, scalePx, design.seatingIn);
  const loops = body.loops.map((l) => [...l]);
  const topOut = top.map((l) => [...l]);
  const edge = inToPx(TOP_EDGE_OVERHANG_IN, scalePx);
  const cuts: IslandCut[] = [];
  let clipped = 0;
  let rounded = 0;

  for (const cut of design.corners) {
    const spot = spots.find((s) => s.cabinet_id === cut.cabinet_id && s.corner === cut.corner);
    if (!spot) continue;
    if (cut.kind === 'clip') {
      const s = Math.min(cut.size_in, spot.maxClipIn);
      if (!spot.clip || s <= 0) continue;
      const hit = findVertex(loops, spot.body, body.tol);
      if (!hit) continue;
      const loop = loops[hit.loop];
      const { prev, at, next } = around(loop, hit.i);
      const q1 = sub(at, mul(unit(sub(at, prev)), inToPx(s, scalePx)));
      const q2 = add(at, mul(unit(sub(next, at)), inToPx(s, scalePx)));
      loop.splice(hit.i, 1, q1, q2);
      const n = outward(q1, q2);
      // The cabinets the cut reaches into.
      const gone = [at, q1, q2];
      for (const c of body.island) {
        const rect = [pointOnCabinet(c, 0, 0), pointOnCabinet(c, c.width, 0), pointOnCabinet(c, c.width, c.height), pointOnCabinet(c, 0, c.height)];
        let overlap: P[] = rect;
        for (let k = 0; k < 3 && overlap.length >= 3; k++) {
          const a = gone[k];
          const b = gone[(k + 1) % 3];
          // The triangle's inside is to the left of a→b when it winds like the loop.
          const nk = signedArea2(gone) > 0 ? outward(a, b) : mul(outward(a, b), -1);
          overlap = clipHalfPlane(overlap, a, nk);
        }
        if (overlap.length >= 3 && area(overlap) > body.tol * body.tol) cuts.push({ cabinet_id: c.id, p: q1, n });
      }
      // The top follows the cut face, the overhang out.
      const t = spot.top ? findVertex(topOut, spot.top, body.tol) : null;
      if (t) {
        const tl = topOut[t.loop];
        const { prev: tp, at: ta, next: tn } = around(tl, t.i);
        const p0 = add(q1, mul(n, edge));
        const d = sub(q2, q1);
        const c1 = crossing(p0, d, tp, sub(ta, tp));
        const c2 = crossing(p0, d, ta, sub(tn, ta));
        if (c1 && c2) tl.splice(t.i, 1, c1, c2);
      }
      clipped++;
    } else {
      const r = Math.min(cut.size_in, spot.maxRoundIn);
      const t = spot.top ? findVertex(topOut, spot.top, body.tol) : null;
      if (r <= 0 || !t) continue;
      const tl = topOut[t.loop];
      const { prev, at, next } = around(tl, t.i);
      tl.splice(t.i, 1, ...fillet(prev, at, next, inToPx(r, scalePx)));
      rounded++;
    }
  }

  // The finished sides: every side of the outline but the door fronts.
  const panelMax = inToPx(PANEL_MAX_IN, scalePx);
  const faces: IslandFace[] = [];
  for (const loop of loops) {
    loop.forEach((a, i) => {
      const b = loop[(i + 1) % loop.length];
      const length = len(sub(b, a));
      if (length <= body.tol || !finished(body, a, b)) return;
      const m = mid(a, b);
      const u = unit(sub(b, a));
      // Along a cabinet's back, not just touching the end of one.
      const backs = body.backs.filter(
        ({ a: p, b: q }) => distToSegment(m, p, q) <= body.tol && Math.abs(cross(u, unit(sub(q, p)))) < 0.05
      );
      const kind = backs.length > 0 ? 'back' : 'end';
      // Panels break at each cabinet behind a back, then no section wider than PANEL_MAX_IN.
      const along = (p: P) => dot(sub(p, a), u);
      const marks =
        kind === 'back'
          ? body.backs
              .filter(({ a: p, b: q }) => distToSegment(p, a, b) <= body.tol || distToSegment(q, a, b) <= body.tol)
              .flatMap(({ a: p, b: q }) => [along(p), along(q)])
          : [];
      const stops = [0, ...marks.filter((t) => t > body.tol && t < length - body.tol), length].sort((x, y) => x - y);
      const breaks: number[] = [];
      for (let k = 0; k + 1 < stops.length; k++) {
        const span = stops[k + 1] - stops[k];
        if (span <= body.tol) continue;
        const pieces = Math.ceil(span / panelMax - 1e-6);
        for (let j = 1; j < pieces; j++) breaks.push(stops[k] + (span * j) / pieces);
        if (k + 2 < stops.length) breaks.push(stops[k + 1]);
      }
      // Where a dishwasher's back or side is this face: no box side there to show.
      const bare = body.dishwashers.flatMap((d) => {
        const corners = [pointOnCabinet(d, 0, 0), pointOnCabinet(d, d.width, 0), pointOnCabinet(d, d.width, d.height), pointOnCabinet(d, 0, d.height)];
        return corners.flatMap((p, k) => {
          const q = corners[(k + 1) % 4];
          if (distToLine(p, a, u) > body.tol || distToLine(q, a, u) > body.tol) return [];
          const [t0, t1] = [along(p), along(q)].sort((x, y) => x - y);
          const [s0, s1] = [Math.max(t0, 0), Math.min(t1, length)];
          return s1 - s0 > body.tol ? [[s0, s1] as [number, number]] : [];
        });
      });
      faces.push({
        a,
        b,
        kind,
        out: outward(a, b),
        breaks: [...new Set(breaks.map((t) => Math.round(t * 1000) / 1000))],
        lengthIn: pxToIn(length, scalePx),
        bare,
      });
    });
  }

  // Posts. One can stand at each outside corner beside a finished face (not at a wall), or anywhere along a finished side.
  const size = inToPx(POST_IN, scalePx);
  const outBy = inToPx(POST_PROUD_IN, scalePx) - size / 2;
  // The cabinet a post stands against (or a dishwasher in the island's run, where no cabinet is nearer), and where
  // on it in its own frame, as a post placed by hand is saved.
  const standsOn = [...body.island, ...body.dishwashers];
  const markOf = (at: P): IslandPostMark | null => {
    let best: { c: CabinetSketchCabinet; d: number; local: P } | null = null;
    for (const c of standsOn) {
      const local = toCabinetLocal(c, at);
      const d = Math.hypot(Math.max(-local.x, 0, local.x - c.width), Math.max(-local.y, 0, local.y - c.height));
      if (d <= inToPx(12, scalePx) && (!best || d < best.d)) best = { c, d, local };
    }
    if (!best) return null;
    const inches = (v: number) => Math.round(pxToIn(v, scalePx) * 100) / 100;
    return { cabinet_id: best.c.id, x_in: inches(best.local.x), y_in: inches(best.local.y) };
  };
  const square = (center: P, facing: P, at: P): IslandPost => {
    const f = mul(facing, size / 2);
    const s = mul({ x: -facing.y, y: facing.x }, size / 2);
    return {
      center,
      outline: [add(add(center, f), s), add(sub(center, s), f), sub(sub(center, f), s), add(sub(center, f), s)],
      at,
      mark: markOf(at),
    };
  };
  const cornerPosts: IslandPost[] = [];
  for (const loop of loops) {
    if (signedArea2(loop) <= 0) continue;
    loop.forEach((at, i) => {
      const { prev, next } = around(loop, i);
      if (cross(sub(at, prev), sub(next, at)) <= 0) return;
      if (!finished(body, prev, at) && !finished(body, at, next)) return;
      if (atWall(body, at)) return;
      const n1 = outward(prev, at);
      const n2 = outward(at, next);
      const square90 = Math.abs(dot(n1, n2)) < 0.1;
      // A square corner: the post's two outer faces stand out past both sides; otherwise it faces out along the bisector.
      const center = square90 ? add(at, mul(add(n1, n2), outBy)) : add(at, mul(unit(add(n1, n2)), outBy));
      cornerPosts.push(square(center, square90 ? n1 : unit(add(n1, n2)), at));
    });
  }
  // A post on a finished side, `t` (px) along it, standing out from it as far as a corner post.
  const sidePost = (f: IslandFace, t: number) => {
    const at = add(f.a, mul(unit(sub(f.b, f.a)), t));
    return square(add(at, mul(f.out, outBy)), f.out, at);
  };
  const nearestSide = (p: P) => {
    let best: { f: IslandFace; t: number; d: number } | null = null;
    for (const f of faces) {
      const u = unit(sub(f.b, f.a));
      const t = Math.max(0, Math.min(len(sub(f.b, f.a)), dot(sub(p, f.a), u)));
      const d = len(sub(p, add(f.a, mul(u, t))));
      if (!best || d < best.d) best = { f, t, d };
    }
    return best;
  };
  const cornerNear = (p: P, within: number) => {
    let best: IslandPost | null = null;
    let nearest = within;
    for (const post of cornerPosts) {
      const d = len(sub(post.at, p));
      if (d <= nearest) {
        best = post;
        nearest = d;
      }
    }
    return best;
  };
  const postAt = (p: P): IslandPost | null => {
    const corner = cornerNear(p, inToPx(POST_CORNER_SNAP_IN, scalePx));
    if (corner) return corner;
    const side = nearestSide(p);
    if (!side) return null;
    const { f, t } = side;
    const panelBreak = f.breaks.find((b) => Math.abs(b - t) <= inToPx(POST_BREAK_SNAP_IN, scalePx));
    const inch = inToPx(1, scalePx);
    return sidePost(f, panelBreak ?? Math.max(0, Math.min(len(sub(f.b, f.a)), Math.round(t / inch) * inch)));
  };
  // A post placed by hand, where it stands now: on its corner, or at its point on a side that still shows.
  const placedPost = (m: IslandPostMark): IslandPost | null => {
    const c = standsOn.find((k) => k.id === m.cabinet_id);
    if (!c) return null;
    const p = pointOnCabinet(c, inToPx(m.x_in, scalePx), inToPx(m.y_in, scalePx));
    const corner = cornerNear(p, body.tol * 2);
    if (corner) return corner;
    const side = nearestSide(p);
    return side && side.d <= inToPx(POST_ON_SIDE_IN, scalePx) ? sidePost(side.f, side.t) : null;
  };

  // The posts the design asks for: placed by hand ('custom', starting at the corners until placed), or by rule.
  const posts: IslandPost[] = [];
  const free = (post: IslandPost) => !posts.some((p) => len(sub(p.center, post.center)) < size);
  const place = (post: IslandPost | null) => {
    if (post && free(post)) posts.push(post);
  };
  const rule = design.posts === 'custom' && !design.placed ? 'corners' : design.posts;
  if (rule === 'custom') {
    for (const m of design.placed ?? []) place(placedPost(m));
  } else if (rule !== 'none') {
    cornerPosts.forEach(place);
    if (rule === 'corners_between') {
      for (const f of faces.filter((x) => x.kind === 'back')) for (const t of f.breaks) place(sidePost(f, t));
    }
  }
  const postSpots = [...cornerPosts, ...faces.flatMap((f) => f.breaks.map((t) => sidePost(f, t)))].filter(free);

  const lf = (kind: IslandFace['kind']) =>
    Math.round((faces.filter((f) => f.kind === kind).reduce((sum, f) => sum + f.lengthIn, 0) / 12) * 10) / 10;
  return {
    body: loops,
    top: topOut,
    clipped,
    rounded,
    cuts,
    faces,
    posts,
    postSpots,
    postAt,
    backLf: lf('back'),
    endLf: lf('end'),
  };
}

/** A cabinet's own frame: where a plan point is, x along its run and y toward its doors (pixels). */
export function toCabinetLocal(c: Pick<CabinetSketchCabinet, 'x' | 'y' | 'rotation'>, p: P): P {
  const r = (c.rotation * Math.PI) / 180;
  const ux = { x: Math.cos(r), y: Math.sin(r) };
  const front = { x: -Math.sin(r), y: Math.cos(r) };
  const d = sub(p, { x: c.x, y: c.y });
  return { x: dot(d, ux), y: dot(d, front) };
}

/** The cuts on one cabinet, in its own frame (pixels): the half-planes clipHalfPlane takes. */
export function localCuts(c: CabinetSketchCabinet, cuts: IslandCut[]): { p: P; n: P }[] {
  return cuts
    .filter((k) => k.cabinet_id === c.id)
    .map((k) => {
      const p = toCabinetLocal(c, k.p);
      const tip = toCabinetLocal(c, add(k.p, k.n));
      return { p, n: sub(tip, p) };
    });
}

/** A cabinet's plan outline (its rectangle, or `outline` in its own frame) less the island's clipped corners; null when none cut it. */
export function cutOutline(c: CabinetSketchCabinet, cuts: IslandCut[], outline?: P[]): P[] | null {
  const mine = localCuts(c, cuts);
  if (mine.length === 0) return null;
  let poly: P[] = outline ?? [
    { x: 0, y: 0 },
    { x: c.width, y: 0 },
    { x: c.width, y: c.height },
    { x: 0, y: c.height },
  ];
  for (const { p, n } of mine) poly = clipHalfPlane(poly, p, n);
  return poly;
}

/** What the estimate takes from the plan's island: its clipped and rounded top corners, and its posts. */
export interface PlanIslandFinish {
  clipped: number;
  rounded: number;
  posts: number;
}

/**
 * The island's clipped and rounded corners and posts as drawn: what the
 * Edit tab's counts hold. `null` with no island cabinet drawn, so counts
 * typed in by hand stay.
 */
export function planIslandFinish(
  cabinets: CabinetSketchCabinet[],
  scalePx: number,
  design: IslandDesign,
  context: IslandContext = {}
): PlanIslandFinish | null {
  if (islandFloor(cabinets).length === 0) return null;
  const shape = islandShape(cabinets, scalePx, design, context);
  return { clipped: shape.clipped, rounded: shape.rounded, posts: shape.posts.length };
}

/** The same counts, as the plan last had them: equal when nothing the estimate takes changed. */
export const samePlanFinish = (a: PlanIslandFinish | null, b: PlanIslandFinish | null) =>
  a === b || (!!a && !!b && a.clipped === b.clipped && a.rounded === b.rounded && a.posts === b.posts);
