/**
 * The oven in an oven cabinet is detached and reset with the cabinets, like
 * any appliance in the way: each oven cabinet (a double oven cabinet holds
 * one double oven, a single unit) puts a wall oven on the Appliance Detach &
 * Reset list, and the Sketch draws the list's ovens in their cabinets.
 *
 * Pure, so it is tested without the page.
 */

import type { SpecialtyType } from '../../types/cabinetEstimate';
import { APPLIANCE_SPECS } from './sketch/sketchAppliances';

type ApplianceRow = { type: string; qty: number };

/** The cabinets that hold a wall oven. */
const OVEN_CABINETS: SpecialtyType[] = APPLIANCE_SPECS.wall_oven.hosts;

/**
 * What the form needs for the oven cabinets among `boxes`: Appliance Detach
 * & Reset on, and as many wall ovens as there are oven cabinets. Only ever
 * adds, so a list with more ovens, or anything else on it, stays; `null`
 * when the form already has them.
 */
export function ovenDetachReset(
  boxes: { specialty_type?: SpecialtyType | null; qty: number }[],
  includeApplianceRr: boolean | undefined,
  applianceList: ApplianceRow[] | undefined
): { include_appliance_rr?: true; appliance_list?: ApplianceRow[] } | null {
  const ovens = boxes
    .filter((b) => !!b.specialty_type && OVEN_CABINETS.includes(b.specialty_type))
    .reduce((n, b) => n + Math.max(0, Math.floor(b.qty || 0)), 0);
  if (ovens === 0) return null;
  const list = applianceList ?? [];
  const listed = list.filter((a) => a.type === 'wall_oven').reduce((n, a) => n + (a.qty || 0), 0);
  const patch: { include_appliance_rr?: true; appliance_list?: ApplianceRow[] } = {};
  if (!includeApplianceRr) patch.include_appliance_rr = true;
  if (listed < ovens) {
    patch.appliance_list = list.some((a) => a.type === 'wall_oven')
      ? list.map((a) => (a.type === 'wall_oven' ? { ...a, qty: ovens } : a))
      : [...list, { type: 'wall_oven', qty: ovens }];
  }
  return Object.keys(patch).length > 0 ? patch : null;
}
