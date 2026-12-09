/**
 * The perimeter countertop as the plan draws and measures it, and what it
 * tells the estimate: its area, the angled corners cut into it, and the
 * open back of a peninsula.
 *
 * The top lies over the perimeter's bases and the dishwashers standing
 * between them (not over a range base: the range stands in it), and runs
 * TOP_EDGE_OVERHANG_IN past their fronts, past a run's end that stands
 * free, and — where no wall or cabinet is behind a base, a peninsula —
 * past its back. Where a run turns at an angle, as it does along walls that
 * aren't square, the top carries on into the corner: the two runs' edges
 * run on until they meet, into the wall corner when the backs are on the
 * walls, to a mitred point at the front when the fronts are apart (cut
 * straight across when the turn is too sharp for a point). A range standing
 * at such a turn is one side of it: the top fills the corner up to the
 * range's side, never over the range. Each such turn is an angled corner,
 * templated on site and cut from more slab.
 *
 * With no walls drawn every back counts as on its wall, as the backsplash
 * takes it, so a peninsula shows once its walls are drawn.
 *
 * Pure, so it is tested without a canvas.
 */

import type { CabinetSketchAppliance, CabinetSketchCabinet, CabinetSketchWall } from '../../../types/cabinetSketch';
import { COUNTER_TOP_IN } from './cabinetFronts';
import {
  TOP_EDGE_OVERHANG_IN,
  angledJointsAmong,
  cabinetSizeIn,
  cornerFootprint,
  inToPx,
  pointOnCabinet,
  polygonUnion,
  pxToIn,
  signedArea2,
  topAreaSf,
} from './cabinetSketchLayout';
import type { PresetCatalog } from './cabinetSketchLayout';
import { applianceSpec } from './sketchAppliances';

interface Pt {
  x: number;
  y: number;
}
type Local = [number, number];
type Pose = Pick<CabinetSketchCabinet, 'x' | 'y' | 'width' | 'height' | 'rotation'>;

/** What a side of a footprint piece lies along; an inner side is shared with the cabinet's other piece. */
type Side = 'back' | 'front' | 'end' | 'inner';
interface Piece {
  pts: Local[];
  sides: Side[];
}

/** A side this close to a wall's face lies against it, inches (as the backsplash takes it). */
const WALL_TOUCH_IN = 2;
/** How far out from a side to look for what stands against it, inches. */
const PROBE_IN = 1;
/** A turn sharper than this gets a straight cut across the outside of its corner, not a point, degrees. */
const MAX_MITRE_TURN_DEG = 100;
/** Height of the finished panel on a peninsula's open back: the base box, floor to the top's underside, inches. */
const BACK_PANEL_HEIGHT_IN = 34.5;

const RANGE_BASES = new Set(['range_base_slide_in', 'range_base_drop_in']);

/**
 * A floor cabinet's plan shape as convex pieces, in its own pixels (x along
 * the run, y from the back toward the doors), each side named. An L corner
 * is its two legs; the corner end of a corner cabinet is on the left unless
 * corner_side is right.
 */
function shapeOf(c: CabinetSketchCabinet, presets: PresetCatalog, scalePx: number): Piece[] {
  const [w, d] = [c.width, c.height];
  const corner = cornerFootprint(c, presets, scalePx);
  const leg = Math.min(corner?.leg ?? d, w, d);
  let pieces: Piece[];
  switch (corner?.kind) {
    case 'l':
      // The leg along its own wall, then the leg along the side wall.
      pieces = [
        { pts: [[0, 0], [w, 0], [w, leg], [0, leg]], sides: ['back', 'end', 'front', 'back'] },
        { pts: [[0, leg], [leg, leg], [leg, d], [0, d]], sides: ['inner', 'front', 'end', 'back'] },
      ];
      break;
    case 'diagonal':
      pieces = [{ pts: [[0, 0], [w, 0], [w, leg], [leg, d], [0, d]], sides: ['back', 'end', 'front', 'end', 'back'] }];
      break;
    case 'angle_end': {
      const outer = Math.max(d - w, 0);
      pieces = [
        outer > 0
          ? { pts: [[0, 0], [w, 0], [w, outer], [0, d]], sides: ['back', 'end', 'front', 'end'] }
          : { pts: [[0, 0], [w, 0], [0, d]], sides: ['back', 'front', 'end'] },
      ];
      break;
    }
    default:
      pieces = [boxPiece(w, d)];
  }
  if (corner?.side === 'right') pieces = pieces.map((p) => ({ ...p, pts: p.pts.map(([x, y]) => [w - x, y] as Local) }));
  return pieces;
}

