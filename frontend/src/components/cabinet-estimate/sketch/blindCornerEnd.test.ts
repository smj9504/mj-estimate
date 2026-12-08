import { describe, it, expect } from 'vitest';
import { coveredBlindEnd, settleBlindEnds, withPatches } from './blindCornerEnd';
import type { PresetCatalog } from './cabinetSketchLayout';
import type { CabinetSketchAppliance, CabinetSketchCabinet } from '../../../types/cabinetSketch';

const SCALE = 20; // px per foot: 1" = 5/3 px
const px = (inches: number) => (inches / 12) * SCALE;
const PRESETS: PresetCatalog = {
  B36: { width: 36, height: 34.5 },
  B30: { width: 30, height: 34.5 },
  BBC45: { width: 45, height: 34.5, specialty: 'blind_corner' },
  SBBC54: { width: 54, height: 34.5, specialty: 'blind_corner_sink' },
  WBC27: { width: 27, height: 30, specialty: 'blind_corner_wall' },
  W3030: { width: 30, height: 30 },
};

const cab = (id: string, code: string, x: number, y: number, rotation = 0, over: Partial<CabinetSketchCabinet> = {}): CabinetSketchCabinet => {
  const wall = code.startsWith('W');
  return {
    id,
    preset_code: code,
    cab_type: wall ? 'wall' : 'base',
    x,
    y,
    width: px(PRESETS[code].width),
    height: px(wall ? 12 : 24),
    rotation,
    label: code,
    location: 'perimeter',
    ...over,
  };
};

// A blind corner on the north wall, x 0-54"; a B36 down a side wall, its
// back on that wall, set against the front of one end.
const corner = cab('bc', 'SBBC54', 0, 0);
const eastRun = cab('e', 'B36', px(54), px(24), 90); // back on x = 54", running south
const westRun = cab('w', 'B36', 0, px(24 + 36), -90); // back on x = 0, running south
const end = (cabinets: CabinetSketchCabinet[], appliances: CabinetSketchAppliance[] = []) =>
  coveredBlindEnd(cabinets[0], cabinets, appliances, PRESETS, SCALE);

describe('coveredBlindEnd', () => {
  it('is the end the other run is set against', () => {
    expect(end([corner, eastRun])).toEqual({ side: 'right', by: 'e' });
    expect(end([corner, westRun])).toEqual({ side: 'left', by: 'w' });
    expect(end([cab('bc', 'BBC45', 0, 0), westRun])).toEqual({ side: 'left', by: 'w' });
  });

  it('is none with nothing against either end, or something against both', () => {
    expect(end([corner])).toBeNull();
    expect(end([corner, eastRun, westRun])).toBeNull();
    // A cabinet beside it in its own run covers no end.
    expect(end([corner, cab('n', 'B30', px(54), 0)])).toBeNull();
    // Not a blind corner.
    expect(end([cab('b', 'B36', 0, 0), eastRun])).toBeNull();
  });

  it('takes a range standing against a base end, and covers an upper only by uppers', () => {
    const range: CabinetSketchAppliance = {
      id: 'r', type: 'range_electric', x: px(54), y: px(24), width: px(30), height: px(27), rotation: 90, host_id: null,
    };
    expect(end([corner], [range])).toEqual({ side: 'right', by: 'r' });
    const upper = cab('wbc', 'WBC27', 0, 0);
    expect(coveredBlindEnd(upper, [upper, eastRun], [], PRESETS, SCALE)).toBeNull();
    const upperRun = cab('wr', 'W3030', px(27), px(12), 90);
    expect(coveredBlindEnd(upper, [upper, upperRun], [], PRESETS, SCALE)).toEqual({ side: 'right', by: 'wr' });
  });
});

describe('settleBlindEnds', () => {
  it('turns a blind corner when the run is set against its end, or when it is placed against one', () => {
    // The side run dropped in front of the right end of a corner already there.
    expect(settleBlindEnds([corner], [corner, eastRun], [], PRESETS, SCALE)).toEqual([{ id: 'bc', corner_side: 'right' }]);
    // The corner dropped with its left end against a run already there: left is its end already.
    expect(settleBlindEnds([westRun], [westRun, corner], [], PRESETS, SCALE)).toEqual([]);
    // Moved there, turned the other way first.
    const turned = { ...corner, corner_side: 'right' as const, x: corner.x + 30 };
    expect(settleBlindEnds([westRun, turned], [westRun, corner], [], PRESETS, SCALE)).toEqual([]);
    expect(
      settleBlindEnds([westRun, turned], [westRun, { ...corner, corner_side: 'right' }], [], PRESETS, SCALE)
    ).toEqual([{ id: 'bc', corner_side: 'left' }]);
  });

  it("leaves an end turned by hand while nothing near it moves", () => {
    const byHand = { ...corner, corner_side: 'left' as const };
    const before = [byHand, eastRun, cab('far', 'B30', 400, 400)];
    const after = withPatches(before, [{ id: 'far', x: 420 }]);
    expect(settleBlindEnds(before, after, [], PRESETS, SCALE)).toEqual([]);
    // Turning it by hand moves nothing.
    expect(settleBlindEnds([corner, eastRun], withPatches([corner, eastRun], [{ id: 'bc', corner_side: 'left' }]), [], PRESETS, SCALE)).toEqual([]);
  });
});
