import { describe, it, expect } from 'vitest';
import { islandTop, perimeterTop } from './cabinetCountertop';
import { islandTopAngledCorners, pointOnCabinet } from './cabinetSketchLayout';
import type { PresetCatalog } from './cabinetSketchLayout';
import type { CabinetSketchAppliance, CabinetSketchCabinet, CabinetSketchWall } from '../../../types/cabinetSketch';

const SCALE = 20; // px per foot: 1" = 5/3 px
const px = (inches: number) => (inches / 12) * SCALE;
const PRESETS: PresetCatalog = {
  B18: { width: 18, height: 34.5 },
  B30: { width: 30, height: 34.5 },
  B36: { width: 36, height: 34.5 },
  BBC45: { width: 45, height: 34.5, specialty: 'blind_corner' },
  RB30S: { width: 30, height: 34.5, specialty: 'range_base_slide_in' },
  P2484: { width: 24, height: 84 },
};

const cab = (id: string, code: string, x: number, y: number, rotation = 0, over: Partial<CabinetSketchCabinet> = {}): CabinetSketchCabinet => ({
  id,
  preset_code: code,
  cab_type: code.startsWith('P') ? 'tall' : 'base',
  x,
  y,
  width: px(PRESETS[code].width),
  height: px(24),
  rotation,
  label: code,
  location: 'perimeter',
  width_in: PRESETS[code].width,
  height_in: PRESETS[code].height,
  ...over,
});
/** A wall 4" thick whose face is the line from (sx, sy) to (ex, ey), standing on its left as you go from start to end. */
const wall = (id: string, sx: number, sy: number, ex: number, ey: number): CabinetSketchWall => {
  const len = Math.hypot(ex - sx, ey - sy);
  const [nx, ny] = [((ey - sy) / len) * px(2), (-(ex - sx) / len) * px(2)];
  return { id, start_x: sx + nx, start_y: sy + ny, end_x: ex + nx, end_y: ey + ny, thickness: px(4), color: '#333', length_ft: 0 };
};
const top = (cabinets: CabinetSketchCabinet[], walls: CabinetSketchWall[] = [], appliances: CabinetSketchAppliance[] = []) =>
  perimeterTop(cabinets, appliances, walls, PRESETS, SCALE);
const near = (loops: { x: number; y: number }[][], p: { x: number; y: number }) =>
  loops.flat().some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 0.3);

