import { describe, expect, it } from 'vitest';
import type { BEFixture, BEPoint, BERoom, BESketchData, BEWall } from '../../../../types/bathroomSketch';
import { BE_FIXTURE_DEFAULTS, EMPTY_BE_SKETCH } from '../../../../types/bathroomSketch';
import { canFlip, fitFixture, isOnWall, placeNew, wallPlan } from './wallFit';
import { BATHROOM_PRESETS } from './bePresets';

const FT = 40;
const IN = FT / 12;

const wall = (id: string, x0: number, y0: number, x1: number, y1: number): BEWall => ({
  id, start: { x: x0 * FT, y: y0 * FT }, end: { x: x1 * FT, y: y1 * FT }, thickness: 4, heightInches: 96,
});
const room = (id: string, walls: BEWall[], extra: Partial<BERoom> = {}): BERoom => ({
  id, name: id, roomType: 'bathroom', boundary: walls.map((w) => w.start), wallIds: walls.map((w) => w.id),
  heightInches: 96, floorAreaSF: 1, netFloorAreaSF: 1, wallAreaSF: 1, perimeterLF: 1, ...extra,
});
const sketch = (walls: BEWall[], rooms: BERoom[], fixtures: BEFixture[] = []): BESketchData => ({
  ...EMPTY_BE_SKETCH, walls, rooms, fixtures, settings: { ...EMPTY_BE_SKETCH.settings, pixelsPerFoot: FT },
});
/** Placed by its middle, in feet */
const fix = (type: BEFixture['type'], x: number, y: number, extra: Partial<BEFixture> = {}): BEFixture => ({
  id: type, type, position: { x: x * FT, y: y * FT }, rotation: 0,
  dimensions: { ...BE_FIXTURE_DEFAULTS[type] }, properties: {}, ...extra,
});
/** Its sides on the plan, inches (turned by quarter turns) */
const sides = (f: BEFixture) => {
  const quarter = Math.round(f.rotation / 90) % 2 === 1;
  const w = quarter ? f.dimensions.height : f.dimensions.width;
  const h = quarter ? f.dimensions.width : f.dimensions.height;
  const r = (v: number) => Math.round(v * 100) / 100 + 0;
  return {
    left: r(f.position.x / IN - w / 2), right: r(f.position.x / IN + w / 2),
    top: r(f.position.y / IN - h / 2), bottom: r(f.position.y / IN + h / 2),
  };
};
const to = (x: number, y: number): BEPoint => ({ x: x * IN, y: y * IN });

// An 8' wide, 10' deep bathroom
const box = (w = 8, h = 10) => [wall('n', 0, 0, w, 0), wall('e', w, 0, w, h), wall('s', w, h, 0, h), wall('w', 0, h, 0, 0)];
const BATH = box();
const bath = sketch(BATH, [room('bath', BATH)]);
const plan = wallPlan(bath);

