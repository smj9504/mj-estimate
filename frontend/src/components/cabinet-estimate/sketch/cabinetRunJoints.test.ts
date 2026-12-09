import { describe, it, expect } from 'vitest';
import { dishwashersInRuns } from './cabinetCountertop';
import { runAngledJoints, runJointFillers } from './cabinetRunJoints';
import { countAngledJoints, pointOnCabinet, type PresetCatalog } from './cabinetSketchLayout';
import type { CabinetLocation } from '../../../types/cabinetEstimate';
import type { CabinetSketchAppliance, CabinetSketchCabinet } from '../../../types/cabinetSketch';

const SCALE = 24; // px per foot: 1" = 2 px
const px = (inches: number) => inches * 2;
const PRESETS: PresetCatalog = {
  B30: { width: 30, height: 34.5 },
  B18: { width: 18, height: 34.5 },
  T2484: { width: 24, height: 84 },
};

const cab = (id: string, code: string, xIn: number, rotation = 0, location: CabinetLocation = 'island'): CabinetSketchCabinet => ({
  id,
  preset_code: code,
  cab_type: code.startsWith('T') ? 'tall' : 'base',
  x: px(xIn),
  y: 0,
  width: px(PRESETS[code].width),
  height: px(24),
  rotation,
  label: code,
  location,
});
const dw = (xIn: number, yIn = 0): CabinetSketchAppliance => ({
  id: 'dw',
  type: 'dishwasher',
  x: px(xIn),
  y: px(yIn),
  width: px(24),
  height: px(24),
  rotation: 0,
  host_id: null,
});
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 0.01;

// A B30, a dishwasher, and a B18 turned 45° toward the backs at the dishwasher's right end:
// the B18's back corner on the dishwasher's, its doors turned away, a wedge open at the fronts.
const layout = (location: CabinetLocation) => ({
  cabinets: [cab('a', 'B30', 0, 0, location), cab('e', 'B18', 54, -45, location)],
  appliances: [dw(30)],
});

describe('dishwashersInRuns', () => {
  it('takes a dishwasher with a base at an end, as a box of that base\'s location', () => {
    for (const location of ['island', 'perimeter'] as const) {
      const { cabinets, appliances } = layout(location);
      const [box, ...rest] = dishwashersInRuns(cabinets, appliances, PRESETS, SCALE);
      expect(rest).toHaveLength(0);
      expect(box).toMatchObject({ id: 'dw', location, x: px(30), width: px(24), height: px(24) });
    }
  });

  it('takes one joined to a base only at an angle, and none standing apart or beside a tall', () => {
    // Nothing at its left end: only the angled B18 at its right.
    expect(dishwashersInRuns([cab('e', 'B18', 54, -45)], [dw(30)], PRESETS, SCALE)).toHaveLength(1);
    // 6" from the nearest base.
    expect(dishwashersInRuns([cab('a', 'B30', 0)], [dw(36)], PRESETS, SCALE)).toHaveLength(0);
    // Beside a tall pantry: no top runs on from it.
    expect(dishwashersInRuns([cab('t', 'T2484', 6)], [dw(30)], PRESETS, SCALE)).toHaveLength(0);
  });
});

describe('the runs\' angled joints', () => {
  it('count a dishwasher joined to a cabinet at an angle, the island\'s and the perimeter\'s alike', () => {
    for (const location of ['island', 'perimeter'] as const) {
      const { cabinets, appliances } = layout(location);
      // The cabinets alone have none: the dishwasher stands between them.
      expect(countAngledJoints(cabinets, SCALE)).toBe(0);
      const joints = runAngledJoints(cabinets, appliances, PRESETS, SCALE);
      expect(joints).toHaveLength(1);
      expect([joints[0].a.id, joints[0].b.id].sort()).toEqual(['dw', 'e']);
      expect(joints[0].opensBack).toBe(false);
    }
  });

  it('fill the wedge between the dishwasher and the cabinet on the door side', () => {
    for (const location of ['island', 'perimeter'] as const) {
      const { cabinets, appliances } = layout(location);
      const [filler, ...rest] = runJointFillers(cabinets, appliances, PRESETS, SCALE);
      expect(rest).toHaveLength(0);
      expect(filler.atFront).toBe(true);
      // From the backs' shared corner out to the dishwasher's front corner and the B18's.
      const [hinge, ...outer] = filler.wedge;
      expect(near(hinge, { x: px(54), y: 0 })).toBe(true);
      const dwFront = { x: px(54), y: px(24) };
      const b18Front = pointOnCabinet(cabinets[1], 0, cabinets[1].height);
      expect(outer.some((p) => near(p, dwFront))).toBe(true);
      expect(outer.some((p) => near(p, b18Front))).toBe(true);
    }
  });

  it('still count and fill two cabinets joined at an angle, on the perimeter as in an island', () => {
    for (const location of ['island', 'perimeter'] as const) {
      const cabinets = [cab('a', 'B30', 0, 0, location), cab('b', 'B30', 30, -45, location)];
      expect(runAngledJoints(cabinets, [], PRESETS, SCALE)).toHaveLength(countAngledJoints(cabinets, SCALE));
      expect(runJointFillers(cabinets, [], PRESETS, SCALE)).toHaveLength(1);
    }
  });
});
