import { describe, it, expect } from 'vitest';
import {
  applianceSolids,
  cabinetSolids,
  islandDecor,
  runFillerSolids,
  islandTopSlabs,
  mainFacing,
  modelBounds,
  perimeterTopSlabs,
  toPlan,
  wallSolids,
  type CabinetSolid,
  type FrontRun,
} from './cabinet3dModel';
import { reconcileCabinets, snapCabinetToNeighbors, type PresetCatalog, type SketchBoxSource } from './cabinetSketchLayout';
import { TOE_KICK_IN } from './cabinetFronts';
import { PLAIN_ISLAND, islandShape } from './islandFinish';
import type { CabinetSketchAppliance, CabinetSketchCabinet, CabinetSketchWall } from '../../../types/cabinetSketch';

const SCALE = 20; // px per foot
const PRESETS: PresetCatalog = {
  B30: { width: 30, height: 34.5 },
  W3030: { width: 30, height: 30 },
  T2484: { width: 24, height: 84 },
  RB30S: { width: 30, height: 34.5, specialty: 'range_base_slide_in' },
  LS36: { width: 36, height: 34.5, specialty: 'lazy_susan' },
  DCB36: { width: 36, height: 34.5, specialty: 'diagonal_corner_base' },
  WDC24: { width: 24, height: 30, specialty: 'diagonal_corner_wall' },
  BEC24: { width: 24, height: 34.5, specialty: 'angle_end_base' },
  WEA1230: { width: 12, height: 30, specialty: 'angle_end_wall' },
  WEA3D1230: { width: 12, height: 30, specialty: 'three_door_angle_end_wall' },
  WEA2D1230: { width: 12, height: 30, specialty: 'two_door_angle_end_wall' },
  BBC42: { width: 42, height: 34.5, specialty: 'blind_corner' },
  WTD3642: { width: 36, height: 42, specialty: 'three_door_corner_wall' },
  W4830: { width: 48, height: 30 },
  B48: { width: 48, height: 34.5 },
};

const box = (code: string, over: Partial<SketchBoxSource> = {}): SketchBoxSource => {
  const p = PRESETS[code];
  return {
    code,
    cab_type: code.startsWith('W') ? 'wall' : code.startsWith('T') ? 'tall' : 'base',
    location: 'perimeter',
    width_inches: p.width,
    height_inches: p.height,
    specialty_type: p.specialty ?? null,
    qty: 1,
    ...over,
  };
};

/** Each code as a sketch shape, laid out the way the sync lays out the Edit tab. */
const shapes = (...codes: string[]): CabinetSketchCabinet[] =>
  reconcileCabinets([], codes.map((c) => box(c)), [], PRESETS, SCALE)!;

const solidsOf = (cabinets: CabinetSketchCabinet[]) => cabinetSolids(cabinets, PRESETS, SCALE);

const centroid = (s: CabinetSolid) => {
  const n = s.outline.length;
  return s.outline.reduce(([x, z], [px, pz]) => [x + px / n, z + pz / n], [0, 0]);
};
const runLength = (run: FrontRun) => Math.hypot(run.b[0] - run.a[0], run.b[1] - run.a[1]);
const outward = (run: FrontRun) => {
  const len = runLength(run);
  return [-(run.b[1] - run.a[1]) / len, (run.b[0] - run.a[0]) / len];
};

