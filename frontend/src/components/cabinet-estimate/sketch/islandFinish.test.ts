import { describe, it, expect } from 'vitest';
import type { CabinetSketchAppliance, CabinetSketchCabinet } from '../../../types/cabinetSketch';
import { cutOutline, islandCornerSpots, islandShape, toCabinetLocal, type IslandDesign } from './islandFinish';
import { islandTopPieces, pointOnCabinet, topAreaSf } from './cabinetSketchLayout';

const SCALE = 24; // px per foot: 1" = 2 px
const px = (inches: number) => inches * 2;

const base = (id: string, xIn: number, yIn: number, rotation = 0, widthIn = 30): CabinetSketchCabinet => ({
  id,
  preset_code: `B${widthIn}`,
  cab_type: 'base',
  x: px(xIn),
  y: px(yIn),
  width: px(widthIn),
  height: px(24),
  rotation,
  label: `B${widthIn}`,
  location: 'island',
  width_in: widthIn,
  depth_in: 24,
  height_in: 34.5,
});

// A straight 90" island, doors toward the bottom of the screen.
const row = [base('a', 0, 0), base('b', 30, 0), base('c', 60, 0)];
const design = (over: Partial<IslandDesign> = {}): IslandDesign => ({ seatingIn: 0, corners: [], style: 'flat', posts: 'none', ...over });
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y) < 0.01;

describe('islandCornerSpots', () => {
  it('offers the four outside corners; only the backs, with finished faces on both sides, take a clip', () => {
    const spots = islandCornerSpots(row, SCALE);
    const named = spots.map((s) => `${s.cabinet_id}:${s.corner}:${s.clip}`).sort();
    expect(named).toEqual(['a:back_left:true', 'a:front_left:false', 'c:back_right:true', 'c:front_right:false']);
    const backRight = spots.find((s) => s.corner === 'back_right')!;
    // The 24" end has a door at its far end: up to 2" short of it.
    expect(backRight.maxClipIn).toBe(22);
    // A rounded top corner keeps the box's corner under it: about 3.4 times the 1.5" overhang.
    expect(backRight.maxRoundIn).toBeGreaterThanOrEqual(4.5);
    expect(backRight.maxRoundIn).toBeLessThanOrEqual(5.5);
  });

  it('halves a clip along a side whose other end can be clipped too', () => {
    const short = [base('s', 0, 0, 0, 30)];
    const back = islandCornerSpots(short, SCALE).find((s) => s.corner === 'back_left')!;
    // 30" back, both of its ends clippable: 14"; the 24" end: 22". The smaller wins.
    expect(back.maxClipIn).toBe(14);
  });

  it('a two-sided island has doors on both long sides: no clips', () => {
    const twoSided = [base('f', 0, 0), base('g', 30, 0, 180)];
    expect(islandCornerSpots(twoSided, SCALE).every((s) => !s.clip)).toBe(true);
  });
});

