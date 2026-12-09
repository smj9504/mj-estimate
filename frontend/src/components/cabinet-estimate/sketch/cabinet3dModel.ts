/**
 * 3D model of the cabinet sketch: each placed cabinet as a solid with its
 * doors and drawers on its door side, plus the drawn walls, in inches —
 * what the 3D view turns into meshes (see cabinet3dScene.ts).
 *
 * Built from the same data as the Front view: position and turn from the
 * floor plan, size from the Edit tab box, upper heights from
 * mountHeightsIn, fronts from facesFor — plus the sinks on sink bases and
 * the detach & reset appliances (sketchAppliances.ts). Pure, so it is
 * tested without WebGL.
 *
 * Coordinates: x and z are the plan's x and y in inches (z grows down the
 * screen), y is height above the floor. A cabinet's local frame is the
 * plan's: x along its run, z from its back (0) toward its doors.
 */

import type { DoorPattern } from '../../../types/cabinetEstimate';
import type { CabinetSketchAppliance, CabinetSketchCabinet, CabinetSketchWall } from '../../../types/cabinetSketch';
import {
  cabinetDepthIn,
  cabinetSizeIn,
  cornerKind,
  mountHeightsIn,
  polygonUnion,
  pxToIn,
  signedArea2,
  bayFront,
  wrapFront,
} from './cabinetSketchLayout';
import type { PresetCatalog } from './cabinetSketchLayout';
import { COUNTER_TOP_IN, REVEAL_IN, TOE_KICK_IN, facesFor, fridgeOpeningHeight, ovenOpening } from './cabinetFronts';
import { applianceSpec, middleOf, onFootprint, sinkSpan, spanSinkLayout } from './sketchAppliances';
import { islandTop, perimeterTop } from './cabinetCountertop';
import { runJointFillers } from './cabinetRunJoints';
import { clipHalfPlane, islandShape, localCuts, PLAIN_ISLAND, POST_IN, type IslandDesign, type IslandShape } from './islandFinish';
import type { ApplianceSpec, LocalRect } from './sketchAppliances';
import type { Face } from './cabinetFronts';

export type Pt2 = [number, number];

/** How far the toe kick is set back from the doors, inches. */
const TOE_SETBACK_IN = 3;
/** Countertop overhang past the doors, inches. */
const COUNTER_OVERHANG_IN = 1;

/**
 * A flat stretch of a cabinet's door side, local inches. It runs from `a`
 * to `b` left to right as seen standing in front of it, so its outward
 * normal is (-dz, dx); faces are measured along it from `a`.
 */
export interface FrontRun {
  a: Pt2;
  b: Pt2;
  faces: Face[];
}

export interface CabinetSolid {
  cabinet: CabinetSketchCabinet;
  /** Back-left corner on the floor plan, inches, and the plan rotation (degrees) about it. */
  x: number;
  z: number;
  rotation: number;
  /** Height of the cabinet's bottom above the floor. */
  bottom: number;
  /** Height of the box, from its bottom. */
  height: number;
  /** Plan outline, local inches. */
  outline: Pt2[];
  /**
   * Per outline side (point i to the next), whether it is a back, against
   * the wall the cabinet stands or hangs on: its own back, and an L or
   * diagonal corner's side leg, which backs onto the other wall — whether
   * or not that wall is drawn.
   */
  backs: boolean[];
  /** Recessed toe kick under a floor cabinet: its height (0 for none) and outline. */
  toeKick: number;
  toeOutline: Pt2[];
  fronts: FrontRun[];
  /** Countertop over a base, local inches, from the box top up to COUNTER_TOP_IN; null for none (an island's cabinets share islandTopSlabs). */
  counter: Pt2[] | null;
  /** Its counter is part of the perimeter's top, drawn whole (perimeterTopSlabs), not laid on its own. */
  sharedTop?: boolean;
  /** A range: an appliance standing in the run, not a cabinet box. */
  appliance: boolean;
  glass: boolean;
  /** The pattern in its doors, if any. */
  doorPattern: DoorPattern | null;
  /** The sink set in a sink base's counter, local inches; null for none. */
  sink: { rim: LocalRect; bowls: LocalRect[]; faucet: [number, number] } | null;
}

/** A countertop over several cabinets, plan inches: from `bottom` up to COUNTER_TOP_IN, with openings cut through it. */
export interface CounterSlab {
  outline: Pt2[];
  holes: Pt2[][];
  bottom: number;
}