describe('cabinetSolids', () => {
  it('stands a base on the floor under a countertop, and hangs an upper at 54"', () => {
    const [base, upper] = solidsOf(shapes('B30', 'W3030'));
    expect(base).toMatchObject({ bottom: 0, height: 34.5, toeKick: 4, appliance: false });
    expect(base.counter).toEqual([[0, 0], [30, 0], [30, 25], [0, 25]]); // 1" past the doors
    expect(base.fronts).toHaveLength(1);
    expect(base.fronts[0]).toMatchObject({ a: [0, 24], b: [30, 24] });
    expect(upper).toMatchObject({ bottom: 54, height: 30, toeKick: 0, counter: null });
    expect(upper.fronts[0]).toMatchObject({ a: [0, 12], b: [30, 12] });
  });

  it('places the cabinet at its plan position in inches', () => {
    const [b30] = shapes('B30');
    const [solid] = solidsOf([{ ...b30, x: 100, y: 60, rotation: 90 }]);
    expect(solid).toMatchObject({ x: 60, z: 36, rotation: 90 });
    // Turned a quarter clockwise on screen, its run heads down the screen and its doors face left.
    const [ex, ez] = toPlan(solid, [30, 0]);
    expect(ex).toBeCloseTo(60);
    expect(ez).toBeCloseTo(66);
    const [fx, fz] = toPlan(solid, [0, 24]);
    expect(fx).toBeCloseTo(36);
    expect(fz).toBeCloseTo(36);
  });

  it('draws a range as an appliance level with the counters, with no counter or toe kick', () => {
    const [range] = solidsOf(shapes('RB30S'));
    expect(range).toMatchObject({ appliance: true, height: 36, counter: null, toeKick: 0 });
  });

  it('gives a tall no countertop', () => {
    const [tall] = solidsOf(shapes('T2484'));
    expect(tall.counter).toBeNull();
    expect(tall.toeKick).toBe(4);
  });

  it('gives a lazy susan a door on the inside of each leg', () => {
    const [left] = solidsOf(shapes('LS36'));
    expect(left.outline).toHaveLength(6);
    expect(left.fronts.map((r) => [r.a, r.b])).toEqual([
      [[0, 24], [36, 24]],
      [[24, 36], [24, 24]],
    ]);
    // One door on each leg, across its 12" opening.
    for (const run of left.fronts) {
      const doors = run.faces.filter((f) => f.kind === 'door');
      expect(doors).toHaveLength(1);
    }
    expect(left.fronts[1].faces[0].x).toBeGreaterThanOrEqual(0);
    expect(left.fronts[1].faces[0].x + left.fronts[1].faces[0].w).toBeLessThanOrEqual(12);
  });

  it('puts every front on the outside of its cabinet, on either corner side', () => {
    const cabinets = shapes('B30', 'BBC42', 'LS36', 'DCB36', 'WDC24', 'BEC24', 'WEA1230', 'WTD3642');
    const both = [...cabinets, ...cabinets.map((c) => ({ ...c, id: `${c.id}-r`, corner_side: 'right' as const }))];
    for (const solid of solidsOf(both)) {
      const [cx, cz] = centroid(solid);
      for (const run of solid.fronts) {
        const [nx, nz] = outward(run);
        const mid = [(run.a[0] + run.b[0]) / 2, (run.a[1] + run.b[1]) / 2];
        expect(nx * (mid[0] - cx) + nz * (mid[1] - cz)).toBeGreaterThan(0);
        // And its faces fit on it.
        const len = Math.hypot(run.b[0] - run.a[0], run.b[1] - run.a[1]);
        for (const f of run.faces) {
          expect(f.x).toBeGreaterThanOrEqual(-1e-9);
          expect(f.x + f.w).toBeLessThanOrEqual(len + 1e-9);
        }
      }
    }
  });

  it('stretches a diagonal corner\'s door across its angled face', () => {
    const [dcb] = solidsOf(shapes('DCB36'));
    expect(dcb.fronts).toHaveLength(1);
    const run = dcb.fronts[0];
    const len = Math.hypot(run.b[0] - run.a[0], run.b[1] - run.a[1]);
    expect(len).toBeCloseTo(12 * Math.SQRT2);
    const door = run.faces.find((f) => f.kind === 'door')!;
    expect(door.w).toBeGreaterThan(12); // wider than the 12" it covers on the Front view
  });

  it('marks a corner unit\'s side leg as a back, like its own back, on either corner side', () => {
    const [plain] = solidsOf(shapes('W3030'));
    expect(plain.backs).toEqual([true, false, false, false]);
    const [wdc] = solidsOf(shapes('WDC24'));
    // back, run end, angled face, leg end, leg back
    expect(wdc.backs).toEqual([true, false, false, false, true]);
    const [wdcRight] = solidsOf(shapes('WDC24').map((c) => ({ ...c, corner_side: 'right' as const })));
    const legBack = wdcRight.outline.findIndex((a, i) => {
      const b = wdcRight.outline[(i + 1) % wdcRight.outline.length];
      return a[0] === 24 && b[0] === 24;
    });
    expect(wdcRight.backs.filter(Boolean)).toHaveLength(2);
    expect(wdcRight.backs[legBack]).toBe(true);
    const [ls] = solidsOf(shapes('LS36'));
    expect(ls.backs).toEqual([true, false, false, false, false, true]);
    // An angle end's full-depth end joins the run; it is no back.
    const [wea] = solidsOf(shapes('WEA1230'));
    expect(wea.backs).toEqual([true, false, false]);
  });

  it('hangs a 12" angle end upper as a triangle with one door across its 45° cut', () => {
    const [left] = solidsOf(shapes('WEA1230'));
    expect(left).toMatchObject({ bottom: 54, height: 30, toeKick: 0, counter: null });
    // Full 12" deep at the end that joins the run, cut back to a point at the open end.
    expect(left.outline).toEqual([[0, 0], [12, 0], [0, 12]]);
    expect(left.fronts).toHaveLength(1);
    expect(left.fronts[0]).toMatchObject({ a: [0, 12], b: [12, 0] });
    expect(runLength(left.fronts[0])).toBeCloseTo(12 * Math.SQRT2); // a 17" face
    expect(left.fronts[0].faces.filter((f) => f.kind === 'door')).toHaveLength(1);
    // Flipped, the full-depth end is on the right.
    const [right] = solidsOf(shapes('WEA1230').map((c) => ({ ...c, corner_side: 'right' as const })));
    expect(right.outline).toEqual([[12, 0], [0, 0], [12, 12]]);
  });

  it('gives a three-door angle end the same 12" x 12" run end, a door on its front, its 45° cut and its end', () => {
    const [left] = solidsOf(shapes('WEA3D1230'));
    const [right] = solidsOf(shapes('WEA3D1230').map((c) => ({ ...c, corner_side: 'right' as const })));
    // The cut sized so all three faces come out the same, about 7".
    const face = 12 - 12 / (1 + Math.SQRT2);
    for (const solid of [left, right]) {
      expect(solid).toMatchObject({ bottom: 54, height: 30, toeKick: 0, counter: null });
      expect(solid.fronts).toHaveLength(3);
      for (const run of solid.fronts) {
        expect(runLength(run)).toBeCloseTo(face, 6);
        expect(run.faces.map((f) => f.kind)).toEqual(['door']);
      }
      expect(solid.fronts[0].b).toEqual(solid.fronts[1].a);
      expect(solid.fronts[1].b).toEqual(solid.fronts[2].a);
      for (const [x, z] of solid.outline) {
        expect(x).toBeGreaterThanOrEqual(-1e-9);
        expect(x).toBeLessThanOrEqual(12 + 1e-9);
        expect(z).toBeGreaterThanOrEqual(-1e-9);
        expect(z).toBeLessThanOrEqual(12 + 1e-9);
      }
    }
    // The one-door angle end beside it keeps its single door on the cut.
    expect(solidsOf(shapes('WEA1230'))[0].fronts).toHaveLength(1);
  });

  it('hangs a two-door angle end with its front bent once, a door on each face, their pulls at the bend', () => {
    const [left] = solidsOf(shapes('WEA2D1230'));
    const [right] = solidsOf(shapes('WEA2D1230').map((c) => ({ ...c, corner_side: 'right' as const })));
    const s = 12 * Math.SQRT1_2;
    expect(left.outline).toEqual([[0, 0], [12, 0], [s, s], [0, 12]]);
    expect(right.outline).toEqual([[12, 0], [0, 0], [12 - s, s], [12, 12]]);
    for (const solid of [left, right]) {
      expect(solid).toMatchObject({ bottom: 54, height: 30, toeKick: 0, counter: null });
      expect(solid.backs).toEqual([true, false, false, false]);
      expect(solid.fronts).toHaveLength(2);
      expect(solid.fronts[0].b).toEqual(solid.fronts[1].a);
      expect(solid.fronts.map((r) => r.faces.map((f) => [f.kind, f.pull]))).toEqual([
        [['door', 'right']],
        [['door', 'left']],
      ]);
      for (const run of solid.fronts) expect(runLength(run)).toBeCloseTo(12 / (Math.sin((67.5 * Math.PI) / 180) + Math.cos((67.5 * Math.PI) / 180)), 6);
    }
  });

  it('marks a glass-door cabinet', () => {
    const [upper] = solidsOf(shapes('W3030').map((c) => ({ ...c, has_glass_door: true })));
    expect(upper.glass).toBe(true);
  });

  it('gives a three-door corner an upper\'s 12" depth, a door on its front, its 45° cut and its end', () => {
    const cut = 12 / (1 + Math.SQRT2);
    const [left] = solidsOf(shapes('WTD3642'));
    const [right] = solidsOf(shapes('WTD3642').map((c) => ({ ...c, corner_side: 'right' as const })));
    for (const solid of [left, right]) {
      expect(solid.fronts).toHaveLength(3);
      for (const run of solid.fronts) {
        expect(run.faces).toHaveLength(1);
        expect(run.faces[0].kind).toBe('door');
        expect(run.faces[0].w).toBeCloseTo(runLength(run) - 1.5, 2);
        expect(run.faces[0].h).toBeCloseTo(42 - 1.5, 2);
      }
      // One run into the next: the wrap has no gaps.
      expect(solid.fronts[0].b).toEqual(solid.fronts[1].a);
      expect(solid.fronts[1].b).toEqual(solid.fronts[2].a);
      // No deeper than any other upper, and 36" along the wall.
      expect(solid.outline).toHaveLength(5);
      for (const [x, z] of solid.outline) {
        expect(x).toBeGreaterThanOrEqual(-1e-9);
        expect(x).toBeLessThanOrEqual(36 + 1e-9);
        expect(z).toBeGreaterThanOrEqual(-1e-9);
        expect(z).toBeLessThanOrEqual(12 + 1e-9);
      }
    }
    // Left: front, cut, end, the wrap at the right end; right: mirrored.
    const [front, cutRun, end] = left.fronts;
    expect(front.a).toEqual([0, 12]);
    expect(runLength(front)).toBeCloseTo(36 - cut);
    expect(outward(front)).toEqual([-0, 1]);
    const [cx, cz] = outward(cutRun);
    expect(cx).toBeCloseTo(Math.SQRT1_2);
    expect(cz).toBeCloseTo(Math.SQRT1_2);
    expect(runLength(cutRun)).toBeCloseTo(runLength(end));
    expect(end.b).toEqual([36, 0]);
    expect(outward(end)[0]).toBeCloseTo(1);
    expect(right.fronts[0].a).toEqual([0, 0]);
    expect(outward(right.fronts[0])[0]).toBeCloseTo(-1);
    expect(right.fronts[2].b).toEqual([36, 12]);
    // Pulls: the front and cut doors meet at their joint, the end door's toward them.
    expect(left.fronts.map((r) => r.faces[0].pull)).toEqual(['right', 'left', 'left']);
    expect(right.fronts.map((r) => r.faces[0].pull)).toEqual(['right', 'right', 'left']);
  });

  it('carries the door pattern, and draws a wide box with its doors at a sensible width', () => {
    const [wide] = solidsOf(shapes('W4830'));
    expect(wide.doorPattern).toBeNull();
    expect(wide.fronts[0].faces.filter((f) => f.kind === 'door')).toHaveLength(2);
    const [base] = solidsOf(shapes('B48'));
    expect(base.fronts[0].faces.filter((f) => f.kind === 'door')).toHaveLength(2);
    expect(base.fronts[0].faces.filter((f) => f.kind === 'drawer')).toHaveLength(2);
    expect(base.outline[1][0]).toBe(48);
    const [band] = solidsOf(shapes('W4830').map((c) => ({ ...c, door_pattern: 'lattice_band' as const })));
    expect(band.doorPattern).toBe('lattice_band');
    expect(band.fronts[0].faces.filter((f) => f.kind === 'door')).toHaveLength(1);
  });
});

