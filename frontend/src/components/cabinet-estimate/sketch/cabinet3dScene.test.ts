import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { WALL_HEIGHT_IN, applianceSolids, cabinetSolids, type Pt2 } from './cabinet3dModel';
import { buildCabinetScene, crownBand } from './cabinet3dScene';
import { reconcileCabinets, type PresetCatalog } from './cabinetSketchLayout';
import { CROWN_BANDS } from './cabinetFronts';

const SCALE = 20; // px per foot
const PRESETS: PresetCatalog = {
  WDC24: { width: 24, height: 30, specialty: 'diagonal_corner_wall' },
};
const OUT = 2.75;
const MITER = OUT * (Math.SQRT2 - 1); // how far a 45° crown's miter reaches past the joint

const close = (pts: Pt2[], expected: Pt2[]) => {
  expect(pts).toHaveLength(expected.length);
  pts.forEach(([x, z], i) => {
    expect(x).toBeCloseTo(expected[i][0]);
    expect(z).toBeCloseTo(expected[i][1]);
  });
};

describe('crownBand', () => {
  it('leaves a square joint where the next cabinet\'s crown carries straight on', () => {
    const box: Pt2[] = [[0, 0], [30, 0], [30, 12], [0, 12]];
    close(crownBand(box, ['flush', 'joint', 'out', 'out'], OUT), [[-OUT, 0], [30, 0], [30, 12 + OUT], [-OUT, 12 + OUT]]);
  });

  it('carries a diagonal corner\'s angled crown on to the miter with each neighbour\'s', () => {
    // Back, run end (joint), angled face, leg end (joint), leg back.
    const wdc: Pt2[] = [[0, 0], [24, 0], [24, 12], [12, 24], [0, 24]];
    close(crownBand(wdc, ['flush', 'joint', 'out', 'joint', 'flush'], OUT), [
      [0, 0],
      [24, 0],
      [24, 12 + OUT], // in line with the next upper's crown front…
      [24 + MITER, 12 + OUT], // …to the miter
      [12 + OUT, 24 + MITER],
      [12 + OUT, 24],
      [0, 24],
    ]);
  });

  it('mitres an angle end\'s cut into the crown of the run it ends', () => {
    // Back, 45° cut, the full-depth end joining the run.
    const wea: Pt2[] = [[0, 0], [12, 0], [0, 12]];
    close(crownBand(wea, ['flush', 'out', 'joint'], OUT), [
      [0, 0],
      [12 + OUT * Math.SQRT2, 0], // the cut runs on to the wall
      [MITER, 12 + OUT],
      [0, 12 + OUT],
    ]);
  });
});

describe('crown molding in the scene', () => {
  it('stops flush at both backs of a diagonal corner, with no wall drawn behind either', () => {
    const [shape] = reconcileCabinets(
      [],
      [{ code: 'WDC24', cab_type: 'wall', location: 'perimeter', width_inches: 24, height_inches: 30, specialty_type: 'diagonal_corner_wall', qty: 1 }],
      [],
      PRESETS,
      SCALE
    )!;
    const [solid] = cabinetSolids([shape], PRESETS, SCALE);
    const root = buildCabinetScene([solid], [], new Set(), { crown: true });
    root.updateMatrixWorld(true);
    const group = root.children.find((c) => c.userData.cabinetId === solid.cabinet.id)!;
    const top = solid.bottom + solid.height;
    const crowns = group.children.filter(
      (m): m is THREE.Mesh => m instanceof THREE.Mesh && new THREE.Box3().setFromObject(m).min.y >= top - 0.01
    );
    expect(crowns).toHaveLength(CROWN_BANDS.length);
    for (const crown of crowns) {
      const box = new THREE.Box3().setFromObject(crown);
      expect(box.min.x).toBeCloseTo(solid.x); // the side leg's back
      expect(box.min.z).toBeCloseTo(solid.z); // its own back
    }
  });
});

describe('a chimney hood in the scene', () => {
  it('tapers from a canopy the hood\'s width to a cover at the wall that runs to the ceiling', () => {
    const appliance = { id: 'h', type: 'hood_chimney', host_id: null, x: 0, y: 0, width: 50, height: (20 / 12) * SCALE, rotation: 0 };
    const [hood] = applianceSolids([appliance], [], PRESETS, SCALE);
    const root = buildCabinetScene([], [], new Set(), { appliances: [hood] });
    root.updateMatrixWorld(true);
    const group = root.children.find((c) => c.children.length === 3)!;
    const boxes = group.children.map((m) => new THREE.Box3().setFromObject(m));
    const whole = boxes.reduce((all, b) => all.union(b), new THREE.Box3());
    expect(whole.min.y).toBeCloseTo(66);
    expect(whole.max.y).toBeCloseTo(WALL_HEIGHT_IN);
    expect(whole.max.x - whole.min.x).toBeCloseTo(30);
    expect(whole.max.z - whole.min.z).toBeCloseTo(20);
    // The cover, the topmost piece: narrower and shallower than the canopy, against the wall.
    const cover = boxes.reduce((a, b) => (b.max.y > a.max.y || (b.max.y === a.max.y && b.min.y > a.min.y) ? b : a));
    expect(cover.max.x - cover.min.x).toBeLessThan(15);
    expect(cover.min.z).toBeCloseTo(0);
    expect(cover.max.z).toBeCloseTo(10);
  });
});
