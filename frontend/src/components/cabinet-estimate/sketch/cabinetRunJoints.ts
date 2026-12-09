/**
 * The angled joints of the floor runs as built, and the tapered filler in
 * each: floor cabinets joined end to end at an angle (angledJointsAmong),
 * and a dishwasher standing in a run (dishwashersInRuns) joined at an angle
 * to the cabinet beside it. Each leaves a wedge between the two boxes —
 * on the door side when the run turns toward the backs, at the backs when
 * it turns the other way — taken up by an angled filler, and the top over
 * it takes an angled cut: what the Edit tab's Angled Joints bills. An
 * island's joints and the perimeter's are the same.
 *
 * Pure, plan pixels, like cabinetSketchLayout.
 */

import type { CabinetSketchAppliance, CabinetSketchCabinet } from '../../../types/cabinetSketch';
import { dishwashersInRuns } from './cabinetCountertop';
import { angledJointsAmong, jointFillersAmong, type AngledJoint, type JointFiller, type PresetCatalog } from './cabinetSketchLayout';

/** The boxes on the floor a run is made of: the floor cabinets, and the dishwashers standing in their runs. */
export function runBoxes(
  cabinets: CabinetSketchCabinet[],
  appliances: CabinetSketchAppliance[],
  presets: PresetCatalog,
  scalePx: number
): CabinetSketchCabinet[] {
  return [...cabinets.filter((c) => c.cab_type !== 'wall'), ...dishwashersInRuns(cabinets, appliances, presets, scalePx)];
}

/** The runs' angled joints, a dishwasher's among them: each an angled filler and fitting, and a cut in the top. */
export function runAngledJoints(
  cabinets: CabinetSketchCabinet[],
  appliances: CabinetSketchAppliance[],
  presets: PresetCatalog,
  scalePx: number
): AngledJoint[] {
  return angledJointsAmong(runBoxes(cabinets, appliances, presets, scalePx), scalePx);
}

/** The tapered filler in each of the runs' angled joints, the island's and the perimeter's. */
export function runJointFillers(
  cabinets: CabinetSketchCabinet[],
  appliances: CabinetSketchAppliance[],
  presets: PresetCatalog,
  scalePx: number
): JointFiller[] {
  return jointFillersAmong(runBoxes(cabinets, appliances, presets, scalePx), scalePx);
}