describe('island top and fillers', () => {
  // Plan shapes at 20 px/ft: a 30" x 24" base is 50 x 40 px.
  const isle = (id: string, over: Partial<CabinetSketchCabinet> = {}): CabinetSketchCabinet => ({
    id,
    preset_code: 'B30',
    cab_type: 'base',
    x: 40,
    y: 40,
    width: 50,
    height: 40,
    rotation: 0,
    label: id,
    location: 'island',
    ...over,
  });
  const span = (pts: [number, number][], i: 0 | 1) => Math.max(...pts.map((p) => p[i])) - Math.min(...pts.map((p) => p[i]));
  const islandSlabs = (solids: ReturnType<typeof solidsOf>, seatingIn = 0) =>
    islandTopSlabs(solids, [], [], [], PRESETS, SCALE, seatingIn).slabs;

  it('lays one top over the island, 1.5" past every edge, instead of a counter per cabinet', () => {
    const solids = solidsOf([isle('a'), isle('b', { x: 90 })]);
    expect(solids.every((s) => s.counter === null)).toBe(true);
    const [top, ...rest] = islandSlabs(solids);
    expect(rest).toHaveLength(0);
    expect(top.outline).toHaveLength(4);
    expect(span(top.outline, 0)).toBeCloseTo(63);
    expect(span(top.outline, 1)).toBeCloseTo(27);
    expect(top).toMatchObject({ bottom: 34.5, holes: [] });
    // With a 12" seating overhang behind the backs.
    expect(span(islandSlabs(solids, 12)[0].outline, 1)).toBeCloseTo(37.5);
    // Perimeter cabinets keep their own counters and have no island top.
    const perimeter = solidsOf([isle('p', { location: 'perimeter' })]);
    expect(perimeter[0].counter).not.toBeNull();
    expect(islandSlabs(perimeter)).toEqual([]);
  });

  it('lays the top over a dishwasher in the island, which then lays none of its own', () => {
    const cabinets = [isle('a'), isle('b', { x: 130 })];
    const dw: CabinetSketchAppliance = { id: 'dw', type: 'dishwasher', x: 90, y: 40, width: 40, height: 40, rotation: 0, host_id: null };
    const solids = solidsOf(cabinets);
    const models = applianceSolids([dw], cabinets, PRESETS, SCALE);
    expect(models[0].counter).toBe(true);
    const { slabs, appliances } = islandTopSlabs(solids, models, [dw], [], PRESETS, SCALE);
    expect(slabs).toHaveLength(1);
    expect(span(slabs[0].outline, 0)).toBeCloseTo(87);
    expect(appliances[0].sharedTop).toBe(true);
  });

  it('cuts a range in the island out of the top', () => {
    const solids = solidsOf([isle('a'), isle('range', { x: 90, preset_code: 'RB30S' }), isle('b', { x: 140 })]);
    const [top] = islandSlabs(solids);
    expect(top.holes).toHaveLength(1);
    expect(span(top.holes[0], 0)).toBeCloseTo(30);
    expect(span(top.holes[0], 1)).toBeCloseTo(24);
  });

  it('closes each angled joint with a filler over a set-back toe kick', () => {
    const a = isle('a');
    const side = isle('side', { rotation: -45 });
    const joined = { ...side, ...snapCabinetToNeighbors({ ...side, x: 93, y: 42 }, [a], SCALE)! };
    const solids = solidsOf([a, joined]);
    const [filler, ...rest] = runFillerSolids(solids, [], PRESETS, SCALE);
    expect(rest).toHaveLength(0);
    expect(filler).toMatchObject({ height: 34.5, toeKick: 4 });
    // Hinged at the backs' shared corner, out to the two front corners 24" away and on to the point their fronts
    // meet, as the top's do (24" / cos 22.5° from the hinge); the toe kick 3" short of them, to its own point.
    const [hinge, ...outer] = filler.outline;
    const fromHinge = ([x, z]: [number, number]) => Math.hypot(x - hinge[0], z - hinge[1]);
    expect(outer.map(fromHinge)).toEqual([24, 24 / Math.cos(Math.PI / 8), 24].map((d) => expect.closeTo(d, 2)));
    expect(filler.toeOutline!.slice(1).map(fromHinge)).toEqual([21, 21 / Math.cos(Math.PI / 8), 21].map((d) => expect.closeTo(d, 2)));
    // The top covers the joint in one piece.
    expect(islandSlabs(solids)).toHaveLength(1);
  });

  it('closes the wedge between a dishwasher and a cabinet turned off it, in an island or on the perimeter', () => {
    // A B30, a dishwasher, and a B30 turned 45° toward the backs at the dishwasher's right end.
    const dw: CabinetSketchAppliance = { id: 'dw', type: 'dishwasher', x: 90, y: 40, width: 40, height: 40, rotation: 0, host_id: null };
    for (const location of ['island', 'perimeter'] as const) {
      const cabinets = [isle('a', { location }), isle('e', { x: 130, rotation: -45, location })];
      const [filler, ...rest] = runFillerSolids(solidsOf(cabinets), [dw], PRESETS, SCALE);
      expect(rest).toHaveLength(0);
      // On the door side, over a toe kick, up to the boxes' tops.
      expect(filler).toMatchObject({ height: 34.5, toeKick: 4 });
      // Hinged at the backs' shared corner (the dishwasher's back right), out 24" to the two front corners, by way of
      // the point the fronts meet.
      const [hinge, ...outer] = filler.outline;
      expect(hinge[0]).toBeCloseTo((130 / SCALE) * 12);
      expect(hinge[1]).toBeCloseTo((40 / SCALE) * 12);
      const fromHinge = ([x, z]: [number, number]) => Math.hypot(x - hinge[0], z - hinge[1]);
      expect(outer.map(fromHinge)).toEqual([24, 24 / Math.cos(Math.PI / 8), 24].map((d) => expect.closeTo(d, 2)));
    }
  });

  it("panels a dishwasher's back in a flat-finished island, where the cabinets show their own", () => {
    const dw: CabinetSketchAppliance = { id: 'dw', type: 'dishwasher', x: 90, y: 40, width: 40, height: 40, rotation: 0, host_id: null };
    const cabinets = [isle('a'), isle('b', { x: 130 })];
    const shape = islandShape(cabinets, SCALE, { ...PLAIN_ISLAND, style: 'flat' }, { appliances: [dw], presets: PRESETS });
    const [toe, panel, ...rest] = islandDecor(shape, 'flat', SCALE, 34.5);
    expect(rest).toHaveLength(0);
    // Over a toe band, as a cabinet's back is.
    expect(toe).toMatchObject({ surface: 'toe', y0: 0, y1: TOE_KICK_IN });
    expect(panel).toMatchObject({ surface: 'box', y0: TOE_KICK_IN, y1: 34.5 });
    // Across the dishwasher's 24", on its back.
    expect(span(panel.outline, 0)).toBeCloseTo(24);
    expect(Math.min(...panel.outline.map(([, z]) => z))).toBeCloseTo(24 - 0.25);
    // Shaker panels run across it with the rest: one face, framed at each box.
    const shaker = islandDecor({ ...shape }, 'shaker', SCALE, 34.5);
    expect(shaker.filter((d) => d.surface === 'face' && span(d.outline, 0) > 80)).not.toHaveLength(0);
  });
});