describe('perimeterTop', () => {
  const run = [cab('a', 'B30', 0, 0), cab('b', 'B30', px(30), 0)];
  const backWall = wall('n', -100, 0, 300, 0);

  it('runs 1.5" past the fronts and the free ends of a run on its wall', () => {
    const t = top(run, [backWall]);
    expect(t.outline).toHaveLength(1);
    expect(t.sf).toBeCloseTo((63 * 25.5) / 144, 1);
    expect(t.angledCorners).toBe(0);
    expect(t.openBackLf).toBe(0);
  });

  it('stops at side walls, and counts every back as on its wall with no walls drawn', () => {
    const sides = [backWall, wall('w', 0, px(30), 0, 0), wall('e', px(60), 0, px(60), px(30))];
    expect(top(run, sides).sf).toBeCloseTo((60 * 25.5) / 144, 1);
    const free = top(run);
    expect(free.sf).toBeCloseTo((63 * 25.5) / 144, 1);
    expect(free.openBackLf).toBe(0);
  });

  it('runs past the open back of a peninsula, which takes a back panel', () => {
    // A run off the north wall, its back to the east, its doors to the west.
    const peninsula = [cab('p1', 'B30', 200, 0, 90), cab('p2', 'B30', 200, px(30), 90)];
    const t = top(peninsula, [backWall]);
    expect(t.openBacks).toHaveLength(2);
    expect(t.openBackLf).toBe(5);
    expect(t.openBackSf).toBeCloseTo((60 * 34.5) / 144, 1);
    // 24" deep, 1.5" past the doors and the back; the far end free, the near end on the wall.
    expect(t.sf).toBeCloseTo((27 * 61.5) / 144, 1);
  });

  it('carries the top into the corner where the run turns at an angle along the walls', () => {
    // b turns 45° toward the room, its left front corner on a's right front corner.
    const a = cab('a', 'B30', 0, 0);
    const back45 = { x: Math.SQRT1_2, y: -Math.SQRT1_2 };
    const hinge = pointOnCabinet(a, a.width, a.height);
    const b = cab('b', 'B30', hinge.x + back45.x * px(24), hinge.y + back45.y * px(24), 45);
    // The backs' lines meet where the two walls do.
    const corner = { x: b.x - b.y, y: 0 };
    const walls = [wall('n', -100, 0, corner.x, corner.y), wall('ne', corner.x, corner.y, corner.x + 200, corner.y + 200)];
    const t = top([a, b], walls);
    expect(t.angledCorners).toBe(1);
    expect(t.outline).toHaveLength(1);
    expect(near(t.outline, corner)).toBe(true);
    expect(t.openBackLf).toBe(0);
    // The same with no walls drawn.
    expect(near(top([a, b]).outline, corner)).toBe(true);
    // Each base 30" x 25.5" with a's free end past it, b's too, and the corner piece between them.
    expect(t.sf).toBeGreaterThan((2 * 31.5 * 25.5) / 144);
  });

  it('mitres the front where the run turns away from the room', () => {
    // b turns 45° away, its left back corner on a's right back corner: the fronts open apart.
    const a = cab('a', 'B30', 0, 0);
    const b = cab('b', 'B30', a.width, 0, -45);
    const t = top([a, b]);
    expect(t.angledCorners).toBe(1);
    // a's front edge 25.5" out meets b's there.
    const out = px(25.5);
    const mitre = { x: a.width + out * Math.tan(Math.PI / 8), y: out };
    expect(near(t.outline, mitre)).toBe(true);
  });

  it('runs over a dishwasher in the run, and leaves the gap where a range stands', () => {
    const dw: CabinetSketchAppliance = { id: 'dw', type: 'dishwasher', x: px(30), y: 0, width: px(24), height: px(24), rotation: 0, host_id: null };
    const withDw = top([cab('a', 'B30', 0, 0), cab('b', 'B30', px(54), 0)], [backWall], [dw]);
    expect(withDw.outline).toHaveLength(1);
    expect(withDw.sf).toBeCloseTo((87 * 25.5) / 144, 1);

    const range = top([cab('a', 'B30', 0, 0), cab('r', 'RB30S', px(30), 0), cab('b', 'B30', px(60), 0)], [backWall]);
    expect(range.outline).toHaveLength(2);
    // Each piece stops at the range base, and runs past its other, free end.
    expect(range.sf).toBeCloseTo((2 * 31.5 * 25.5) / 144, 1);
  });

  it('fills the corner on each side of a range where the walls turn at an angle, up to the range', () => {
    // The range on the north wall; a base on each wall turning 45° into the
    // room, its front corner on the range's.
    const r = cab('r', 'RB30S', 0, 0);
    const back45 = { x: Math.SQRT1_2, y: -Math.SQRT1_2 };
    const rightHinge = pointOnCabinet(r, r.width, r.height);
    const b = cab('b', 'B30', rightHinge.x + back45.x * px(24), rightHinge.y + back45.y * px(24), 45);
    // a is b mirrored about the range's middle: its right front corner on the range's left one.
    const ux = { x: Math.SQRT1_2, y: -Math.SQRT1_2 };
    const a = cab('a', 'B30', -ux.x * px(30) - Math.SQRT1_2 * px(24), r.height - ux.y * px(30) - Math.SQRT1_2 * px(24), -45);
    expect(pointOnCabinet(a, a.width, a.height).x).toBeCloseTo(0);
    expect(pointOnCabinet(a, a.width, a.height).y).toBeCloseTo(r.height);
    const right = { x: b.x - b.y, y: 0 };
    const left = { x: r.width - right.x, y: 0 };
    const walls = [
      wall('nw', left.x - 200, 200, left.x, left.y),
      wall('n', left.x, left.y, right.x, right.y),
      wall('ne', right.x, right.y, right.x + 200, right.y + 200),
    ];
    const t = top([a, r, b], walls);
    expect(t.angledCorners).toBe(2);
    // Two tops, one each side of the range, each into its wall corner.
    expect(t.outline).toHaveLength(2);
    expect(near(t.outline, left)).toBe(true);
    expect(near(t.outline, right)).toBe(true);
    // Neither runs over the range: past its corners only along its sides.
    const onRange = t.outline.flat().filter((q) => q.x > 0.3 && q.x < r.width - 0.3 && q.y > 0.3 && q.y < r.height - 0.3);
    expect(onRange).toEqual([]);
    // Each base 30" x 25.5" with its free end past it, and the corner beside the range.
    expect(t.sf).toBeGreaterThan((2 * 31.5 * 25.5) / 144);

    // A range standing on its own takes the same tops.
    const freestanding: CabinetSketchAppliance = {
      id: 'fr', type: 'range_electric', x: 0, y: 0, width: r.width, height: r.height, rotation: 0, host_id: null,
    };
    const free = top([a, b], walls, [freestanding]);
    expect(free.angledCorners).toBe(2);
    expect(free.sf).toBeCloseTo(t.sf, 1);
  });

  it('leaves out talls and the island, and takes a blind corner and the run it hides behind as one L', () => {
    const island = cab('i', 'B30', 0, 300, 0, { location: 'island' });
    const pantry = cab('t', 'P2484', px(60), 0);
    expect(top([island, pantry], [backWall]).sf).toBe(0);
    // BBC45 on the north wall, its blind end in the west corner; B36 down the west wall, against its front.
    const walls = [backWall, wall('w', 0, 300, 0, 0)];
    const blind = cab('bc', 'BBC45', 0, 0);
    const side = cab('s', 'B36', 0, px(24 + 36), -90);
    const t = top([blind, side], walls);
    expect(t.outline).toHaveLength(1);
    // 46.5" x 25.5" along the north wall (its free end past it), then 36" more down the west one, past its free end.
    expect(t.sf).toBeCloseTo((46.5 * 25.5 + 36 * 25.5) / 144, 1);
  });
});