/** A tapered filler closing an angled joint, plan inches: from `toeKick` up to `height`, over a set-back toe kick. */
export interface FillerSolid {
  outline: Pt2[];
  height: number;
  toeKick: number;
  toeOutline: Pt2[] | null;
}

export interface WallSolid {
  id: string;
  a: Pt2;
  b: Pt2;
  thickness: number;
}

/** Faces laid out across [from, from + span] of the cabinet's width, stretched onto a run `len` long. */
function fitFaces(faces: Face[], from: number, span: number, len: number): Face[] {
  const k = span > 0 ? len / span : 1;
  return faces.map((f) => ({ ...f, x: (f.x - from) * k, w: f.w * k }));
}

const runLength = ({ a, b }: Pick<FrontRun, 'a' | 'b'>) => Math.hypot(b[0] - a[0], b[1] - a[1]);

function cabinetSolid(
  cabinet: CabinetSketchCabinet,
  presets: PresetCatalog,
  scalePixelsPerFoot: number,
  bottom: number,
  sinkBowls: 1 | 2
): CabinetSolid {
  const specialty = presets[cabinet.preset_code]?.specialty;
  const { width: w, depth: d, height } = cabinetSizeIn(cabinet, presets, scalePixelsPerFoot);
  const kind = cornerKind(specialty);
  const right = cabinet.corner_side === 'right';
  const leg = Math.min(cabinetDepthIn(cabinet.cab_type, specialty), w, d);
  const faces = facesFor(cabinet.cab_type, specialty, w, height, cabinet.corner_side, cabinet.door_pattern);
  const appliance = specialty === 'range_base_slide_in' || specialty === 'range_base_drop_in';
  const mirror = (pts: Pt2[]): Pt2[] => (right ? pts.map(([x, z]) => [w - x, z] as Pt2) : pts);

  let outline: Pt2[];
  let fronts: FrontRun[];
  if (kind === 'l') {
    // The open leaf's doors face the room along the back leg; the other leg
    // gets a matching door on its inside face.
    outline = mirror([[0, 0], [w, 0], [w, leg], [leg, leg], [leg, d], [0, d]]);
    const side: Pick<FrontRun, 'a' | 'b'> = right
      ? { a: [w - leg, leg], b: [w - leg, d] }
      : { a: [leg, d], b: [leg, leg] };
    fronts = [
      { a: [0, leg], b: [w, leg], faces },
      { ...side, faces: fitFaces(faces, right ? 0 : leg, w - leg, runLength(side)) },
    ];
  } else if (kind === 'diagonal') {
    outline = mirror([[0, 0], [w, 0], [w, leg], [leg, d], [0, d]]);
    const cut: Pick<FrontRun, 'a' | 'b'> = right ? { a: [0, leg], b: [w - leg, d] } : { a: [leg, d], b: [w, leg] };
    fronts = [{ ...cut, faces: fitFaces(faces, right ? 0 : leg, w - leg, runLength(cut)) }];
  } else if (kind === 'end_wrap') {
    const front = wrapFront(w, d);
    outline = mirror([[0, 0], ...[...front].reverse()]);
    // Left to right as seen from in front, a door on each: front, cut, end.
    // With no door in line beside it, each says which edge its pull goes
    // on: the front and cut doors meet at their joint, the end door's is
    // on the edge toward them.
    const points = right ? [...front].reverse().map(([x, z]) => [w - x, z] as Pt2) : front;
    const pulls: Face['pull'][] = right ? ['right', 'right', 'left'] : ['right', 'left', 'left'];
    fronts = points.slice(0, 3).map((a, i) => {
      const b = points[i + 1];
      const len = runLength({ a, b });
      const door: Face = { ...faces[0], x: REVEAL_IN, w: len - 2 * REVEAL_IN, pull: pulls[i] };
      return { a, b, faces: [door] };
    });
  } else if (kind === 'bay_end') {
    const front = bayFront(w, d);
    outline = mirror([[0, 0], ...[...front].reverse()]);
    // Left to right as seen from in front, a door on each face, their pulls where they meet at the bend.
    const points = right ? [...front].reverse().map(([x, z]) => [w - x, z] as Pt2) : front;
    const pulls: Face['pull'][] = ['right', 'left'];
    fronts = points.slice(0, 2).map((a, i) => {
      const b = points[i + 1];
      const len = runLength({ a, b });
      const door: Face = { ...faces[0], x: REVEAL_IN, w: len - 2 * REVEAL_IN, pull: pulls[i] };
      return { a, b, faces: [door] };
    });
  } else if (kind === 'angle_end') {
    const outer = Math.max(d - w, 0);
    // A triangle once it is as wide as it is deep.
    outline = mirror(outer > 0 ? [[0, 0], [w, 0], [w, outer], [0, d]] : [[0, 0], [w, 0], [0, d]]);
    const cut: Pick<FrontRun, 'a' | 'b'> = right ? { a: [0, outer], b: [w, d] } : { a: [0, d], b: [w, outer] };
    fronts = [{ ...cut, faces: fitFaces(faces, 0, w, runLength(cut)) }];
  } else {
    // A plain box; a blind corner too, its covered end drawn as a panel.
    outline = [[0, 0], [w, 0], [w, d], [0, d]];
    fronts = [{ a: [0, d], b: [w, d], faces }];
  }

  const legX = right ? w : 0;
  const on = (v: number, at: number) => Math.abs(v - at) < 0.01;
  const backs = outline.map((a, i) => {
    const b = outline[(i + 1) % outline.length];
    if (on(a[1], 0) && on(b[1], 0)) return true;
    return (kind === 'l' || kind === 'diagonal') && on(a[0], legX) && on(b[0], legX);
  });

  const straight = !kind || kind === 'blind';
  const onFloor = cabinet.cab_type !== 'wall' && !appliance;
  // An island's cabinets share one top (islandTopSlabs).
  const hasCounter = onFloor && cabinet.cab_type !== 'tall' && height < COUNTER_TOP_IN && cabinet.location !== 'island';
  return {
    cabinet,
    x: pxToIn(cabinet.x, scalePixelsPerFoot),
    z: pxToIn(cabinet.y, scalePixelsPerFoot),
    rotation: cabinet.rotation,
    bottom,
    // A range's top sits flush with the counters around it.
    height: appliance ? Math.max(height, COUNTER_TOP_IN) : height,
    outline,
    backs,
    toeKick: onFloor ? TOE_KICK_IN : 0,
    toeOutline: straight ? [[0, 0], [w, 0], [w, d - TOE_SETBACK_IN], [0, d - TOE_SETBACK_IN]] : outline,
    fronts,
    counter: !hasCounter
      ? null
      : straight
        ? [[0, 0], [w, 0], [w, d + COUNTER_OVERHANG_IN], [0, d + COUNTER_OVERHANG_IN]]
        : outline,
    appliance,
    glass: !!cabinet.has_glass_door,
    doorPattern: cabinet.door_pattern ?? null,
    sink: (() => {
      const span = sinkSpan(cabinet, presets, w);
      return span ? spanSinkLayout(span, d, sinkBowls, specialty === 'farmhouse_sink_base') : null;
    })(),
  };
}

