import { describe, it, expect } from 'vitest';
import { planTakeoff, planTakeoffFields } from './cabinetPlanTakeoff';
import { perimeterTop } from './cabinetCountertop';
import { countAngledJoints, type PresetCatalog } from './cabinetSketchLayout';
import type { CabinetSketchAppliance, CabinetSketchCabinet, CabinetSketchWall } from '../../../types/cabinetSketch';

const SCALE = 20; // px per foot: 1" = 5/3 px
const px = (inches: number) => (inches / 12) * SCALE;
const PRESETS: PresetCatalog = {
  B30: { width: 30, height: 34.5 },
};

const cab = (id: string, x: number, y: number, rotation = 0, over: Partial<CabinetSketchCabinet> = {}): CabinetSketchCabinet => ({
  id,
  preset_code: 'B30',
  cab_type: 'base',
  x,
  y,
  width: px(30),
  height: px(24),
  rotation,
  label: 'B30',
  location: 'perimeter',
  width_in: 30,
  height_in: 34.5,
  ...over,
});
/** A wall 4" thick whose face is the line from (sx, sy) to (ex, ey), standing on its left as you go from start to end. */
const wall = (id: string, sx: number, sy: number, ex: number, ey: number): CabinetSketchWall => {
  const len = Math.hypot(ex - sx, ey - sy);
  const [nx, ny] = [((ey - sy) / len) * px(2), (-(ex - sx) / len) * px(2)];
  return { id, start_x: sx + nx, start_y: sy + ny, end_x: ex + nx, end_y: ey + ny, thickness: px(4), color: '#333', length_ft: 0 };
};
const takeoff = (cabinets: CabinetSketchCabinet[], walls: CabinetSketchWall[] = []) =>
  planTakeoff(cabinets, [], walls, PRESETS, SCALE);

// Two bases on the north wall, the west wall at their left end, open at the right.
const run = [cab('a', 0, 0), cab('b', px(30), 0)];
const walls = [wall('n', -100, 0, 300, 0), wall('w', 0, px(30), 0, 0)];

describe('planTakeoff', () => {
  it('counts nothing with nothing drawn, so counts typed in by hand stay', () => {
    expect(takeoff([])).toBeNull();
    expect(takeoff([], walls)).toBeNull();
  });

  it("counts the tops' angled corners and the angled joints from the cabinets alone", () => {
    // A perimeter run turning 45° away from the room, and an island with one angled joint.
    const a = cab('a', 0, 0);
    const b = cab('b', a.width, 0, -45);
    const ia = cab('ia', 0, 300, 0, { location: 'island' });
    const ib = cab('ib', ia.width, 300, -45, { location: 'island' });
    const t = takeoff([a, b, ia, ib])!;
    expect(t.corners).toEqual({ perimeter: 1, island: 1 });
    expect(t.angledJoints).toBe(countAngledJoints([a, b, ia, ib], SCALE));
    expect(t.angledJoints).toBeGreaterThan(0);
    expect(takeoff([a, cab('c', a.width, 0)])).toMatchObject({ corners: { perimeter: 0, island: 0 }, angledJoints: 0 });
  });

  it("counts the angled corner and the angled joint across a dishwasher in the island", () => {
    // An island base, a dishwasher, and a base turned 45° at the end: the joint is the dishwasher's and the turned base's.
    const ia = cab('ia', 0, 300, 0, { location: 'island' });
    const ib = cab('ib', px(54), 300, -45, { location: 'island' });
    const dw: CabinetSketchAppliance = { id: 'dw', type: 'dishwasher', x: px(30), y: 300, width: px(24), height: px(24), rotation: 0, host_id: null };
    const t = planTakeoff([ia, ib], [dw], [], PRESETS, SCALE)!;
    expect(t.corners).toEqual({ perimeter: 0, island: 1 });
    // The joint is an angled joint too: an angled filler in its wedge, billed like a cabinet's.
    expect(t.angledJoints).toBe(1);
    expect(countAngledJoints([ia, ib], SCALE)).toBe(0);
  });

  it('leaves the trim and the peninsula back to be typed in until walls are drawn', () => {
    const t = takeoff(run)!;
    expect(t.trim).toBeNull();
    expect(t.peninsulaBackSf).toBeNull();
    const fields = planTakeoffFields(t);
    expect(Object.keys(fields).sort()).toEqual(['angled_joint_count', 'countertop_angled_corners', 'island_countertop_angled_corners']);
  });

  it('counts the trim and the peninsula back once walls are drawn', () => {
    expect(takeoff(run, walls)!.trim).toEqual({
      filler_count: 1, // against the west wall
      end_panel_base: 1, // the open right end
      end_panel_wall: 0,
      end_panel_tall: 0,
      end_panel_refrigerator: 0,
      dishwasher_return_panel_count: 0,
    });
    expect(takeoff(run, walls)!.peninsulaBackSf).toBe(0);

    // A peninsula off the north wall, its back to the east with nothing behind it.
    const peninsula = [...run, cab('p1', 200, 0, 90), cab('p2', 200, px(30), 90)];
    const t = takeoff(peninsula, walls)!;
    expect(t.peninsulaBackSf).toBe(perimeterTop(peninsula, [], walls, PRESETS, SCALE).openBackSf);
    expect(t.peninsulaBackSf).toBeCloseTo((60 * 34.5) / 144, 1);

    const fields = planTakeoffFields(t);
    expect(fields).toMatchObject({ ...t.trim, peninsula_back_panel_sqft: t.peninsulaBackSf, angled_joint_count: 0 });
  });
});
