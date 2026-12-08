import { describe, it, expect } from 'vitest';
import {
  applianceNeighbors,
  applianceSpec,
  placeDroppedAppliance,
  reconcileAppliances,
  sinkLayout,
  sinkSpan,
} from './sketchAppliances';
import { applianceSolids, cabinetSolids } from './cabinet3dModel';
import type { PresetCatalog } from './cabinetSketchLayout';
import type { CabinetSketchAppliance, CabinetSketchCabinet, CabinetSketchWall } from '../../../types/cabinetSketch';

const SCALE = 20; // px per foot: 1" = 5/3 px
const px = (inches: number) => (inches / 12) * SCALE;
const PRESETS: PresetCatalog = {
  B30: { width: 30, height: 34.5 },
  RB30S: { width: 30, height: 34.5, specialty: 'range_base_slide_in' },
  RB30D: { width: 30, height: 34.5, specialty: 'range_base_drop_in' },
  SB36: { width: 36, height: 34.5, specialty: 'sink_base' },
  FSB33: { width: 33, height: 34.5, specialty: 'farmhouse_sink_base' },
  WMW30: { width: 30, height: 18, specialty: 'otr_microwave_wall' },
  W3015: { width: 30, height: 15 },
  W3030: { width: 30, height: 30 },
  OC33: { width: 33, height: 84, specialty: 'oven_cabinet' },
  BBC45: { width: 45, height: 34.5, specialty: 'blind_corner' },
  SBBC54: { width: 54, height: 34.5, specialty: 'blind_corner_sink' },
};

/** A cabinet in a north-backed run starting at x = 40 px, `at` inches along it. */
const cab = (id: string, code: string, at: number, over: Partial<CabinetSketchCabinet> = {}): CabinetSketchCabinet => {
  const p = PRESETS[code];
  const wall = code.startsWith('W');
  return {
    id,
    preset_code: code,
    cab_type: wall ? 'wall' : code.startsWith('OC') ? 'tall' : 'base',
    x: 40 + px(at),
    y: 40,
    width: px(p.width),
    height: px(wall ? 12 : 24),
    rotation: 0,
    label: code,
    location: 'perimeter',
    width_in: p.width,
    height_in: p.height,
    ...over,
  };
};
const NO_WALLS: CabinetSketchWall[] = [];
const sync = (apps: CabinetSketchAppliance[], list: { type: string; qty: number }[], cabinets: CabinetSketchCabinet[]) =>
  reconcileAppliances(apps, list, cabinets, NO_WALLS, PRESETS, SCALE);