describe('islandShape', () => {
  it('a clipped back corner cuts the cabinets and the top, and its face is an end', () => {
    const shape = islandShape(row, SCALE, design({ corners: [{ cabinet_id: 'c', corner: 'back_right', kind: 'clip', size_in: 10 }] }));
    expect(shape.clipped).toBe(1);
    expect(shape.body[0]).toHaveLength(5);
    expect(shape.top[0]).toHaveLength(5);
    // The back is 80" (90" less the 10" cut), the ends 24" + 14" + the 14.1" angled face.
    expect(shape.backLf).toBe(6.7);
    expect(shape.endLf).toBe(4.3);
    expect(shape.cuts.map((c) => c.cabinet_id)).toEqual(['c']);
    // The cut goes 10" back along each side of the box.
    const outline = cutOutline(row[2], shape.cuts)!;
    expect(outline.some((p) => near(p, { x: px(20), y: 0 }))).toBe(true);
    expect(outline.some((p) => near(p, { x: px(30), y: px(10) }))).toBe(true);
    expect(cutOutline(row[0], shape.cuts)).toBeNull();
    // The top's cut runs 1.5" out from the box's, parallel to it.
    // Box cut x - y = 80"; the top's, 1.5" out, crosses the top's back (1.5" behind) and end (1.5" past).
    const out = 80 + 1.5 * Math.SQRT2;
    expect(shape.top[0].some((p) => near(p, { x: px(out - 1.5), y: px(-1.5) }))).toBe(true);
    expect(shape.top[0].some((p) => near(p, { x: px(91.5), y: px(91.5 - out) }))).toBe(true);
  });

  it('the top is still priced as the full rectangle', () => {
    const before = topAreaSf(islandTopPieces(row, SCALE, 0), SCALE);
    expect(before).toBeCloseTo((93 * 27) / 144, 0);
  });

  it('a rounded corner rounds the top only, never past the box corner', () => {
    const shape = islandShape(row, SCALE, design({ corners: [{ cabinet_id: 'c', corner: 'front_right', kind: 'round', size_in: 40 }] }));
    expect(shape.rounded).toBe(1);
    expect(shape.clipped).toBe(0);
    expect(shape.body[0]).toHaveLength(4);
    expect(shape.top[0].length).toBeGreaterThan(4);
    expect(shape.cuts).toEqual([]);
  });

  it('a clip asked of a front corner is not made', () => {
    const shape = islandShape(row, SCALE, design({ corners: [{ cabinet_id: 'a', corner: 'front_left', kind: 'clip', size_in: 10 }] }));
    expect(shape.clipped).toBe(0);
    expect(shape.body[0]).toHaveLength(4);
  });

  it('back panels break at each cabinet', () => {
    const shape = islandShape(row, SCALE, design());
    const back = shape.faces.find((f) => f.kind === 'back')!;
    expect(back.lengthIn).toBeCloseTo(90);
    expect(back.breaks.map((t) => Math.round(t / 2))).toEqual([30, 60]);
    const ends = shape.faces.filter((f) => f.kind === 'end');
    expect(ends).toHaveLength(2);
    expect(ends.every((f) => f.breaks.length === 0)).toBe(true);
  });

  it('posts stand at every outside corner, and between back panels when asked', () => {
    expect(islandShape(row, SCALE, design({ posts: 'none' })).posts).toHaveLength(0);
    expect(islandShape(row, SCALE, design({ posts: 'corners' })).posts).toHaveLength(4);
    expect(islandShape(row, SCALE, design({ posts: 'corners_between' })).posts).toHaveLength(6);
    // A clipped corner has two corners of its own.
    const clipped = islandShape(
      row,
      SCALE,
      design({ posts: 'corners', corners: [{ cabinet_id: 'c', corner: 'back_right', kind: 'clip', size_in: 10 }] })
    );
    expect(clipped.posts).toHaveLength(5);
  });

  it('a corner post stands out 1.25" past both sides it joins', () => {
    const shape = islandShape([base('s', 0, 0)], SCALE, design({ posts: 'corners' }));
    const backLeft = shape.posts.find((p) => p.center.x < px(5) && p.center.y < px(5))!;
    const xs = backLeft.outline.map((p) => p.x);
    const ys = backLeft.outline.map((p) => p.y);
    expect(Math.min(...xs)).toBeCloseTo(-px(1.25));
    expect(Math.min(...ys)).toBeCloseTo(-px(1.25));
    expect(Math.max(...xs)).toBeCloseTo(px(2.25));
  });

  it('a two-sided island shows only its ends, each 48" in two panels', () => {
    const twoSided = [base('f', 0, 0), base('g', 30, 0, 180)];
    const shape = islandShape(twoSided, SCALE, design());
    expect(shape.backLf).toBe(0);
    expect(shape.endLf).toBe(8);
    expect(shape.faces.every((f) => f.breaks.length === 1)).toBe(true);
  });

  it('a side against a wall takes no panel, no post and no clip', () => {
    // A wall along the island's right end (x = 90"), 4 px thick.
    const wall = { id: 'w', start_x: px(90) + 2, start_y: px(-20), end_x: px(90) + 2, end_y: px(40), thickness: 4, color: '#333', length_ft: 5 };
    const shape = islandShape(row, SCALE, design({ posts: 'corners' }), { walls: [wall] });
    expect(shape.faces.filter((f) => f.kind === 'end')).toHaveLength(1);
    expect(shape.endLf).toBe(2);
    expect(shape.posts).toHaveLength(2);
    const spots = islandCornerSpots(row, SCALE, 0, { walls: [wall] });
    expect(spots.find((s) => s.corner === 'back_right')!.clip).toBe(false);
    expect(spots.find((s) => s.corner === 'back_left')!.clip).toBe(true);
  });

  it('finds the corners on a top drawn some other way', () => {
    // A top with no overhang at all: the cabinets' own outline.
    const flush = [[
      { x: 0, y: 0 }, { x: px(90), y: 0 }, { x: px(90), y: px(24) }, { x: 0, y: px(24) },
    ]];
    const shape = islandShape(row, SCALE, design({ corners: [{ cabinet_id: 'a', corner: 'back_left', kind: 'clip', size_in: 6 }] }), { top: flush });
    expect(shape.clipped).toBe(1);
    expect(shape.top[0]).toHaveLength(5);
  });

  it('works on a turned island', () => {
    const turned = [base('t', 100, 100, 90)];
    const shape = islandShape(turned, SCALE, design({ corners: [{ cabinet_id: 't', corner: 'back_left', kind: 'clip', size_in: 6 }] }));
    expect(shape.clipped).toBe(1);
    const local = cutOutline(turned[0], shape.cuts)!;
    expect(local.some((p) => near(p, { x: px(6), y: 0 }))).toBe(true);
    expect(local.some((p) => near(p, { x: 0, y: px(6) }))).toBe(true);
    const corner = pointOnCabinet(turned[0], 0, 0);
    expect(near(toCabinetLocal(turned[0], corner), { x: 0, y: 0 })).toBe(true);
  });
});