/** `sinkBowls`: the Edit tab's sink type, for the sinks on sink bases. */
export function cabinetSolids(
  cabinets: CabinetSketchCabinet[],
  presets: PresetCatalog,
  scalePixelsPerFoot: number,
  sinkBowls: 1 | 2 = 1
): CabinetSolid[] {
  const mounts = mountHeightsIn(cabinets, presets, scalePixelsPerFoot);
  return cabinets.map((c) => cabinetSolid(c, presets, scalePixelsPerFoot, mounts.get(c.id) ?? 0, sinkBowls));
}

/** A detach & reset appliance stood up where the plan puts it. */
export interface ApplianceSolid {
  appliance: CabinetSketchAppliance;
  spec: ApplianceSpec;
  /** Back-left corner on the floor plan, inches, and the plan rotation (degrees) about it. */
  x: number;
  z: number;
  rotation: number;
  width: number;
  /** Local z of its back, and its depth: in an oven cabinet, the oven is a door on the cabinet's opening. */
  back: number;
  depth: number;
  bottom: number;
  /** How tall it stands; a chimney hood's takes in its chimney cover. */
  height: number;
  /** The cabinet it sits in or on: picking the appliance picks that cabinet. */
  hostId: string | null;
  /** A range in a range base is drawn instead of the base's own appliance box. */
  replacesHost: boolean;
  /** A counter runs over it, as over the bases beside it (a dishwasher). */
  counter: boolean;
  /** That counter is part of the perimeter's top, drawn whole (perimeterTopSlabs). */
  sharedTop?: boolean;
}

/** Tops of an OTR microwave and of a hood with no upper over them: 30" over the cooktop, and under a standard 18" upper. */
const MICROWAVE_TOP_IN = 66;
const HOOD_TOP_IN = 72;
/** Walls are drawn to the 8 ft ceiling the Front view uses; a chimney hood's cover runs up to it. */
export const WALL_HEIGHT_IN = 96;