describe('a tub or shower, and the walls', () => {
  const tub = fix('bathtub', 4, 5);

  it('stops at a wall it is dragged past, its middle past it or not', () => {
    for (const y of [10, -5, -60]) {
      expect(sides(fitFixture(plan, tub, { ...tub, position: to(48, y) }, 'drag')!)).toMatchObject({ top: 0, bottom: 32 });
    }
    expect(sides(fitFixture(plan, tub, { ...tub, position: to(200, 200) }, 'drag')!)).toMatchObject({ right: 96, bottom: 120 });
  });

  it('meets a wall it is let go near, and stays where it is further off', () => {
    expect(sides(fitFixture(plan, tub, { ...tub, position: to(48, 21) }, 'drag')!).top).toBe(0);
    expect(sides(fitFixture(plan, tub, { ...tub, position: to(48, 30) }, 'drag')!).top).toBe(14);
    // A corner: both
    expect(sides(fitFixture(plan, tub, { ...tub, position: to(34, 20) }, 'drag')!)).toMatchObject({ left: 0, top: 0 });
  });

  it('can be nudged off a wall, not through it', () => {
    const on = { ...tub, position: to(30, 16) };
    expect(sides(fitFixture(plan, on, { ...on, position: to(30, 17) }, 'nudge')!).top).toBe(1);
    expect(sides(fitFixture(plan, on, { ...on, position: to(30, 15) }, 'nudge')!).top).toBe(0);
  });

  it('is not drawn to a wall when freestanding, but kept inside them', () => {
    const free = { ...tub, properties: { bathtubSubType: 'freestanding' as const } };
    expect(sides(fitFixture(plan, free, { ...free, position: to(48, 20) }, 'drag')!).top).toBe(4);
    expect(sides(fitFixture(plan, free, { ...free, position: to(48, 2) }, 'drag')!).top).toBe(0);
  });

  it('turns where there is room, moved off the wall, and not where there is none', () => {
    const on = { ...tub, position: to(30, 16) };
    const turned = fitFixture(plan, on, { ...on, rotation: 90 })!;
    expect(turned.dimensions).toEqual(on.dimensions);
    expect(sides(turned)).toEqual({ left: 0, right: 32, top: 0, bottom: 60 });
    // Against one wall, still against it; and turned back, where it was
    const left = { ...tub, position: to(30, 54) };
    const once = fitFixture(plan, left, { ...left, rotation: 90 })!;
    expect(sides(once)).toEqual({ left: 0, right: 32, top: 24, bottom: 84 });
    expect(sides(fitFixture(plan, once, { ...once, rotation: 0 })!)).toEqual(sides(left));
    const right = { ...tub, position: to(66, 104) };
    expect(sides(fitFixture(plan, right, { ...right, rotation: 270 })!)).toEqual({ left: 64, right: 96, top: 60, bottom: 120 });
    // Off the walls, about its middle
    const free = { ...tub, position: to(48, 60) };
    expect(fitFixture(plan, free, { ...free, rotation: 90 })!.position).toEqual(free.position);
    const small = box(5, 4);
    const tight = wallPlan(sketch(small, [room('bath', small)]));
    expect(fitFixture(tight, on, { ...on, rotation: 90 })).toBeNull();
  });

  it('given a size, keeps its sides on the walls and grows up to the others', () => {
    const on = { ...tub, position: to(30, 16) };
    const sized = fitFixture(plan, on, { ...on, dimensions: { width: 72, height: 42 } })!;
    expect(sides(sized)).toEqual({ left: 0, right: 72, top: 0, bottom: 42 });
    const right = { ...tub, position: to(66, 104) };
    expect(sides(fitFixture(plan, right, { ...right, dimensions: { width: 48, height: 30 } })!))
      .toEqual({ left: 48, right: 96, top: 90, bottom: 120 });
    const wide = fitFixture(plan, on, { ...on, dimensions: { width: 110, height: 32 } })!;
    expect(sides(wide)).toMatchObject({ left: 0, right: 96 });
    expect(wide.dimensions).toEqual({ width: 96, height: 32 });
  });

  it('by its handles, its side stops at the wall or meets one it is left near, else to the inch', () => {
    const on = { ...tub, position: to(30, 16) };
    const by = (right: number, bottom = 32) => fitFixture(plan, on, {
      ...on, position: to(right / 2, bottom / 2), dimensions: { width: right, height: bottom },
    }, 'handles')!;
    expect(sides(by(120))).toEqual({ left: 0, right: 96, top: 0, bottom: 32 });
    expect(sides(by(94))).toEqual({ left: 0, right: 96, top: 0, bottom: 32 });
    expect(sides(by(70.4, 40.3))).toEqual({ left: 0, right: 70, top: 0, bottom: 40 });
    // Fitted again, it stays
    const once = by(120);
    expect(sides(fitFixture(plan, on, once, 'handles')!)).toEqual(sides(once));
  });

  it('keeps its size between walls drawn a hair short of it', () => {
    const walls = [wall('n', 0, 0, 4.99, 0), wall('e', 4.99, 0, 4.99, 8), wall('s', 4.99, 8, 0, 8), wall('w', 0, 8, 0, 0)];
    const p = wallPlan(sketch(walls, [room('bath', walls)]));
    const on = { ...tub, position: to(29.94, 60) };
    const moved = fitFixture(p, on, { ...on, position: to(29.94, 10) }, 'drag')!;
    expect(moved.dimensions).toEqual({ width: 60, height: 32 });
    expect(sides(moved).top).toBeCloseTo(0, 0);
  });

  it('bigger than its room, is cut to it', () => {
    const walls = box(4.5, 8);
    const p = wallPlan(sketch(walls, [room('bath', walls)]));
    const moved = fitFixture(p, { ...tub, position: to(27, 40) }, { ...tub, position: to(27, 30) }, 'drag')!;
    expect(moved.dimensions).toEqual({ width: 54, height: 32 });
    expect(sides(moved)).toMatchObject({ left: 0, right: 54 });
  });
});

