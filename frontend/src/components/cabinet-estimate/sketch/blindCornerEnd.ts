/**
 * Which end of a blind corner is blind, worked out from the plan: the end
 * the other run covers, a cabinet (or, for a base, an appliance standing on
 * the floor) set against its front there. Whenever a blind corner, or what
 * covers its end, is placed, moved, turned or changed, the blind corner
 * takes that end. When neither end is covered, or both are, it keeps the end
 * it has, so one turned by hand stays as it is.
 *
 * Pure, so it is tested without a canvas.
 */

import type { CabinetSketchAppliance, CabinetSketchCabinet } from '../../../types/cabinetSketch';
import { cornerFootprint, inToPx, pointOnCabinet } from './cabinetSketchLayout';
import type { PresetCatalog } from './cabinetSketchLayout';
import { applianceSpec } from './sketchAppliances';

type Side = 'left' | 'right';
type CabinetPatch = Partial<CabinetSketchCabinet> & { id: string };

/** How far in front of a blind corner's front to look for the run covering its end, inches. */
const COVER_PROBE_IN = 3;

type Pose = Pick<CabinetSketchCabinet, 'x' | 'y' | 'width' | 'height' | 'rotation'>;

/** Whether a plan point lies on a cabinet's or an appliance's footprint. */
function onPose(p: { x: number; y: number }, c: Pose): boolean {
  const r = (c.rotation * Math.PI) / 180;
  const [dx, dy] = [p.x - c.x, p.y - c.y];
  const along = dx * Math.cos(r) + dy * Math.sin(r);
  const toFront = -dx * Math.sin(r) + dy * Math.cos(r);
  return along >= 0 && along <= c.width && toFront >= 0 && toFront <= c.height;
}

/**
 * The end of a blind corner the other run covers, and what covers it; null
 * when it isn't a blind corner, or neither end is covered, or both are.
 */
export function coveredBlindEnd(
  cabinet: CabinetSketchCabinet,
  cabinets: CabinetSketchCabinet[],
  appliances: CabinetSketchAppliance[],
  presets: PresetCatalog,
  scalePixelsPerFoot: number
): { side: Side; by: string } | null {
  const shape = cornerFootprint(cabinet, presets, scalePixelsPerFoot);
  if (shape?.kind !== 'blind') return null;
  // An upper is covered by the uppers (or a tall) of the run in front of its end; a base by what stands on the floor.
  const wall = cabinet.cab_type === 'wall';
  const covers = [
    ...cabinets.filter((c) => c.id !== cabinet.id && (wall ? c.cab_type !== 'base' : c.cab_type !== 'wall')),
    ...(wall ? [] : appliances.filter((a) => !a.host_id && applianceSpec(a.type).mount === 'floor')),
  ];
  const ahead = cabinet.height + inToPx(COVER_PROBE_IN, scalePixelsPerFoot);
  const coverAt = (x: number) => {
    const p = pointOnCabinet(cabinet, x, ahead);
    return covers.find((c) => onPose(p, c))?.id ?? null;
  };
  // The middle of each end's blind length.
  const left = coverAt(shape.blind / 2);
  const right = coverAt(cabinet.width - shape.blind / 2);
  if (left && !right) return { side: 'left', by: left };
  if (right && !left) return { side: 'right', by: right };
  return null;
}

const poseOf = (c: CabinetSketchCabinet) => [c.x, c.y, c.rotation, c.width, c.height, c.preset_code, c.cab_type].join('|');

/**
 * The blind ends a change to the plan settles: for each blind corner that
 * moved (or is new), or whose end something that moved now covers, its
 * corner_side when that isn't the end it has.
 */
export function settleBlindEnds(
  before: CabinetSketchCabinet[],
  after: CabinetSketchCabinet[],
  appliances: CabinetSketchAppliance[],
  presets: PresetCatalog,
  scalePixelsPerFoot: number
): CabinetPatch[] {
  const was = new Map(before.map((c) => [c.id, poseOf(c)]));
  const moved = new Set(after.filter((c) => was.get(c.id) !== poseOf(c)).map((c) => c.id));
  if (moved.size === 0) return [];
  const patches: CabinetPatch[] = [];
  for (const c of after) {
    const covered = coveredBlindEnd(c, after, appliances, presets, scalePixelsPerFoot);
    if (!covered || !(moved.has(c.id) || moved.has(covered.by))) continue;
    if (covered.side !== (c.corner_side ?? 'left')) patches.push({ id: c.id, corner_side: covered.side });
  }
  return patches;
}

/** The cabinets with these patches laid over them, as the sketch's state does. */
export function withPatches(cabinets: CabinetSketchCabinet[], patches: CabinetPatch[]): CabinetSketchCabinet[] {
  return patches.reduce((cs, p) => cs.map((c) => (c.id === p.id ? { ...c, ...p } : c)), cabinets);
}