/**
 * The detach & reset appliances in 3D: a range on the floor (in its range
 * base if it has one), a hood or OTR microwave hung under the upper over
 * it (a chimney hood on the wall, its cover up to the ceiling), an oven in
 * its cabinet's opening, a refrigerator under its upper or
 * in its cabinet, a cooktop on the counter, a disposal under the sink.
 */
export function applianceSolids(
  appliances: CabinetSketchAppliance[],
  cabinets: CabinetSketchCabinet[],
  presets: PresetCatalog,
  scalePixelsPerFoot: number
): ApplianceSolid[] {
  const inches = (px: number) => pxToIn(px, scalePixelsPerFoot);
  const mounts = mountHeightsIn(cabinets, presets, scalePixelsPerFoot);
  const byId = new Map(cabinets.map((c) => [c.id, c]));
  const uppers = cabinets.filter((c) => c.cab_type === 'wall');
  return appliances.map((appliance) => {
    const spec = applianceSpec(appliance.type);
    const host = appliance.host_id ? byId.get(appliance.host_id) : undefined;
    const hostSpecialty = host ? presets[host.preset_code]?.specialty : undefined;
    // The upper over it: its host when that is an upper, else any upper over its middle.
    const middle = middleOf(appliance);
    const over = host?.cab_type === 'wall' ? host : uppers.find((u) => onFootprint(middle, u));
    const upperBottom = over ? mounts.get(over.id) : undefined;

    let bottom = 0;
    let height = spec.height;
    let back = 0;
    let depth = inches(appliance.height);
    if (spec.mount === 'counter') {
      bottom = COUNTER_TOP_IN;
      height = 0.4;
    } else if (spec.mount === 'under_sink') {
      bottom = 12;
    } else if (spec.mount === 'oven') {
      ({ bottom, height } = ovenOpening(hostSpecialty));
      if (host) {
        back = cabinetSizeIn(host, presets, scalePixelsPerFoot).depth + 0.3;
        depth = 1.2;
      }
    } else if (spec.model === 'chimney_hood') {
      // On the wall 30" over the cooktop (lower if an upper over it leaves no
      // room), its chimney cover on up to the ceiling or to that upper.
      const ceiling = upperBottom ?? WALL_HEIGHT_IN;
      bottom = Math.min(COUNTER_TOP_IN + 30, ceiling - spec.height);
      height = ceiling - bottom;
    } else if (spec.mount === 'hung') {
      // A big wood hood starts 30" over the cooktop; the rest hang under the upper over them.
      const top = upperBottom ?? (spec.model === 'microwave' ? MICROWAVE_TOP_IN : HOOD_TOP_IN);
      bottom = spec.model === 'hood' && spec.height > 12 ? COUNTER_TOP_IN + 30 : top - spec.height;
    } else if (spec.model === 'fridge') {
      if (host && hostSpecialty === 'refrigerator_cabinet') {
        height = fridgeOpeningHeight(cabinetSizeIn(host, presets, scalePixelsPerFoot).height);
      } else if (upperBottom !== undefined) {
        height = Math.min(spec.height, upperBottom - 1);
      }
    }

    return {
      appliance,
      spec,
      x: inches(appliance.x),
      z: inches(appliance.y),
      rotation: appliance.rotation,
      width: inches(appliance.width),
      back,
      depth,
      bottom,
      height,
      hostId: host?.id ?? null,
      replacesHost:
        spec.model === 'range' && (hostSpecialty === 'range_base_slide_in' || hostSpecialty === 'range_base_drop_in'),
      counter: spec.mount === 'floor' && spec.model === 'dishwasher',
    };
  });
}

/** The plan corners of each appliance, inches, so the floor and the starting view take them in too. */
export function applianceExtent(appliances: ApplianceSolid[]): Pt2[] {
  return appliances.flatMap((a) =>
    (
      [
        [0, a.back],
        [a.width, a.back],
        [a.width, a.back + a.depth],
        [0, a.back + a.depth],
      ] as Pt2[]
    ).map((p) => toPlan(a, p))
  );
}

/** A plan point (pixels) in plan inches, as the 3D model has it. */
export const toPlanIn = (p: { x: number; y: number }, scalePixelsPerFoot: number): Pt2 => [
  pxToIn(p.x, scalePixelsPerFoot),
  pxToIn(p.y, scalePixelsPerFoot),
];
const area2 = (loop: Pt2[]) => signedArea2(loop.map(([x, y]) => ({ x, y })));