describe('rooms that are not boxes', () => {
  it("goes round an L's inside corner", () => {
    // 10' x 10' with its top right 5' x 5' out
    const l = [wall('1', 0, 0, 5, 0), wall('2', 5, 0, 5, 5), wall('3', 5, 5, 10, 5), wall('4', 10, 5, 10, 10), wall('5', 10, 10, 0, 10), wall('6', 0, 10, 0, 0)];
    const p = wallPlan(sketch(l, [room('bath', l)]));
    const shower = fix('shower', 2.5, 2.5);
    const s = sides(fitFixture(p, shower, { ...shower, position: to(52, 50) }, 'drag')!);
    expect(s.right <= 60.01 || s.top >= 59.99).toBe(true);
    expect(s.right).toBe(60);
  });

  it('keeps off a wall run out into the room, either side of it', () => {
    const walls = [...BATH, wall('stub', 4, 0, 4, 3)];
    const p = wallPlan(sketch(walls, [room('bath', BATH)]));
    const shower = fix('shower', 2, 5);
    expect(sides(fitFixture(p, shower, { ...shower, position: to(36, 18) }, 'drag')!)).toMatchObject({ right: 48, top: 0 });
    expect(sides(fitFixture(p, shower, { ...shower, position: to(60, 18) }, 'drag')!)).toMatchObject({ left: 48, top: 0 });
  });

  it('goes into the next room when dragged there and it fits, else stays in its own', () => {
    const walls = [...BATH, wall('p', 0, 6, 8, 6)];
    const p = wallPlan(sketch(walls, [room('bath', BATH)]));
    const tub = fix('bathtub', 4, 3);
    expect(sides(fitFixture(p, tub, { ...tub, position: to(48, 80) }, 'drag')!).top).toBe(72);
    const closet = [...BATH, wall('p', 0, 8, 8, 8)];
    const q = wallPlan(sketch(closet, [room('bath', BATH)]));
    expect(sides(fitFixture(q, tub, { ...tub, position: to(48, 108) }, 'drag')!).bottom).toBe(96);
  });

  it('lies along an angled wall, its corner on it when it is not turned to it', () => {
    const tri = [wall('a', 0, 0, 10, 0), wall('b', 10, 0, 0, 10), wall('c', 0, 10, 0, 0)];
    const p = wallPlan(sketch(tri, [room('bath', tri)]));
    const shower = fix('shower', 2.5, 2.5);
    const s = sides(fitFixture(p, shower, { ...shower, position: to(70, 70) }, 'nudge')!);
    expect(s.right + s.bottom).toBeCloseTo(120, 1);
  });

  it("holds to a room's outline with no walls drawn, but not a room within a room's", () => {
    const outline = room('bath', BATH, { wallIds: [] });
    const p = wallPlan(sketch([], [outline]));
    const tub = fix('bathtub', 4, 5);
    expect(sides(fitFixture(p, tub, { ...tub, position: to(48, 2) }, 'drag')!).top).toBe(0);
    const nook = room('nook', box(8, 3), { wallIds: [], parentRoomId: 'bath' });
    const q = wallPlan(sketch(BATH, [room('bath', BATH), nook]));
    expect(sides(fitFixture(q, tub, { ...tub, position: to(48, 40) }, 'nudge')!).top).toBe(24);
  });

  it('with no walls at all, goes anywhere', () => {
    const p = wallPlan(sketch([], []));
    const door = fix('door', 1, 1);
    const moved = { ...door, position: to(500, 500) };
    expect(fitFixture(p, door, moved, 'drag')).toBe(moved);
  });
});