describe('reconcileAppliances', () => {
  const kitchen = [cab('b1', 'B30', 0), cab('range', 'RB30S', 30), cab('sink', 'SB36', 60), cab('mwcab', 'WMW30', 30)];

  it('puts each appliance in the cabinet that holds it, and the rest in a row below', () => {
    const apps = sync([], [
      { type: 'range_gas_slide', qty: 1 },
      { type: 'microwave_otr', qty: 1 },
      { type: 'garbage_disposal', qty: 1 },
      { type: 'dishwasher', qty: 1 },
    ], kitchen)!;
    expect(apps).toHaveLength(4);
    const byType = Object.fromEntries(apps.map((a) => [a.type, a]));
    // The range fills its range base.
    expect(byType.range_gas_slide).toMatchObject({ host_id: 'range', x: 40 + px(30), y: 40, rotation: 0 });
    expect(byType.range_gas_slide.width).toBeCloseTo(px(30));
    // The microwave hangs in the OTR microwave cabinet's place; the disposal sits mid sink base.
    expect(byType.microwave_otr.host_id).toBe('mwcab');
    expect(byType.garbage_disposal.host_id).toBe('sink');
    expect(byType.garbage_disposal.x + byType.garbage_disposal.width / 2).toBeCloseTo(40 + px(60 + 18));
    // No cabinet for a dishwasher: a row 2 ft under the drawing.
    expect(byType.dishwasher.host_id).toBeNull();
    expect(byType.dishwasher.y).toBeCloseTo(40 + px(24) + 2 * SCALE);
    // Nothing more to do on the next pass.
    expect(sync(apps, [
      { type: 'range_gas_slide', qty: 1 },
      { type: 'microwave_otr', qty: 1 },
      { type: 'garbage_disposal', qty: 1 },
      { type: 'dishwasher', qty: 1 },
    ], kitchen)).toBeNull();
  });

  it('keeps one appliance per place in a cabinet', () => {
    const apps = sync([], [{ type: 'hood_vent', qty: 1 }, { type: 'microwave_otr', qty: 1 }], [cab('range', 'RB30S', 0)])!;
    // The hood takes the range base's place overhead; the microwave has nowhere left to hang.
    expect(apps.find((a) => a.type === 'hood_vent')!.host_id).toBe('range');
    expect(apps.find((a) => a.type === 'microwave_otr')!.host_id).toBeNull();
  });

  it('puts a freestanding range in no cabinet, even the only range base (on the island)', () => {
    const island = [cab('b1', 'B30', 0), cab('isle', 'RB30D', 0, { location: 'island', y: 200 })];
    for (const type of ['range_electric', 'range_gas']) {
      const [range] = sync([], [{ type, qty: 1 }], island)!;
      expect(range.host_id).toBeNull();
      expect(range.y).toBeGreaterThan(200); // in the row under the drawing
    }
    // One left in a range base before stays where it was, on its own.
    const old = { id: 'r', type: 'range_electric', host_id: 'isle', x: 40, y: 200, width: px(30), height: px(27), rotation: 0 };
    expect(sync([old], [{ type: 'range_electric', qty: 1 }], island)).toEqual([{ ...old, host_id: null }]);
  });

  it('puts a slide-in or drop-in range in a range base of its own kind first', () => {
    const both = [cab('slide', 'RB30S', 0), cab('drop', 'RB30D', 30)];
    const apps = sync([], [{ type: 'range_dropin', qty: 1 }, { type: 'range_electric_slide', qty: 1 }], both)!;
    expect(apps.find((a) => a.type === 'range_dropin')!.host_id).toBe('drop');
    expect(apps.find((a) => a.type === 'range_electric_slide')!.host_id).toBe('slide');
    // With only the other kind there, it goes in that.
    expect(sync([], [{ type: 'range_dropin', qty: 1 }], [cab('slide', 'RB30S', 0)])![0].host_id).toBe('slide');
  });

  it('moves an appliance with its cabinet, and leaves it standing when the cabinet goes', () => {
    const list = [{ type: 'range_gas_slide', qty: 1 }];
    const apps = sync([], list, kitchen)!;
    const moved = kitchen.map((c) => (c.id === 'range' ? { ...c, x: 300, y: 200, rotation: 90 } : c));
    const [follows] = sync(apps, list, moved)!;
    expect(follows).toMatchObject({ host_id: 'range', x: 300, y: 200, rotation: 90 });
    const [stays] = sync([follows], list, moved.filter((c) => c.id !== 'range'))!;
    expect(stays).toMatchObject({ host_id: null, x: 300, y: 200, rotation: 90 });
  });

  it('drops the units taken off the list, and adds the ones put on it', () => {
    const apps = sync([], [{ type: 'dishwasher', qty: 2 }], [])!;
    expect(apps).toHaveLength(2);
    // Side by side, 6" apart.
    expect(apps[1].x - apps[0].x).toBeCloseTo(px(30));
    const one = sync(apps, [{ type: 'dishwasher', qty: 1 }], [])!;
    expect(one).toEqual([apps[0]]);
    expect(sync(one, [], [])).toEqual([]);
  });
});

describe('a blind corner sink base', () => {
  const corner = (over: Partial<CabinetSketchCabinet> = {}) => cab('bc', 'SBBC54', 0, over);

  it('has its sink in the open part, beside the blind end', () => {
    expect(sinkSpan(corner(), PRESETS, 54)).toEqual([24, 54]);
    expect(sinkSpan(corner({ corner_side: 'right' }), PRESETS, 54)).toEqual([0, 30]);
    expect(sinkSpan(cab('p', 'BBC45', 0), PRESETS, 45)).toBeNull();
    expect(sinkSpan(cab('s', 'SB36', 0), PRESETS, 36)).toEqual([0, 36]);
    const [solid] = cabinetSolids([corner()], PRESETS, SCALE);
    const [x0, , x1] = solid.sink!.rim;
    expect(x0).toBeGreaterThan(24);
    expect(x1).toBeLessThan(54);
    expect(cabinetSolids([cab('p', 'BBC45', 0)], PRESETS, SCALE)[0].sink).toBeNull();
  });

  it('takes the disposal, under the middle of its open part, when there is no sink base', () => {
    const [disposal] = sync([], [{ type: 'garbage_disposal', qty: 1 }], [corner()])!;
    expect(disposal.host_id).toBe('bc');
    expect(disposal.x + disposal.width / 2).toBeCloseTo(40 + px(24 + 30 / 2));
    // A sink base comes first; a plain blind corner takes none.
    expect(sync([], [{ type: 'garbage_disposal', qty: 1 }], [corner(), cab('s', 'SB36', 54)])![0].host_id).toBe('s');
    expect(sync([], [{ type: 'garbage_disposal', qty: 1 }], [cab('p', 'BBC45', 0)])![0].host_id).toBeNull();
  });
});