/** Point in a polygon of any shape (even-odd). */
export function inPolygon([x, z]: Pt2, loop: Pt2[]): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const [xi, zi] = loop[i];
    const [xj, zj] = loop[j];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The island countertop in one piece — the top the plan shades and
 * measures (islandTop), outlined — where the island's cabinets lay no
 * counters of their own. An island cabinet standing through it (a range)
 * is cut out of it. A dishwasher under it comes back marked sharedTop, so
 * it lays none either.
 */
export function islandTopSlabs(
  solids: CabinetSolid[],
  applianceModels: ApplianceSolid[],
  appliances: CabinetSketchAppliance[],
  walls: CabinetSketchWall[],
  presets: PresetCatalog,
  scalePixelsPerFoot: number,
  seatingOverhangIn = 0,
  /** The top's outline in plan pixels when it isn't islandTop's as laid (its corners cut: islandFinish). */
  outline?: { x: number; y: number }[][]
): { slabs: CounterSlab[]; appliances: ApplianceSolid[] } {
  const island = solids.filter((s) => s.cabinet.location === 'island' && s.cabinet.cab_type !== 'wall');
  const under = island.filter((s) => s.height < COUNTER_TOP_IN);
  if (under.length === 0) return { slabs: [], appliances: applianceModels };
  const laid =
    outline ?? islandTop(solids.map((s) => s.cabinet), appliances, walls, presets, scalePixelsPerFoot, seatingOverhangIn).outline;
  const loops = laid.map((loop) => loop.map((p) => toPlanIn(p, scalePixelsPerFoot)));
  const outer = loops.filter((l) => area2(l) > 0);
  // An island cabinet standing through the top (a range) is cut out of it.
  const through = polygonUnion(
    island.filter((s) => s.height >= COUNTER_TOP_IN).map((s) => s.outline.map((p) => toPlan(s, p)).map(([x, y]) => ({ x, y })))
  ).map((loop) => loop.map(({ x, y }) => [x, y] as Pt2));
  const holes = [...loops.filter((l) => area2(l) < 0), ...through];
  const onTop = (p: Pt2) => !holes.some((h) => inPolygon(p, h)) && outer.some((l) => inPolygon(p, l));
  // It sits on the tallest of the cabinets under it.
  const bottom = Math.max(...under.map((s) => s.height));
  return {
    slabs: outer.map((outline) => ({ outline, holes: holes.filter((h) => inPolygon(h[0], outline)), bottom })),
    appliances: applianceModels.map((a) =>
      a.counter && !a.sharedTop && onTop(toPlan(a, [a.width / 2, a.back + 1])) ? { ...a, sharedTop: true } : a
    ),
  };
}

/**
 * The perimeter countertop as the plan draws and measures it (perimeterTop),
 * in one piece per run: past the free ends and a peninsula's open back, and
 * on into the corner where a run turns at an angle. The bases and
 * dishwashers under it come back marked sharedTop, so they lay no counters
 * of their own; each still has `counter`, for the 4" backsplash on it.
 */
export function perimeterTopSlabs(
  solids: CabinetSolid[],
  applianceModels: ApplianceSolid[],
  appliances: CabinetSketchAppliance[],
  walls: CabinetSketchWall[],
  presets: PresetCatalog,
  scalePixelsPerFoot: number
): { slabs: CounterSlab[]; solids: CabinetSolid[]; appliances: ApplianceSolid[] } {
  const top = perimeterTop(solids.map((s) => s.cabinet), appliances, walls, presets, scalePixelsPerFoot);
  const loops = top.outline.map((loop) => loop.map((p) => toPlanIn(p, scalePixelsPerFoot)));
  const outer = loops.filter((l) => area2(l) > 0);
  const holes = loops.filter((l) => area2(l) < 0);
  // The piece over a point, or -1.
  const pieceAt = (p: Pt2) => (holes.some((h) => inPolygon(p, h)) ? -1 : outer.findIndex((l) => inPolygon(p, l)));
  // Each box with a counter is under the piece over the middle of its back, an inch in.
  const solidPiece = solids.map((s) =>
    s.counter ? pieceAt(toPlan(s, [Math.max(...s.outline.map(([x]) => x)) / 2, 1])) : -1
  );
  const appliancePiece = applianceModels.map((a) => (a.counter ? pieceAt(toPlan(a, [a.width / 2, a.back + 1])) : -1));
  const slabs = outer.flatMap((outline, i) => {
    const heights = [
      ...solids.filter((_, j) => solidPiece[j] === i).map((s) => s.height),
      ...applianceModels.filter((_, j) => appliancePiece[j] === i).map((a) => a.height),
    ];
    // It sits on the tallest of the boxes under it.
    return heights.length ? [{ outline, holes: holes.filter((h) => inPolygon(h[0], outline)), bottom: Math.max(...heights) }] : [];
  });
  return {
    slabs,
    solids: solids.map((s, j) => (solidPiece[j] >= 0 ? { ...s, sharedTop: true } : s)),
    appliances: applianceModels.map((a, j) => (appliancePiece[j] >= 0 ? { ...a, sharedTop: true } : a)),
  };
}

