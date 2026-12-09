import { describe, it, expect } from 'vitest';
import { dishwashersInRuns, perimeterTop } from './cabinetCountertop';
import { runAngledJoints, runJointFillers } from './cabinetRunJoints';
import { countAngledJoints, pointOnCabinet, type PresetCatalog } from './cabinetSketchLayout';
import type { CabinetLocation } from '../../../types/cabinetEstimate';
import type { CabinetSketchAppliance, CabinetSketchCabinet, CabinetSketchWall } from '../../../types/cabinetSketch';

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

describe('the filler, shaped as the top turns', () => {
  // A B30 with a B18 turned 45° toward its front at its right end, the two front corners meeting at (30", 24"):
  // the wedge opens at the backs, as two cabinets along a wall that turns 45° leave it.
  const r = Math.PI / 4;
  const a = cab('a', 'B30', 0, 0, 'perimeter');
  const b = { ...cab('b', 'B18', 0, 45, 'perimeter'), x: px(30 + 24 * Math.sin(r)), y: px(24 - 24 * Math.cos(r)) };
  // The two backs, carried on past the joint, meet on the B30's back line, 24" x tan 22.5° past its end.
  const mitre = { x: px(30 + 24 * Math.tan(Math.PI / 8)), y: 0 };
  const wall = (id: string, from: { x: number; y: number }, to: { x: number; y: number }): CabinetSketchWall => ({
    id,
    start_x: from.x,
    start_y: from.y,
    end_x: to.x,
    end_y: to.y,
    thickness: px(4),
    color: '#000',
    length_ft: 0,
  });
  // Each wall's face on a cabinet's back: its middle line 2" behind.
  const behindA = wall('wa', { x: px(-20), y: px(-2) }, { x: mitre.x, y: px(-2) });
  const behindB = wall(
    'wb',
    pointOnCabinet(b, px(-10), px(-2)),
    pointOnCabinet(b, px(40), px(-2))
  );

  it('runs out to where the backs meet, as the countertop does', () => {
    const [filler, ...rest] = runJointFillers([a, b], [], PRESETS, SCALE);
    expect(rest).toHaveLength(0);
    expect(filler.atFront).toBe(false);
    const [hinge, aBack, point, bBack] = filler.wedge;
    expect(filler.wedge).toHaveLength(4);
    expect(near(hinge, { x: px(30), y: px(24) })).toBe(true);
    expect(near(aBack, { x: px(30), y: 0 })).toBe(true);
    expect(near(point, mitre)).toBe(true);
    expect(near(bBack, pointOnCabinet(b, 0, 0))).toBe(true);
    // With no walls drawn the perimeter top runs into the same corner.
    const top = perimeterTop([a, b], [], [], PRESETS, SCALE);
    expect(top.outline.flat().some((p) => near(p, mitre))).toBe(true);
  });

  it('turns the door side the same way, and cuts straight across a turn too sharp for a point', () => {
    // The dishwasher and the B18 turned toward the backs: the fronts meet 24" x tan 22.5° past the dishwasher.
    const { cabinets, appliances } = layout('perimeter');
    const [filler] = runJointFillers(cabinets, appliances, PRESETS, SCALE);
    expect(filler.wedge).toHaveLength(4);
    expect(near(filler.wedge[2], { x: px(54 + 24 * Math.tan(Math.PI / 8)), y: px(24) })).toBe(true);
    // Turned 120°: the point would be a spike 48" out; straight across from front corner to front corner.
    const sharp = [cab('a', 'B30', 0, 0, 'perimeter'), cab('s', 'B18', 30, -120, 'perimeter')];
    const [cut] = runJointFillers(sharp, [], PRESETS, SCALE);
    expect(cut.wedge).toHaveLength(3);
  });

  it('is left out where both backs stand on a wall, though the joint still counts', () => {
    expect(runJointFillers([a, b], [], PRESETS, SCALE, [behindA, behindB])).toEqual([]);
    expect(runAngledJoints([a, b], [], PRESETS, SCALE)).toHaveLength(1);
    // A wall behind only one of them, or walls drawn elsewhere: the wedge shows, and is filled.
    expect(runJointFillers([a, b], [], PRESETS, SCALE, [behindA])).toHaveLength(1);
    const away = wall('far', { x: px(0), y: px(200) }, { x: px(100), y: px(200) });
    expect(runJointFillers([a, b], [], PRESETS, SCALE, [away])).toHaveLength(1);
    // A wedge on the door side is filled whatever stands behind.
    const { cabinets, appliances } = layout('perimeter');
    const backWall = wall('back', { x: px(-20), y: px(-2) }, { x: px(120), y: px(-2) });
    expect(runJointFillers(cabinets, appliances, PRESETS, SCALE, [backWall])).toHaveLength(1);
  });
});