const boxPiece = (w: number, d: number): Piece => ({
  pts: [[0, 0], [w, 0], [w, d], [0, d]],
  sides: ['back', 'end', 'front', 'end'],
});

/** The outward normal of each side of a convex piece, unit length. */
function normals(pts: Local[]): Local[] {
  const sign = signedArea2(pts.map(([x, y]) => ({ x, y }))) > 0 ? 1 : -1;
  return pts.map((p, i) => {
    const q = pts[(i + 1) % pts.length];
    const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
    const len = Math.hypot(dx, dy) || 1;
    return [(sign * dy) / len, (-sign * dx) / len];
  });
}

/** A convex piece with each side moved out by its own distance: each corner where the two moved sides meet. */
function grow(pts: Local[], out: number[]): Local[] {
  const n = pts.length;
  const nrm = normals(pts);
  const lines = pts.map((p, i) => {
    const q = pts[(i + 1) % n];
    return { p: [p[0] + nrm[i][0] * out[i], p[1] + nrm[i][1] * out[i]] as Local, d: [q[0] - p[0], q[1] - p[1]] as Local };
  });
  return pts.map((p, k) => {
    const A = lines[(k + n - 1) % n];
    const B = lines[k];
    const den = A.d[0] * B.d[1] - A.d[1] * B.d[0];
    if (Math.abs(den) < 1e-9) return [p[0] + nrm[k][0] * out[k], p[1] + nrm[k][1] * out[k]];
    const t = ((B.p[0] - A.p[0]) * B.d[1] - (B.p[1] - A.p[1]) * B.d[0]) / den;
    return [A.p[0] + A.d[0] * t, A.p[1] + A.d[1] * t];
  });
}

/** Point in a convex polygon (either winding). */
function inConvex(p: Pt, poly: Pt[]): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const c = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (Math.abs(c) < 1e-9) continue;
    if (sign === 0) sign = Math.sign(c);
    else if (Math.sign(c) !== sign) return false;
  }
  return true;
}

/** Whether a point is in a wall, or within `touch` of its face. */
function atWall(p: Pt, walls: CabinetSketchWall[], touch: number): boolean {
  return walls.some((w) => {
    const [dx, dy] = [w.end_x - w.start_x, w.end_y - w.start_y];
    const len2 = dx * dx + dy * dy;
    if (len2 < 1) return false;
    const t = Math.max(0, Math.min(1, ((p.x - w.start_x) * dx + (p.y - w.start_y) * dy) / len2));
    const dist = Math.hypot(p.x - (w.start_x + t * dx), p.y - (w.start_y + t * dy));
    return dist <= Math.max(w.thickness || 0, 1) / 2 + touch;
  });
}

/** Where two lines meet: through p along u, through q along v; null for parallel. */
function meet(p: Pt, u: Pt, q: Pt, v: Pt): Pt | null {
  const den = u.x * v.y - u.y * v.x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((q.x - p.x) * v.y - (q.y - p.y) * v.x) / den;
  return { x: p.x + u.x * t, y: p.y + u.y * t };
}

const axis = (rotation: number): Pt => ({
  x: Math.cos((rotation * Math.PI) / 180),
  y: Math.sin((rotation * Math.PI) / 180),
});
const side = (a: Pt, b: Pt, p: Pt) => Math.sign((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x));

/**
 * The dishwashers standing in a run, each as a box the run's code takes
 * like a cabinet's (the dishwasher's id, pose and size): one standing on
 * its own with a base at an end, an inch off, or joined to a base's end at
 * an angle. It takes the location of that base, so a dishwasher in an
 * island is an island box: under the island's top, finished across its
 * back with the island's, and filled at an angled joint like a cabinet.
 */