/**
 * The tapered fillers of the runs' angled joints (runJointFillers: the
 * island's and the perimeter's, a dishwasher's among them, none where both
 * backs are on a wall), stood up: on the door side, from a toe kick set
 * back like the cabinets' to the lower of the two box tops; at the backs,
 * a panel from the floor.
 */
export function runFillerSolids(
  solids: CabinetSolid[],
  appliances: CabinetSketchAppliance[],
  presets: PresetCatalog,
  scalePixelsPerFoot: number,
  walls: CabinetSketchWall[] = []
): FillerSolid[] {
  const heightOf = new Map<string, number>([
    ...solids.map((s): [string, number] => [s.cabinet.id, s.height]),
    ...appliances.map((a): [string, number] => [a.id, applianceSpec(a.type).height]),
  ]);
  return runJointFillers(
    solids.map((s) => s.cabinet),
    appliances,
    presets,
    scalePixelsPerFoot,
    walls
  ).map(({ wedge, atFront, a, b }) => {
    const [hinge, ...outer] = wedge.map((p) => toPlanIn(p, scalePixelsPerFoot));
    const outline = [hinge, ...outer];
    const height = Math.min(heightOf.get(a.id) ?? COUNTER_TOP_IN, heightOf.get(b.id) ?? COUNTER_TOP_IN);
    if (!atFront) return { outline, height, toeKick: 0, toeOutline: null };
    // The two outer corners are on the cabinets' ends, a box depth out from the hinge.
    const setBack = ([x, z]: Pt2): Pt2 => {
      const len = Math.hypot(x - hinge[0], z - hinge[1]);
      const k = len > 0 ? Math.max(len - TOE_SETBACK_IN, 0) / len : 0;
      return [hinge[0] + (x - hinge[0]) * k, hinge[1] + (z - hinge[1]) * k];
    };
    const [aOut, bOut] = [outer[0], outer[outer.length - 1]];
    const [aToe, bToe] = [setBack(aOut), setBack(bOut)];
    // A mitred front: the toe kick's two faces, set back alike, meet on their own point.
    const mitre = outer.length === 3 ? meetIn(aToe, sub2(outer[1], aOut), bToe, sub2(outer[1], bOut)) : null;
    return { outline, height, toeKick: TOE_KICK_IN, toeOutline: [hinge, aToe, ...(mitre ? [mitre] : []), bToe] };
  });
}

const sub2 = (p: Pt2, q: Pt2): Pt2 => [p[0] - q[0], p[1] - q[1]];

/** Where the line through p along u meets the line through q along v, inches; null if they run side by side. */
function meetIn(p: Pt2, u: Pt2, q: Pt2, v: Pt2): Pt2 | null {
  const den = u[0] * v[1] - u[1] * v[0];
  if (Math.abs(den) < 1e-9) return null;
  const t = ((q[0] - p[0]) * v[1] - (q[1] - p[1]) * v[0]) / den;
  return [p[0] + u[0] * t, p[1] + u[1] * t];
}

export function wallSolids(walls: CabinetSketchWall[], scalePixelsPerFoot: number): WallSolid[] {
  const inches = (px: number) => pxToIn(px, scalePixelsPerFoot);
  return walls
    .filter((wall) => Math.hypot(wall.end_x - wall.start_x, wall.end_y - wall.start_y) >= 1)
    .map((wall) => ({
      id: wall.id,
      a: [inches(wall.start_x), inches(wall.start_y)],
      b: [inches(wall.end_x), inches(wall.end_y)],
      thickness: Math.max(inches(wall.thickness || 0), 1),
    }));
}

/** A point of a cabinet's local frame on the floor plan, inches. */
export function toPlan(solid: Pick<CabinetSolid, 'x' | 'z' | 'rotation'>, [x, z]: Pt2): Pt2 {
  const r = (solid.rotation * Math.PI) / 180;
  return [solid.x + x * Math.cos(r) - z * Math.sin(r), solid.z + x * Math.sin(r) + z * Math.cos(r)];
}