describe('what is in a wall or on one', () => {
  it('goes to the nearest wall, turned to it', () => {
    const mirror = fix('mirror', 4, 2 / 12);
    const on = (x: number, y: number) => fitFixture(plan, mirror, { ...mirror, position: to(x, y) }, 'drag')!;
    expect(on(50, 20)).toMatchObject({ rotation: 0, position: { x: 50 * IN, y: 2 * IN } });
    const east = on(90, 60);
    expect(east.rotation).toBe(90);
    expect(sides(east)).toMatchObject({ right: 96, left: 92, top: 45 });
    expect(on(48, 115).rotation).toBe(180);
    expect(on(3, 60).rotation).toBe(270);
    // Dragged out of the room, it's still on the inside
    expect(sides(on(48, -30))).toMatchObject({ top: 0, bottom: 4 });
  });

  it("stops at its wall's corners", () => {
    const mirror = fix('mirror', 4, 2 / 12);
    expect(sides(fitFixture(plan, mirror, { ...mirror, position: to(88, 2) }, 'drag')!)).toMatchObject({ right: 96, top: 0 });
  });

  it('a door: its closed side on the wall, swinging in; a window: in the middle of it', () => {
    const door = fix('door', 4, 5);
    const onSouth = fitFixture(plan, door, { ...door, position: to(48, 100) }, 'drag')!;
    expect(onSouth).toMatchObject({ rotation: 0, wallId: 's' });
    expect(sides(onSouth)).toMatchObject({ bottom: 120, top: 88 });
    const onWest = fitFixture(plan, onSouth, { ...onSouth, position: to(8, 60) }, 'drag')!;
    expect(onWest.wallId).toBe('w');
    expect(sides(onWest)).toMatchObject({ left: 0, right: 32 });

    const window = fix('window', 4, 5);
    const placed = fitFixture(plan, window, { ...window, position: to(90, 60) }, 'drag')!;
    expect(placed).toMatchObject({ wallId: 'e', rotation: 90 });
    expect(placed.position.x).toBeCloseTo(96 * IN, 3);
  });

  it('a door swings out when dragged across its own wall, and flips with a turn', () => {
    const door = fitFixture(plan, fix('door', 4, 5), fix('door', 4, 8), 'drag')!;
    expect(sides(fitFixture(plan, door, { ...door, position: to(48, 118) }, 'drag')!)).toMatchObject({ bottom: 120 });
    const out = fitFixture(plan, door, { ...door, position: to(48, 134) }, 'drag')!;
    expect(sides(out)).toMatchObject({ top: 120, bottom: 152 });
    const flipped = fitFixture(plan, door, { ...door, rotation: 90 })!;
    expect(flipped.rotation).toBe(180);
    expect(sides(flipped)).toMatchObject({ top: 120 });
    // Less than a quarter turn: its wall keeps it as it is
    expect(fitFixture(plan, door, { ...door, rotation: 15 })).toBeNull();
  });

  it('a mirror flips only to a side in a room', () => {
    const mirror = fix('mirror', 4, 2 / 12);
    expect(isOnWall(plan, mirror)).toBe(true);
    expect(canFlip(plan, mirror)).toBe(false);
    const walls = [...BATH, wall('p', 0, 6, 8, 6)];
    const p = wallPlan(sketch(walls, [room('bath', BATH)]));
    const onPartition = fitFixture(p, mirror, { ...mirror, position: to(48, 66) }, 'drag')!;
    expect(sides(onPartition)).toMatchObject({ bottom: 72 });
    expect(sides(fitFixture(p, onPartition, { ...onPartition, rotation: onPartition.rotation + 180 })!)).toMatchObject({ top: 72 });
  });

  it('given a width, its wall side stays put and it keeps to the wall', () => {
    const door = fitFixture(plan, fix('door', 4, 5), fix('door', 4, 8), 'drag')!;
    const wider = fitFixture(plan, door, { ...door, dimensions: { width: 36, height: 36 } })!;
    expect(sides(wider)).toEqual({ left: 30, right: 66, top: 84, bottom: 120 });
    const mirror = fix('mirror', 4, 2 / 12);
    const wide = fitFixture(plan, mirror, { ...mirror, dimensions: { width: 110, height: 4 } })!;
    expect(sides(wide)).toEqual({ left: 0, right: 96, top: 0, bottom: 4 });
  });

  it("by its handles, is cut off at its wall's corner", () => {
    const mirror = fix('mirror', 6, 2 / 12);
    const dragged = { ...mirror, position: to(82, 2), dimensions: { width: 50, height: 4 } };
    expect(sides(fitFixture(plan, mirror, dragged, 'handles')!)).toMatchObject({ left: 57, right: 96 });
  });

  it('runs along split pieces as one wall, not across a wall that meets it', () => {
    const split = [wall('n1', 0, 0, 3, 0), wall('n2', 3, 0, 8, 0), ...BATH.slice(1)];
    const p = wallPlan(sketch(split, [room('bath', split)]));
    const mirror = fix('mirror', 2, 2 / 12);
    expect(sides(fitFixture(p, mirror, { ...mirror, position: to(36, 2) }, 'drag')!)).toMatchObject({ left: 21, right: 51 });

    const walls = [...BATH, wall('stub', 4, 0, 4, 3)];
    const q = wallPlan(sketch(walls, [room('bath', BATH)]));
    expect(sides(fitFixture(q, mirror, { ...mirror, position: to(40, 2) }, 'drag')!)).toMatchObject({ right: 48, top: 0 });
  });

  it("lies along an angled wall", () => {
    const tri = [wall('a', 0, 0, 10, 0), wall('b', 10, 0, 0, 10), wall('c', 0, 10, 0, 0)];
    const p = wallPlan(sketch(tri, [room('bath', tri)]));
    const mirror = fix('mirror', 4, 2 / 12);
    const placed = fitFixture(p, mirror, { ...mirror, position: to(55, 60) }, 'drag')!;
    expect(placed.rotation).toBeCloseTo(135, 1);
    expect((placed.position.x + placed.position.y) / Math.SQRT2 / IN).toBeCloseTo(120 / Math.SQRT2 - 2, 1);
  });

  it('wall lights do, ceiling lights and soffits go anywhere', () => {
    const sconce = fix('light', 4, 5, { properties: { lightType: 'sconce' } });
    expect(isOnWall(plan, fitFixture(plan, sconce, { ...sconce, position: to(48, 50) }, 'drag')!)).toBe(true);
    for (const f of [fix('light', 4, 5, { properties: { lightType: 'recessed' } }), fix('soffit', 4, 5)]) {
      const moved = { ...f, position: to(48, 2) };
      expect(fitFixture(plan, f, moved, 'drag')).toBe(moved);
    }
  });
});