export function dishwashersInRuns(
  cabinets: CabinetSketchCabinet[],
  appliances: CabinetSketchAppliance[],
  presets: PresetCatalog,
  scalePx: number
): CabinetSketchCabinet[] {
  if (scalePx <= 0) return [];
  const probe = inToPx(PROBE_IN, scalePx);
  const bases = cabinets.filter(
    (c) => c.cab_type !== 'wall' && c.cab_type !== 'tall' && cabinetSizeIn(c, presets, scalePx).height < COUNTER_TOP_IN
  );
  const shapes = bases.map((c) => ({ c, polys: shapeOf(c, presets, scalePx).map((p) => p.pts.map(([x, y]) => pointOnCabinet(c, x, y))) }));
  const boxes: CabinetSketchCabinet[] = [];
  for (const a of appliances) {
    if (a.host_id || applianceSpec(a.type).model !== 'dishwasher') continue;
    const box: CabinetSketchCabinet = {
      id: a.id,
      preset_code: '',
      cab_type: 'base',
      x: a.x,
      y: a.y,
      width: a.width,
      height: a.height,
      rotation: a.rotation,
      label: 'DW',
    };
    const ends = [pointOnCabinet(a, -probe, a.height / 2), pointOnCabinet(a, a.width + probe, a.height / 2)];
    const touching = shapes.find(({ polys }) => ends.some((p) => polys.some((poly) => inConvex(p, poly))))?.c;
    const joint = touching ? null : angledJointsAmong([box, ...bases], scalePx).find((j) => j.a.id === a.id || j.b.id === a.id);
    const beside = touching ?? (joint ? (joint.a.id === a.id ? joint.b : joint.a) : null);
    if (beside) boxes.push({ ...box, location: beside.location ?? 'perimeter' });
  }
  return boxes;
}

/** Something under the top: a base, or a dishwasher standing in the run. */
interface Under {
  id: string;
  pose: Pose;
  pieces: Piece[];
  heightIn: number;
}

export interface PerimeterTop {
  /** Convex pieces, plan pixels: their union is the top. */
  pieces: Pt[][];
  /** The top's outline: polygonUnion of the pieces. */
  outline: Pt[][];
  /** Its area, square feet to a tenth. */
  sf: number;
  /** Places the runs under it turn at an angle: each a corner cut to that angle, templated on site. */
  angledCorners: number;
  /** A peninsula's open backs, plan pixels: they take a finished back panel. */
  openBacks: [Pt, Pt][];
  /** Their length, feet to a tenth, and the panel's area (their length by the base's height), SF to a tenth. */
  openBackLf: number;
  openBackSf: number;
}

const NO_TOP: PerimeterTop = { pieces: [], outline: [], sf: 0, angledCorners: 0, openBacks: [], openBackLf: 0, openBackSf: 0 };

/** The island countertop as the plan draws and measures it (see islandTop). */
export interface IslandTop {
  /** Convex pieces, plan pixels: their union is the top. */
  pieces: Pt[][];
  /** The top's outline: polygonUnion of the pieces. */
  outline: Pt[][];
  /** Its area, square feet to a tenth. */
  sf: number;
  /** Places the island turns at an angle: each a corner cut to that angle, templated on site. */
  angledCorners: number;
}

/** The island's seating overhang choices: how far its top runs past its backs, inches (none: the edge overhang). */
export const ISLAND_SEATING_OPTIONS = [
  { label: 'None (1.5" edge)', value: 0 },
  { label: '10"', value: 10 },
  { label: '12" (counter stools)', value: 12 },
  { label: '15" (bar height)', value: 15 },
];

/** Which cabinets a top lies over: the perimeter's, or the island's and how far its top runs past their backs for seating. */
interface TopOf {
  island: boolean;
  seatingIn: number;
}

/** The perimeter countertop as drawn: see the top of this file. */
export function perimeterTop(
  cabinets: CabinetSketchCabinet[],
  appliances: CabinetSketchAppliance[],
  walls: CabinetSketchWall[],
  presets: PresetCatalog,
  scalePx: number
): PerimeterTop {
  return countertop(cabinets, appliances, walls, presets, scalePx, { island: false, seatingIn: 0 });
}

/**
 * The island countertop as drawn, laid like the perimeter's: over the
 * island's bases (a range base too, as the island top always was) and a
 * dishwasher standing between them, on into the corner where the island
 * turns at an angle, and stopping at a wall or a cabinet against an end.
 * Its backs are open: the top runs past them by the seating overhang, or
 * by the edge overhang with none. Where the island's end piece turns at an
 * angle toward the seating side (the backs meet inside the turn), the
 * seating edge doesn't turn with it: it runs on straight until it meets
 * that piece's far end, so the back stays one straight edge.
 */