/** Plan extent of the cabinets and walls (and any `extra` plan points), inches; null when there is nothing. */
export function modelBounds(
  solids: CabinetSolid[],
  walls: WallSolid[],
  extra: Pt2[] = []
): { minX: number; maxX: number; minZ: number; maxZ: number } | null {
  const pts: Pt2[] = [
    ...solids.flatMap((s) => s.outline.map((p) => toPlan(s, p))),
    ...walls.flatMap((w) => [w.a, w.b]),
    ...extra,
  ];
  if (pts.length === 0) return null;
  const xs = pts.map((p) => p[0]);
  const zs = pts.map((p) => p[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs) };
}

/**
 * The way most of the doors face, on the plan (unit vector), weighted by
 * cabinet width — where the camera stands to look at the kitchen from the
 * front. Straight down the screen when there is no clear answer.
 */
export function mainFacing(solids: CabinetSolid[]): Pt2 {
  let fx = 0;
  let fz = 0;
  for (const s of solids) {
    const r = (s.rotation * Math.PI) / 180;
    const w = s.outline.reduce((m, [x]) => Math.max(m, x), 0);
    fx += -Math.sin(r) * w;
    fz += Math.cos(r) * w;
  }
  const len = Math.hypot(fx, fz);
  return len < 1e-6 ? [0, 1] : [fx / len, fz / len];
}

// ---------------------------------------------------------------------------
// The island finished: corners cut, panels on the sides that show, posts
// ---------------------------------------------------------------------------

/** A piece of the island's finish, plan inches, stood up between y0 and y1; `edges` false for fine detail (beadboard grooves). */
export interface DecorPrism {
  outline: Pt2[];
  y0: number;
  y1: number;
  surface: 'face' | 'toe' | 'box';
  edges?: boolean;
}

/** A shaker frame's stiles and top rail, its base, and a beadboard cap and base, inches. */
const STILE_IN = 2.5;
const BASE_IN = 4;
const CAP_IN = 2;
/** The finished panel's skin over the box side, and the frames / cap / base on it, inches out from the box. */
const SKIN_IN = 0.25;
const FRAME_IN = 0.75;
const GROOVE_EVERY_IN = 2;

/** A solid's outline and toe kick less the island's clipped corners that reach it (cuts in plan pixels). */
function cutSolid(solid: CabinetSolid, shape: IslandShape, scalePx: number): CabinetSolid {
  const cuts = localCuts(solid.cabinet, shape.cuts);
  if (cuts.length === 0) return solid;
  const k = pxToIn(1, scalePx);
  const clip = (pts: Pt2[]) => {
    let poly = pts.map(([x, z]) => ({ x, y: z }));
    for (const { p, n } of cuts) poly = clipHalfPlane(poly, { x: p.x * k, y: p.y * k }, n);
    return poly.map(({ x, y }) => [x, y] as Pt2);
  };
  const outline = clip(solid.outline);
  const on = (v: number) => Math.abs(v) < 0.01;
  return {
    ...solid,
    outline,
    backs: outline.map((a, i) => {
      const b = outline[(i + 1) % outline.length];
      return on(a[1]) && on(b[1]);
    }),
    toeOutline: clip(solid.toeOutline),
  };
}