describe('perimeter top', () => {
  // Plan shapes at 20 px/ft: a 30" x 24" base is 50 x 40 px, backed on the wall at y = 40.
  const base = (id: string, x: number, y = 40, rotation = 0, code = 'B30'): CabinetSketchCabinet => ({
    id,
    preset_code: code,
    cab_type: 'base',
    x,
    y,
    width: (PRESETS[code].width / 12) * SCALE,
    height: 40,
    rotation,
    label: id,
    location: 'perimeter',
  });
  const span = (pts: [number, number][], i: 0 | 1) => Math.max(...pts.map((p) => p[i])) - Math.min(...pts.map((p) => p[i]));
  const slabsOf = (cabinets: CabinetSketchCabinet[], appliances: CabinetSketchAppliance[] = [], walls: CabinetSketchWall[] = []) =>
    perimeterTopSlabs(solidsOf(cabinets), applianceSolids(appliances, cabinets, PRESETS, SCALE), appliances, walls, PRESETS, SCALE);

  it('lays one top over a run and a dishwasher in it, in place of their own counters', () => {
    const dw: CabinetSketchAppliance = { id: 'dw', type: 'dishwasher', x: 90, y: 40, width: 40, height: 40, rotation: 0, host_id: null };
    const { slabs, solids, appliances } = slabsOf([base('a', 40), base('b', 130)], [dw]);
    expect(slabs).toHaveLength(1);
    // 30 + 24 + 30, and 1.5" past each free end; 24" deep and 1.5" past the doors.
    expect(span(slabs[0].outline, 0)).toBeCloseTo(87);
    expect(span(slabs[0].outline, 1)).toBeCloseTo(25.5);
    expect(slabs[0].bottom).toBe(34.5);
    expect(solids.every((s) => s.sharedTop && s.counter)).toBe(true);
    expect(appliances[0]).toMatchObject({ counter: true, sharedTop: true });
  });

  it('carries the top into the corner where the run turns at an angle', () => {
    // b turns 45° toward the room, its left front corner on a's right front corner.
    const a = base('a', 40);
    const b = base('b', 90 + 40 * Math.SQRT1_2, 80 - 40 * Math.SQRT1_2, 45);
    const { slabs } = slabsOf([a, b]);
    expect(slabs).toHaveLength(1);
    // The backs' lines meet at the wall corner, which the top runs into.
    const corner: [number, number] = [((b.x - (b.y - 40)) / SCALE) * 12, 24];
    expect(slabs[0].outline.some(([x, z]) => Math.hypot(x - corner[0], z - corner[1]) < 0.2)).toBe(true);
  });

  it('leaves the island, a tall and a range base their own', () => {
    const island: CabinetSketchCabinet = { ...base('i', 40, 300), location: 'island' };
    const { slabs, solids } = slabsOf([base('a', 40), base('r', 90, 40, 0, 'RB30S'), base('b', 140), island, base('t', 190, 40, 0, 'T2484')]);
    // Split at the range: one piece each side of it.
    expect(slabs).toHaveLength(2);
    const by = (id: string) => solids.find((s) => s.cabinet.id === id)!;
    expect(by('a').sharedTop && by('b').sharedTop).toBe(true);
    for (const id of ['r', 'i', 't']) expect(by(id).sharedTop).toBeFalsy();
  });
});