describe('a dishwasher in the island', () => {
  // A B30, a 24" dishwasher, and a B30: the dishwasher stands in the island's run.
  const dw = (xIn: number): CabinetSketchAppliance => ({ id: 'dw', type: 'dishwasher', x: px(xIn), y: 0, width: px(24), height: px(24), rotation: 0, host_id: null });
  const run = [base('a', 0, 0), base('b', 54, 0)];

  it('the back runs on across it, one panel per box, and it is the only stretch with no cabinet behind', () => {
    const shape = islandShape(run, SCALE, design(), { appliances: [dw(30)] });
    const backs = shape.faces.filter((f) => f.kind === 'back');
    expect(backs).toHaveLength(1);
    expect(backs[0].lengthIn).toBeCloseTo(84);
    expect(backs[0].breaks.map((t) => Math.round(t / 2))).toEqual([30, 54]);
    expect(backs[0].bare.map(([t0, t1]) => [Math.round(t0 / 2), Math.round(t1 / 2)])).toEqual([[30, 54]]);
    // Just the island's two ends: none in the dishwasher's slot.
    expect(shape.faces.filter((f) => f.kind === 'end')).toHaveLength(2);
    expect(shape.backLf).toBe(7);
    // Without it, the two cabinets are two islands, each with its own back and ends.
    const without = islandShape(run, SCALE, design());
    expect(without.body).toHaveLength(2);
    expect(without.faces.filter((f) => f.kind === 'end')).toHaveLength(4);
  });

  it('at the end of the island, its side is a finished end too', () => {
    const shape = islandShape([base('a', 0, 0)], SCALE, design({ posts: 'corners' }), { appliances: [dw(30)] });
    const right = shape.faces.find((f) => f.kind === 'end' && Math.abs(f.a.x - px(54)) < 0.01 && Math.abs(f.b.x - px(54)) < 0.01)!;
    expect(right.bare).toHaveLength(1);
    // A post at each of the four outside corners, the dishwasher's two among them.
    expect(shape.posts).toHaveLength(4);
    // No corner of the dishwasher takes a clip or a round.
    expect(islandCornerSpots([base('a', 0, 0)], SCALE, 0, { appliances: [dw(30)] }).every((s) => s.cabinet_id === 'a')).toBe(true);
  });

  it('a cabinet turned off it at an angle is filled at the joint like a cabinet, not panelled there', () => {
    // A B18 turned 45° toward the backs at the dishwasher's right end: the wedge opens at the fronts.
    const end: CabinetSketchCabinet = { ...base('e', 54, 0, -45, 18) };
    const shape = islandShape([base('a', 0, 0), end], SCALE, design(), { appliances: [dw(30)] });
    expect(shape.body).toHaveLength(1);
    // The wedge's outer side, from the dishwasher's front corner to the B18's, is a door-side filler: no panel on it.
    const p = pointOnCabinet({ x: px(30), y: 0, rotation: 0 }, px(24), px(24));
    const q = pointOnCabinet(end, 0, end.height);
    expect(shape.faces.some((f) => near(f.a, p) && near(f.b, q))).toBe(false);
    expect(shape.faces.some((f) => near(f.a, q) && near(f.b, p))).toBe(false);
    // Nor on its two halves, out to the point the two fronts meet, as the top's front does there.
    const mitre = { x: px(54 + 24 * Math.tan(Math.PI / 8)), y: px(24) };
    expect(shape.faces.some((f) => near(f.a, mitre) || near(f.b, mitre))).toBe(false);
    expect(shape.body[0].some((v) => near(v, mitre))).toBe(true);
    // The back runs straight from the B30 across the dishwasher to the hinge, then turns along the B18's back.
    const backs = shape.faces.filter((f) => f.kind === 'back');
    expect(backs.map((f) => Math.round(f.lengthIn))).toEqual(expect.arrayContaining([54, 18]));
  });

  it('a cabinet turned the other way leaves the wedge at the backs, and the back turns where the top does', () => {
    // A B18 turned 45° toward the fronts at the dishwasher's right end, the two front corners meeting at (54", 24").
    const r = Math.PI / 4;
    const end: CabinetSketchCabinet = { ...base('e', 0, 0, 45, 18), x: px(54 + 24 * Math.sin(r)), y: px(24 - 24 * Math.cos(r)) };
    const shape = islandShape([base('a', 0, 0), end], SCALE, design(), { appliances: [dw(30)] });
    expect(shape.body).toHaveLength(1);
    // The dishwasher's back and the B18's, carried on past their ends, meet 24" x tan 22.5° past the dishwasher.
    const mitre = { x: px(54 + 24 * Math.tan(Math.PI / 8)), y: 0 };
    expect(shape.body[0].some((v) => near(v, mitre))).toBe(true);
    // The finished back: along the B30 and the dishwasher to that point, then along the B18 to its far corner.
    const backs = shape.faces.filter((f) => f.kind === 'back');
    expect(backs.some((f) => near(f.b, mitre) || near(f.a, mitre))).toBe(true);
    const longest = Math.max(...backs.map((f) => f.lengthIn));
    expect(longest).toBeCloseTo(54 + 24 * Math.tan(Math.PI / 8), 1);
    const total = backs.reduce((sum, f) => sum + f.lengthIn, 0);
    expect(total).toBeCloseTo(54 + 2 * 24 * Math.tan(Math.PI / 8) + 18, 1);
  });
});