/** The finished panels on the island's sides that show, and its posts, in plan inches up to `height` (the boxes' top). */
export function islandDecor(shape: IslandShape, style: IslandDesign['style'], scalePx: number, height: number): DecorPrism[] {
  const inch = (p: { x: number; y: number }): Pt2 => toPlanIn(p, scalePx);
  const out: DecorPrism[] = [];
  for (const f of shape.faces) {
    const a = inch(f.a);
    const b = inch(f.b);
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 1) continue;
    const u: Pt2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const n: Pt2 = [f.out.x, f.out.y];
    const at = (t: number, o: number): Pt2 => [a[0] + u[0] * t + n[0] * o, a[1] + u[1] * t + n[1] * o];
    const strip = (t0: number, t1: number, o0: number, o1: number): Pt2[] => [at(t0, o0), at(t1, o0), at(t1, o1), at(t0, o1)];
    if (style === 'flat') {
      // Flat is the boxes' own finished sides; where a dishwasher's back or side is the face, a flat panel like
      // them, over a toe band like theirs.
      const k = pxToIn(1, scalePx);
      for (const [t0, t1] of f.bare) {
        const outline = strip(t0 * k, t1 * k, 0, SKIN_IN);
        out.push({ outline, y0: 0, y1: TOE_KICK_IN, surface: 'toe', edges: false });
        out.push({ outline, y0: TOE_KICK_IN, y1: height, surface: 'box' });
      }
      continue;
    }
    out.push({ outline: strip(0, length, 0, SKIN_IN), y0: 0, y1: height, surface: 'face' });
    if (style === 'shaker') {
      const k = pxToIn(1, scalePx);
      const stops = [0, ...f.breaks.map((t) => t * k), length];
      out.push({ outline: strip(0, length, SKIN_IN, FRAME_IN), y0: 0, y1: BASE_IN, surface: 'face' });
      out.push({ outline: strip(0, length, SKIN_IN, FRAME_IN), y0: height - STILE_IN, y1: height, surface: 'face' });
      for (let i = 0; i + 1 < stops.length; i++) {
        const [s0, s1] = [stops[i], stops[i + 1]];
        const stile = Math.min(STILE_IN, (s1 - s0) / 3);
        out.push({ outline: strip(s0, s0 + stile, SKIN_IN, FRAME_IN), y0: BASE_IN, y1: height - STILE_IN, surface: 'face' });
        out.push({ outline: strip(s1 - stile, s1, SKIN_IN, FRAME_IN), y0: BASE_IN, y1: height - STILE_IN, surface: 'face' });
      }
    } else {
      out.push({ outline: strip(0, length, SKIN_IN, FRAME_IN), y0: 0, y1: BASE_IN, surface: 'face' });
      out.push({ outline: strip(0, length, SKIN_IN, FRAME_IN), y0: height - CAP_IN, y1: height, surface: 'face' });
      for (let t = GROOVE_EVERY_IN; t < length - 1; t += GROOVE_EVERY_IN) {
        out.push({ outline: strip(t - 0.08, t + 0.08, SKIN_IN, SKIN_IN + 0.04), y0: BASE_IN, y1: height - CAP_IN, surface: 'toe', edges: false });
      }
    }
  }
  for (const post of shape.posts) {
    const c = inch(post.center);
    const square = post.outline.map(inch);
    const grown = (by: number) => square.map(([x, z]) => [c[0] + (x - c[0]) * by, c[1] + (z - c[1]) * by] as Pt2);
    out.push({ outline: square, y0: 0, y1: height, surface: 'face' });
    // A plinth at the floor and a collar under the top.
    const wider = (POST_IN + 0.5) / POST_IN;
    out.push({ outline: grown(wider), y0: 0, y1: BASE_IN + 0.5, surface: 'face' });
    out.push({ outline: grown(wider), y0: height - 1.5, y1: height, surface: 'face' });
  }
  return out;
}

/**
 * The island as the 3D view draws it, finished as `design` says: its
 * cabinets cut at clipped corners, its top in one piece with those corners
 * cut and rounded (`top`, plan pixels, before the cuts: the plan's outline),
 * and its panels and posts. Its angled joints' fillers are the runs' (runFillerSolids).
 */
export function islandModel(
  solids: CabinetSolid[],
  applianceModels: ApplianceSolid[],
  appliances: CabinetSketchAppliance[],
  walls: CabinetSketchWall[],
  presets: PresetCatalog,
  scalePixelsPerFoot: number,
  design: IslandDesign = PLAIN_ISLAND
): {
  solids: CabinetSolid[];
  slabs: CounterSlab[];
  appliances: ApplianceSolid[];
  decor: DecorPrism[];
} {
  const cabinets = solids.map((s) => s.cabinet);
  const shape = islandShape(cabinets, scalePixelsPerFoot, design, {
    walls,
    appliances,
    presets,
    top: islandTop(cabinets, appliances, walls, presets, scalePixelsPerFoot, design.seatingIn).outline,
  });
  const cut = solids.map((s) => (s.cabinet.location === 'island' ? cutSolid(s, shape, scalePixelsPerFoot) : s));
  const under = cut.filter((s) => s.cabinet.location === 'island' && s.cabinet.cab_type !== 'wall' && s.height < COUNTER_TOP_IN);
  const height = under.length ? Math.max(...under.map((s) => s.height)) : 34.5;
  const top = islandTopSlabs(cut, applianceModels, appliances, walls, presets, scalePixelsPerFoot, design.seatingIn, shape.top);
  return {
    solids: cut,
    slabs: top.slabs,
    appliances: top.appliances,
    decor: islandDecor(shape, design.style, scalePixelsPerFoot, height),
  };
}
