/**
 * The Edit tab's counts that follow the plan as drawn. While the plan can
 * count one, its field is read-only ("From the Sketch"): change the drawing
 * to change it. Until then it is typed in by hand.
 *
 * - The countertops' Angled corners and Angled Joints: once cabinets are drawn.
 * - Trim & Finished Panels and the Peninsula Back Panel: once walls are drawn
 *   too. Without walls every run end reads as open and every base's back as
 *   on a wall, so those counts would be wrong.
 *
 * The page counts it from the saved sketch when it opens (the Sketch tab
 * need not be opened), and the Sketch counts it live from what it has
 * already measured, so the two go by the same rules here.
 *
 * Pure, like the takeoffs it gathers.
 */

import type { CabinetSketchAppliance, CabinetSketchCabinet, CabinetSketchWall } from '../../../types/cabinetSketch';
import { islandTop, perimeterTop, type PlanAngledCorners } from './cabinetCountertop';
import type { PresetCatalog } from './cabinetSketchLayout';
import { runAngledJoints } from './cabinetRunJoints';
import { takeoffTrim, type TrimCounts } from './cabinetTrimTakeoff';

export interface PlanTakeoff {
  /** The perimeter top's and the island top's angled corners. */
  corners: PlanAngledCorners;
  /** Floor cabinets, or a dishwasher in a run and the cabinet beside it, joined at an angle other than 90° (runAngledJoints). */
  angledJoints: number;
  /** Fillers and finished panels; null until walls are drawn. */
  trim: TrimCounts | null;
  /** A peninsula's open back panel, SF; null until walls are drawn. */
  peninsulaBackSf: number | null;
}

/** What the plan has measured, for planTakeoffOf. */
export interface PlanMeasures {
  cabinetCount: number;
  wallCount: number;
  perimeterCorners: number;
  islandCorners: number;
  angledJoints: number;
  trim: TrimCounts;
  peninsulaBackSf: number;
}

/** The takeoff from measures already made (the Sketch has them at hand); null with no cabinets drawn. */
export function planTakeoffOf(m: PlanMeasures): PlanTakeoff | null {
  if (m.cabinetCount === 0) return null;
  const walled = m.wallCount > 0;
  return {
    corners: { perimeter: m.perimeterCorners, island: m.islandCorners },
    angledJoints: m.angledJoints,
    trim: walled ? m.trim : null,
    peninsulaBackSf: walled ? m.peninsulaBackSf : null,
  };
}

/** The takeoff of a plan, measured here; null with no cabinets drawn, so counts typed in by hand stay. */
export function planTakeoff(
  cabinets: CabinetSketchCabinet[],
  appliances: CabinetSketchAppliance[],
  walls: CabinetSketchWall[],
  presets: PresetCatalog,
  scalePx: number
): PlanTakeoff | null {
  if (cabinets.length === 0) return null;
  const top = perimeterTop(cabinets, appliances, walls, presets, scalePx);
  return planTakeoffOf({
    cabinetCount: cabinets.length,
    wallCount: walls.length,
    perimeterCorners: top.angledCorners,
    islandCorners: islandTop(cabinets, appliances, walls, presets, scalePx).angledCorners,
    angledJoints: runAngledJoints(cabinets, appliances, presets, scalePx).length,
    trim: takeoffTrim(cabinets, appliances, walls, presets, scalePx).counts,
    peninsulaBackSf: top.openBackSf,
  });
}

/** The Edit tab's fields the takeoff fills, by form field name: only those the plan counts. */
export function planTakeoffFields(t: PlanTakeoff): Record<string, number> {
  return {
    countertop_angled_corners: t.corners.perimeter,
    island_countertop_angled_corners: t.corners.island,
    angled_joint_count: t.angledJoints,
    ...(t.trim ?? {}),
    ...(t.peninsulaBackSf !== null ? { peninsula_back_panel_sqft: t.peninsulaBackSf } : {}),
  };
}