describe('posts placed by hand', () => {
  // The row's back is y = 0 (doors toward y = 24"), its ends x = 0 and x = 90".
  const atCorners = islandShape(row, SCALE, design({ posts: 'corners' }));
  const sameSpots = (a: { center: { x: number; y: number } }[], b: { center: { x: number; y: number } }[]) =>
    a.length === b.length && a.every((p, i) => near(p.center, b[i].center));

  it("'Placed on the Sketch' starts at the corners until a post is placed; none placed is none", () => {
    expect(sameSpots(islandShape(row, SCALE, design({ posts: 'custom' })).posts, atCorners.posts)).toBe(true);
    expect(islandShape(row, SCALE, design({ posts: 'custom', placed: [] })).posts).toHaveLength(0);
  });

  it('each post saves where it stands, and stands there again', () => {
    const marks = atCorners.posts.map((p) => p.mark!);
    expect(marks.every(Boolean)).toBe(true);
    expect(sameSpots(islandShape(row, SCALE, design({ posts: 'custom', placed: marks })).posts, atCorners.posts)).toBe(true);
  });

  it('a dragged post stops at the whole inch along a side, or at a panel break or a corner near it', () => {
    const along = atCorners.postAt({ x: px(40.4), y: px(-1) })!;
    expect(near(along.at, { x: px(40), y: 0 })).toBe(true);
    // It stands out from the back 1.25", like a corner post: its middle 0.5" in.
    expect(along.center.y).toBeCloseTo(px(0.5));
    expect(near(atCorners.postAt({ x: px(32), y: px(-3) })!.at, { x: px(30), y: 0 })).toBe(true);
    const corner = atCorners.postAt({ x: px(88), y: px(-2) })!;
    expect(near(corner.at, { x: px(90), y: 0 })).toBe(true);
    expect(atCorners.posts.some((p) => near(p.center, corner.center))).toBe(true);
    expect(near(atCorners.postAt({ x: px(95), y: px(12.2) })!.at, { x: px(90), y: px(12) })).toBe(true);
  });

  it('a post placed by hand moves with the island', () => {
    const marks = [atCorners.postAt({ x: px(40), y: px(-1) })!.mark!];
    const moved = row.map((c) => ({ ...c, x: c.x + px(10), y: c.y + px(5) }));
    const shape = islandShape(moved, SCALE, design({ posts: 'custom', placed: marks }));
    expect(shape.posts).toHaveLength(1);
    expect(near(shape.posts[0].at, { x: px(50), y: px(5) })).toBe(true);
  });

  it('keeps a turned cabinet’s posts in its own frame', () => {
    const turned = [base('t', 100, 100, 90)];
    const shape = islandShape(turned, SCALE, design({ posts: 'corners' }));
    const marks = shape.posts.map((p) => p.mark!);
    expect(marks.some((m) => m.cabinet_id === 't' && m.x_in === 0 && m.y_in === 0)).toBe(true);
    expect(sameSpots(islandShape(turned, SCALE, design({ posts: 'custom', placed: marks })).posts, shape.posts)).toBe(true);
  });

  it('a post is gone once its side no longer shows, or its cabinet is deleted', () => {
    const marks = [atCorners.postAt({ x: px(91), y: px(12) })!.mark!];
    expect(islandShape(row, SCALE, design({ posts: 'custom', placed: marks })).posts).toHaveLength(1);
    const longer = [...row, base('d', 90, 0)];
    expect(islandShape(longer, SCALE, design({ posts: 'custom', placed: marks })).posts).toHaveLength(0);
    expect(islandShape(row.slice(0, 2), SCALE, design({ posts: 'custom', placed: marks })).posts).toHaveLength(0);
  });

  it('offers a post at each outside corner and panel break that has none', () => {
    expect(islandShape(row, SCALE, design({ posts: 'none' })).postSpots).toHaveLength(6);
    expect(atCorners.postSpots).toHaveLength(2);
    expect(islandShape(row, SCALE, design({ posts: 'corners_between' })).postSpots).toHaveLength(0);
  });

  it('a post on the back of a dishwasher in the island is saved against the dishwasher', () => {
    const dishwasher: CabinetSketchAppliance = { id: 'dw', type: 'dishwasher', x: px(30), y: 0, width: px(24), height: px(24), rotation: 0, host_id: null };
    const run = [base('a', 0, 0), base('b', 54, 0)];
    const context = { appliances: [dishwasher] };
    const post = islandShape(run, SCALE, design({ posts: 'corners' }), context).postAt({ x: px(42), y: px(-1) })!;
    expect(post.mark!.cabinet_id).toBe('dw');
    expect([post.mark!.x_in, post.mark!.y_in]).toEqual([12, 0]);
    const again = islandShape(run, SCALE, design({ posts: 'custom', placed: [post.mark!] }), context);
    expect(again.posts).toHaveLength(1);
    expect(near(again.posts[0].at, { x: px(42), y: 0 })).toBe(true);
  });
});