describe('islandTopAngledCorners', () => {
  it('counts the angled joints of the island only', () => {
    const a = cab('a', 'B30', 0, 300, 0, { location: 'island' });
    const b = cab('b', 'B30', a.width, 300, -45, { location: 'island' });
    expect(islandTopAngledCorners([a, b], SCALE)).toBe(1);
    expect(islandTopAngledCorners([{ ...a, location: 'perimeter' }, { ...b, location: 'perimeter' }], SCALE)).toBe(0);
  });
});

describe('islandTop', () => {
  const isle = (id: string, code: string, x: number, rotation = 0) => cab(id, code, x, 300, rotation, { location: 'island' });
  const dw = (x: number): CabinetSketchAppliance => ({ id: 'dw', type: 'dishwasher', x, y: 300, width: px(24), height: px(24), rotation: 0, host_id: null });
  const edge = px(1.5);

  it('runs over a dishwasher in the island, past every free edge and by the seating overhang behind', () => {
    const run = [isle('a', 'B30', 0), isle('b', 'B30', px(54))];
    const t = islandTop(run, [dw(px(30))], [], PRESETS, SCALE);
    expect(t.outline).toHaveLength(1);
    expect(t.sf).toBeCloseTo((87 * 27) / 144, 1);
    expect(islandTop(run, [dw(px(30))], [], PRESETS, SCALE, 12).sf).toBeCloseTo((87 * 37.5) / 144, 1);
    // The perimeter top leaves the island alone.
    expect(perimeterTop(run, [dw(px(30))], [], PRESETS, SCALE).sf).toBe(0);
  });

  it('stops at a wall against an end', () => {
    const run = [isle('a', 'B30', 0), isle('b', 'B30', px(30))];
    const t = islandTop(run, [], [wall('w', 0, 400, 0, 200)], PRESETS, SCALE);
    expect(t.sf).toBeCloseTo((61.5 * 27) / 144, 1);
  });

  // A run off a wall at its left end: a B30, a dishwasher, and a B18 turned 45° toward the backs at its right end.
  const a = isle('a', 'B30', 0);
  const end = isle('e', 'B18', px(54), -45);
  const leftWall = wall('w', 0, 400, 0, 200);

  it('with no seating, is the top the same run had as a peninsula', () => {
    const t = islandTop([a, end], [dw(px(30))], [leftWall], PRESETS, SCALE);
    const peninsula = perimeterTop(
      [a, end].map((c) => ({ ...c, location: 'perimeter' as const })),
      [dw(px(30))],
      [leftWall],
      PRESETS,
      SCALE
    );
    expect(t.angledCorners).toBe(1);
    expect(t.sf).toBeCloseTo(peninsula.sf, 1);
    expect(t.outline.flat()).toHaveLength(peninsula.outline.flat().length);
  });

  it('runs the seating edge straight on to an end piece turned toward it, not around it', () => {
    const t = islandTop([a, end], [dw(px(30))], [leftWall], PRESETS, SCALE, 15);
    const seatY = 300 - px(15);
    expect(t.outline).toHaveLength(1);
    // The back is one straight edge 15" behind the backs, from the wall to the B18's far end, 1.5" past it.
    const back = t.outline[0].filter((p) => Math.abs(p.y - seatY) < 0.01);
    expect(back).toHaveLength(2);
    expect(Math.min(...t.outline[0].map((p) => p.y))).toBeCloseTo(seatY, 5);
    const farEnd = pointOnCabinet(end, end.width + edge, 0);
    // Where the far end's line (it runs toward the B18's doors, (1, 1)/√2) crosses the seating edge.
    const t0 = (seatY - farEnd.y) / Math.SQRT1_2;
    expect(near(t.outline, { x: farEnd.x + t0 * Math.SQRT1_2, y: seatY })).toBe(true);
    // Under 15" the B18's corner, 1.5" past its back and end, stands out past the seating edge.
    const at12 = islandTop([a, end], [dw(px(30))], [leftWall], PRESETS, SCALE, 12);
    const corner = pointOnCabinet(end, end.width + edge, -edge);
    expect(Math.min(...at12.outline[0].map((p) => p.y))).toBeCloseTo(corner.y, 5);
    expect(corner.y).toBeLessThan(300 - px(12));
  });
});