describe('placeDroppedAppliance', () => {
  it('goes into the cabinet it is dropped on, else lines up beside the cabinets', () => {
    const kitchen = [cab('b1', 'B30', 0), cab('range', 'RB30S', 30)];
    const [range] = sync([], [{ type: 'range_electric_slide', qty: 1 }], [])!;
    // Dropped over the range base: in it.
    const onBase = placeDroppedAppliance({ ...range, x: 40 + px(32), y: 45 }, [range], kitchen, NO_WALLS, PRESETS, SCALE);
    expect(onBase).toMatchObject({ host_id: 'range', x: 40 + px(30), y: 40 });
    // A freestanding one dropped there isn't taken in: it lines up with the run, standing on its own.
    const [free] = sync([], [{ type: 'range_electric', qty: 1 }], [])!;
    const stands = placeDroppedAppliance({ ...free, x: 40 + px(62), y: 44 }, [free], kitchen, NO_WALLS, PRESETS, SCALE);
    expect(stands.host_id).toBeNull();
    expect(stands.x).toBeCloseTo(40 + px(60));
    expect(stands.y).toBeCloseTo(40);
    // A dishwasher dropped just past the run's end butts against it, backs level.
    const [dw] = sync([], [{ type: 'dishwasher', qty: 1 }], [])!;
    const beside = placeDroppedAppliance({ ...dw, x: 40 + px(62), y: 44 }, [dw], kitchen, NO_WALLS, PRESETS, SCALE);
    expect(beside.host_id).toBeNull();
    expect(beside.x).toBeCloseTo(40 + px(60));
    expect(beside.y).toBeCloseTo(40);
  });

  it('counts free-standing floor appliances as neighbours, not ones in a cabinet', () => {
    const apps = sync([], [{ type: 'dishwasher', qty: 1 }, { type: 'range_gas_slide', qty: 1 }], [cab('range', 'RB30S', 0)])!;
    expect(applianceNeighbors(apps).map((n) => n.id)).toEqual([apps.find((a) => a.type === 'dishwasher')!.id]);
  });
});

describe('sinks and appliances in 3D', () => {
  it('sets a sink in each sink base, one or two bowls, inside the cabinet', () => {
    const [plain, apron, b30] = cabinetSolids([cab('s', 'SB36', 0), cab('f', 'FSB33', 36), cab('b', 'B30', 69)], PRESETS, SCALE, 2);
    expect(b30.sink).toBeNull();
    expect(plain.sink!.bowls).toHaveLength(2);
    const [x0, z0, x1, z1] = plain.sink!.rim;
    expect(x0).toBeGreaterThan(0);
    expect(x1).toBeLessThan(36);
    expect(z0).toBeGreaterThan(plain.sink!.faucet[1]);
    expect(z1).toBe(22);
    // An apron front runs out to the doors.
    expect(apron.sink!.rim[3]).toBe(24);
    expect(sinkLayout(30, 24, 1).bowls).toHaveLength(1);
  });

  it('stands each appliance at its height: range in its base, microwave under its upper, oven in its opening', () => {
    const kitchen = [cab('range', 'RB30S', 0), cab('over', 'W3015', 0), cab('oven', 'OC33', 40), cab('w', 'W3030', 80)];
    const apps = sync([], [
      { type: 'range_gas_slide', qty: 1 },
      { type: 'microwave_otr', qty: 1 },
      { type: 'wall_oven', qty: 1 },
      { type: 'cooktop_gas', qty: 1 },
    ], kitchen)!;
    const solids = Object.fromEntries(applianceSolids(apps, kitchen, PRESETS, SCALE).map((s) => [s.appliance.type, s]));
    expect(solids.range_gas_slide).toMatchObject({ bottom: 0, height: 36, replacesHost: true, hostId: 'range' });
    // The short upper over the range lines its top up with the 30" one (84"), so it starts at 69"; the microwave hangs under it.
    expect(solids.microwave_otr.bottom + solids.microwave_otr.height).toBeCloseTo(69);
    expect(solids.wall_oven).toMatchObject({ bottom: 30, height: 30, hostId: 'oven' });
    expect(solids.wall_oven.back).toBeGreaterThan(24);
    expect(solids.cooktop_gas.bottom).toBe(36);
    expect(applianceSpec('steam_oven').code).toBe('STEA');
  });

  it('hangs a chimney hood 30" over the cooktop, its cover up to the ceiling or to an upper over it', () => {
    const kitchen = [cab('w1', 'W3030', -30), cab('range', 'RB30S', 0), cab('w2', 'W3030', 30)];
    const apps = sync([], [{ type: 'hood_chimney', qty: 1 }], kitchen)!;
    expect(apps[0].host_id).toBe('range');
    // Uppers either side of it, none over it: canopy from 66", cover on up to the 96" ceiling.
    const [open] = applianceSolids(apps, kitchen, PRESETS, SCALE);
    expect(open).toMatchObject({ bottom: 66, height: 30, hostId: 'range' });
    // A short upper over the range (its top lined up with the 30" ones' at 84"): the cover stops under it.
    const under = [...kitchen, cab('over', 'W3015', 0)];
    const [capped] = applianceSolids(apps, under, PRESETS, SCALE);
    expect(capped.bottom).toBe(57);
    expect(capped.bottom + capped.height).toBeCloseTo(69);
  });
});