describe('wallSolids / modelBounds / mainFacing', () => {
  const wall = (sx: number, sy: number, ex: number, ey: number): CabinetSketchWall => ({
    id: `w${sx}${sy}${ex}${ey}`,
    start_x: sx,
    start_y: sy,
    end_x: ex,
    end_y: ey,
    thickness: 4,
    color: '#333',
    length_ft: 0,
  });

  it('converts walls to inches and skips zero-length ones', () => {
    const out = wallSolids([wall(0, 0, 200, 0), wall(10, 10, 10, 10)], SCALE);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ a: [0, 0], b: [120, 0] });
    expect(out[0].thickness).toBeCloseTo(2.4);
  });

  it('spans the cabinets and walls', () => {
    const solids = solidsOf(shapes('B30'));
    expect(modelBounds(solids, wallSolids([wall(0, 0, 200, 0)], SCALE))).toEqual({
      minX: 0,
      maxX: 120,
      minZ: 0,
      maxZ: 48, // the B30 at (2 ft, 2 ft), 24" deep
    });
    expect(modelBounds([], [])).toBeNull();
  });

  it('faces the way most of the doors do', () => {
    const cabinets = shapes('B30', 'B30', 'W3030');
    expect(mainFacing(solidsOf(cabinets))).toEqual([0, 1]);
    const turned = cabinets.map((c) => ({ ...c, rotation: 180 }));
    const [fx, fz] = mainFacing(solidsOf(turned));
    expect(fx).toBeCloseTo(0);
    expect(fz).toBeCloseTo(-1);
  });
});