describe('a new fixture', () => {
  const bathRoom = bath.rooms[0];

  it('a tub goes between two walls when it fits them, else in a corner', () => {
    const hall = box(5, 8);
    const d = sketch(hall, [room('bath', hall)]);
    expect(sides(placeNew(d, fix('bathtub', 2.5, 4), d.rooms[0]))).toEqual({ left: 0, right: 60, top: 0, bottom: 32 });
    expect(sides(placeNew(bath, fix('shower', 4, 5), bathRoom))).toMatchObject({ left: 0, top: 0 });
  });

  it('one after another, they keep clear of each other', () => {
    let d = bath;
    for (const type of ['bathtub', 'shower', 'toilet', 'vanity', 'door', 'window'] as const) {
      const placed = placeNew(d, fix(type, 4, 5), bathRoom);
      const s = sides(placed);
      if (type !== 'window') {
        expect(s.left).toBeGreaterThanOrEqual(0);
        expect(s.top).toBeGreaterThanOrEqual(0);
        expect(s.right).toBeLessThanOrEqual(96);
        expect(s.bottom).toBeLessThanOrEqual(120);
        for (const o of d.fixtures.map(sides)) {
          expect(s.left >= o.right - 0.01 || s.right <= o.left + 0.01 || s.top >= o.bottom - 0.01 || s.bottom <= o.top + 0.01).toBe(true);
        }
      }
      if (type === 'door' || type === 'window') expect(placed.wallId).toBeTruthy();
      d = { ...d, fixtures: [...d.fixtures, placed] };
    }
  });

  it('a tub longer than the room is cut to it', () => {
    const tiny = box(4, 4.5);
    const d = sketch(tiny, [room('bath', tiny)]);
    const tub = placeNew(d, fix('bathtub', 2, 2.25), d.rooms[0]);
    expect(tub.dimensions).toEqual({ width: 54, height: 32 });
    const s = sides(tub);
    expect([s.top, s.bottom]).toEqual([0, 54]);
  });

  it('a ceiling light stays in the middle; with no walls, so does anything', () => {
    const light = fix('light', 4, 5, { properties: { lightType: 'standard' } });
    expect(placeNew(bath, light, bathRoom)).toBe(light);
    const tub = fix('bathtub', 4, 5);
    expect(placeNew(sketch([], []), tub)).toBe(tub);
  });
});

describe('the starting layouts', () => {
  it.each(BATHROOM_PRESETS.map((p) => [p.id, p] as const))("%s: its tub and shower are inside the walls, its door on one", (_id, preset) => {
    const walls = box(preset.widthFt, preset.depthFt);
    const p = wallPlan(sketch(walls, [room('bath', walls)]));
    for (const f of preset.fixtures) {
      const placed = fix(f.type, f.relX, f.relY, f.dimensions ? { dimensions: f.dimensions } : {});
      if (f.type === 'door') expect(isOnWall(p, placed)).toBe(true);
      if (f.type !== 'bathtub' && f.type !== 'shower') continue;
      const s = sides(placed);
      expect(s.left).toBeGreaterThanOrEqual(-0.1);
      expect(s.top).toBeGreaterThanOrEqual(-0.1);
      expect(s.right).toBeLessThanOrEqual(preset.widthFt * 12 + 0.1);
    }
  });
});