export function islandTop(
  cabinets: CabinetSketchCabinet[],
  appliances: CabinetSketchAppliance[],
  walls: CabinetSketchWall[],
  presets: PresetCatalog,
  scalePx: number,
  seatingIn = 0
): IslandTop {
  const { pieces, outline, sf, angledCorners } = countertop(cabinets, appliances, walls, presets, scalePx, {
    island: true,
    seatingIn,
  });
  return { pieces, outline, sf, angledCorners };
}

/** A convex polygon less what lies past the line through `p` (`n` pointing away from what is kept). */
function clipPast(poly: Pt[], p: Pt, n: Pt): Pt[] {
  const past = (q: Pt) => (q.x - p.x) * n.x + (q.y - p.y) * n.y;
  const out: Pt[] = [];
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length];
    const [sa, sb] = [past(a), past(b)];
    if (sa <= 1e-9) out.push(a);
    if ((sa <= 1e-9) !== (sb <= 1e-9)) {
      const t = sa / (sa - sb);
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  });
  return out;
}

const PLAIN_BOX: Side[] = ['back', 'end', 'front', 'end'];

function countertop(
  cabinets: CabinetSketchCabinet[],
  appliances: CabinetSketchAppliance[],
  walls: CabinetSketchWall[],
  presets: PresetCatalog,
  scalePx: number,
  { island, seatingIn }: TopOf
): PerimeterTop {
  if (scalePx <= 0) return NO_TOP;
  const edge = inToPx(TOP_EDGE_OVERHANG_IN, scalePx);
  // How far the island's top runs past an open back.
  const seat = Math.max(edge, inToPx(seatingIn, scalePx));
  const probe = inToPx(PROBE_IN, scalePx);
  const touch = inToPx(WALL_TOUCH_IN, scalePx);
  const toPlan = (pose: Pose, [x, y]: Local) => pointOnCabinet(pose, x, y);

  // What stands on the floor, for what a side is up against: every floor
  // cabinet (the island's and the perimeter's) and every appliance standing on its own.
  const floorCabinets = cabinets.filter((c) => c.cab_type !== 'wall');
  const freeOnFloor = appliances.filter((a) => !a.host_id && applianceSpec(a.type).mount === 'floor');
  const blockers = [
    ...floorCabinets.map((c) => ({ id: c.id, polys: shapeOf(c, presets, scalePx).map((p) => p.pts.map((q) => toPlan(c, q))) })),
    ...freeOnFloor.map((a) => ({ id: a.id, polys: [boxPiece(a.width, a.height).pts.map((q) => toPlan(a, q))] })),
  ];
  const blockedBy = (p: Pt, self: string) => blockers.some((b) => b.id !== self && b.polys.some((poly) => inConvex(p, poly)));

  const rangeBase = (c: CabinetSketchCabinet) => RANGE_BASES.has(presets[c.preset_code]?.specialty ?? '');
  const tops = floorCabinets.filter((c) => {
    if ((c.location === 'island') !== island || c.cab_type === 'tall') return false;
    if (!island && rangeBase(c)) return false;
    return cabinetSizeIn(c, presets, scalePx).height < COUNTER_TOP_IN;
  });
  if (tops.length === 0) return NO_TOP;
  const under: Under[] = tops.map((c) => ({
    id: c.id,
    pose: c,
    pieces: shapeOf(c, presets, scalePx),
    heightIn: cabinetSizeIn(c, presets, scalePx).height,
  }));
  // A dishwasher in the run (dishwashersInRuns), the island's or the perimeter's: the top runs over it.
  const byId = new Map(freeOnFloor.map((a) => [a.id, a]));
  for (const box of dishwashersInRuns(cabinets, appliances, presets, scalePx)) {
    const a = byId.get(box.id);
    if (!a || (box.location === 'island') !== island) continue;
    under.push({ id: a.id, pose: a, pieces: [boxPiece(a.width, a.height)], heightIn: applianceSpec(a.type).height });
  }

  // Ends joined to the next run at an angle: the corner piece covers them.
  // A range in the run (a range base, or a range standing on its own) is the
  // other side of a turn too, though no top lies over it.
  const asRun = (a: CabinetSketchAppliance) =>
    ({ id: a.id, x: a.x, y: a.y, width: a.width, height: a.height, rotation: a.rotation }) as CabinetSketchCabinet;
  const ranges = [
    ...floorCabinets.filter((c) => !island && c.location !== 'island' && rangeBase(c)),
    ...freeOnFloor.filter((a) => applianceSpec(a.type).model === 'range').map(asRun),
  ];
  const underIds = new Set(under.map((u) => u.id));
  const dishwashers = freeOnFloor.filter((a) => underIds.has(a.id)).map(asRun);
  const joints = angledJointsAmong([...tops, ...dishwashers, ...ranges], scalePx).filter(
    (j) => underIds.has(j.a.id) || underIds.has(j.b.id)
  );
  const joinedAt = new Map<string, number[]>();
  for (const j of joints) {
    joinedAt.set(j.a.id, [...(joinedAt.get(j.a.id) ?? []), j.aEnd]);
    joinedAt.set(j.b.id, [...(joinedAt.get(j.b.id) ?? []), j.bEnd]);
  }
  const joined = (id: string, a: Local, b: Local) =>
    (joinedAt.get(id) ?? []).some((x) => Math.abs(a[0] - x) < 0.5 && Math.abs(b[0] - x) < 0.5);
  // Just past a side's middle: a wall's face, or something standing there, or nothing.
  const pastSide = (u: Under, a: Local, b: Local, n: Local): Pt =>
    toPlan(u.pose, [(a[0] + b[0]) / 2 + n[0] * probe, (a[1] + b[1]) / 2 + n[1] * probe]);
  const open = (u: Under, a: Local, b: Local, n: Local) => {
    const p = pastSide(u, a, b, n);
    return !atWall(p, walls, touch) && !blockedBy(p, u.id);
  };

  // The island's end pieces turned toward the seating side: the seating
  // edge of the run they turn off runs on to their far end, and their own
  // backs, inside it, take only the edge overhang.
  const underById = new Map(under.map((u) => [u.id, u]));
  const plainBox = (u?: Under) =>
    !!u && u.pieces.length === 1 && u.pieces[0].sides.every((s, i) => s === PLAIN_BOX[i]);
  const runOns: { main: Under; mainEnd: number; end: Under; farX: number; farOut: number }[] = [];
  const edgeBacks = new Set<string>();
  if (island && seat > edge) {
    for (const j of joints) {
      if (j.opensBack || j.turn >= 85) continue;
      const [ua, ub] = [underById.get(j.a.id), underById.get(j.b.id)];
      if (!plainBox(ua) || !plainBox(ub)) continue;
      // An end piece: nothing past its far end but a wall, if that. Its far end's overhang, or null.
      const farEnd = (u: Under, joinedX: number): { farX: number; farOut: number } | null => {
        const farX = joinedX > 0.5 ? 0 : u.pose.width;
        const [a, b]: Local[] = farX === 0 ? [[0, u.pose.height], [0, 0]] : [[farX, 0], [farX, u.pose.height]];
        if ((joinedAt.get(u.id) ?? []).some((x) => Math.abs(x - farX) < 0.5)) return null;
        const p = pastSide(u, a, b, [farX === 0 ? -1 : 1, 0]);
        if (blockedBy(p, u.id)) return null;
        return { farX, farOut: atWall(p, walls, touch) ? 0 : edge };
      };
      const backOpen = (u: Under) => open(u, [0, 0], [u.pose.width, 0], [0, -1]);
      const candidates = [
        { end: ub!, main: ua!, mainEnd: j.aEnd, far: farEnd(ub!, j.bEnd) },
        { end: ua!, main: ub!, mainEnd: j.bEnd, far: farEnd(ua!, j.aEnd) },
      ].filter((c) => c.far && backOpen(c.main) && !edgeBacks.has(c.main.id));
      if (candidates.length === 0) continue;
      const pick = candidates.reduce((best, c) => (c.end.pose.width < best.end.pose.width ? c : best));
      edgeBacks.add(pick.end.id);
      runOns.push({ main: pick.main, mainEnd: pick.mainEnd, end: pick.end, ...pick.far! });
    }
  }

  const pieces: Pt[][] = [];
  // Each open back: its ends, its length and its panel's height in inches.
  const openBacks: { ends: [Pt, Pt]; lengthIn: number; heightIn: number }[] = [];
  // How far each base's top runs past its back: the corner pieces carry it on.
  const pastBack = new Map<string, number>();
  for (const u of under) {
    for (const piece of u.pieces) {
      const nrm = normals(piece.pts);
      const out = piece.sides.map((s, i) => {
        if (s === 'inner') return 0;
        if (s === 'front') return edge;
        const a = piece.pts[i];
        const b = piece.pts[(i + 1) % piece.pts.length];
        if (s === 'end' && joined(u.id, a, b)) return 0;
        // With no walls drawn, a perimeter back counts as on its wall; an island's is never on one.
        if (s === 'back' && walls.length === 0 && !island) return 0;
        if (!open(u, a, b, nrm[i])) return 0;
        if (s === 'back' && island) return edgeBacks.has(u.id) ? edge : seat;
        if (s === 'back') {
          const [pa, pb] = [toPlan(u.pose, a), toPlan(u.pose, b)];
          const len = pxToIn(Math.hypot(pb.x - pa.x, pb.y - pa.y), scalePx);
          openBacks.push({ ends: [pa, pb], lengthIn: len, heightIn: Math.min(u.heightIn, BACK_PANEL_HEIGHT_IN) });
        }
        return edge;
      });
      piece.sides.forEach((s, i) => {
        if (s === 'back') pastBack.set(u.id, Math.max(pastBack.get(u.id) ?? 0, out[i]));
      });
      pieces.push(grow(piece.pts, out).map((q) => toPlan(u.pose, q)));
    }
  }

  // Each angled joint's corner: from the inside corner the two bases share,
  // out past their outside corners to where their edges meet.
  for (const { a, b, aEnd, bEnd, opensBack, turn } of joints) {
    const oa = opensBack ? pastBack.get(a.id) ?? 0 : edge;
    const ob = opensBack ? pastBack.get(b.id) ?? 0 : edge;
    const hinge = pointOnCabinet(a, aEnd, opensBack ? a.height : 0);
    const aOut = pointOnCabinet(a, aEnd, opensBack ? -oa : a.height + oa);
    const bOut = pointOnCabinet(b, bEnd, opensBack ? -ob : b.height + ob);
    const corner = meet(aOut, axis(a.rotation), bOut, axis(b.rotation));
    // Into the wall corner however sharp; a point at a front only where it isn't a spike.
    const intoWalls = opensBack && oa === 0 && ob === 0;
    const pointed =
      corner && (intoWalls || turn <= MAX_MITRE_TURN_DEG) && side(aOut, bOut, corner) === -side(aOut, bOut, hinge);
    pieces.push(pointed ? [hinge, aOut, corner, bOut] : [hinge, aOut, bOut]);
  }

  // The seating edge run on past a turned end piece: the strip behind the
  // run it turns off, carried past the joint and cut at the piece's far end.
  for (const { main, mainEnd, end, farX, farOut } of runOns) {
    const dir = mainEnd > 0.5 ? 1 : -1;
    const reach = end.pose.width + end.pose.height + seat + edge;
    const strip: Local[] = [[mainEnd, 0], [mainEnd + dir * reach, 0], [mainEnd + dir * reach, -seat], [mainEnd, -seat]];
    const sgn = farX > 0.5 ? 1 : -1;
    const u = axis(end.pose.rotation);
    const cut = clipPast(
      strip.map((q) => toPlan(main.pose, q)),
      pointOnCabinet(end.pose, farX + sgn * farOut, 0),
      { x: u.x * sgn, y: u.y * sgn }
    );
    if (cut.length >= 3) pieces.push(cut);
  }

  return {
    pieces,
    outline: polygonUnion(pieces),
    sf: topAreaSf(pieces, scalePx),
    angledCorners: joints.length,
    openBacks: openBacks.map((b) => b.ends),
    openBackLf: Math.round((openBacks.reduce((sum, b) => sum + b.lengthIn, 0) / 12) * 10) / 10,
    openBackSf: Math.round((openBacks.reduce((sum, b) => sum + b.lengthIn * b.heightIn, 0) / 144) * 10) / 10,
  };
}

/**
 * The angled corners the plan's countertops have, each a cut templated on
 * site: what the Edit tab's two Angled corners hold (see cabinetPlanTakeoff).
 */
export interface PlanAngledCorners {
  perimeter: number;
  island: number;
}
