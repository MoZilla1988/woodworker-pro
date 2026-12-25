// Room mode: walls from a floor plan, openings, snapping furniture and clearances.
import { beforeAll, describe, expect, it } from 'vitest';
import { bomRows } from './bom';
import { buildPart } from './build';
import { newProject } from './doc';
import {
  baseboardQuads,
  boxCorners,
  clashes,
  clearances,
  doorSwing,
  dragSnap,
  edgeAt,
  floorOutlines,
  FLOOR_THICKNESS,
  gapToWall,
  movedBox,
  openingProblem,
  placeOpening,
  planBox,
  planLines,
  roomCentre,
  roomModel,
  roomWalls,
  snapToCorner,
  snapToWall,
  wallAt,
  wallInTheWay,
  type Opening,
  type PlanBox,
  type PlanLine,
  type RoomWallsFeature,
} from './room';
import { makeRoom } from './roomdoc';
import { loadTestKernel } from './testKernel';

const line = (id: string, a: [number, number], b: [number, number], pa: string, pb: string): PlanLine => ({ id, a, b, pa, pb });
/** A 4000 x 3000 room, corner at the origin, drawn counter-clockwise. */
const RECT: PlanLine[] = [line('s', [0, 0], [4000, 0], 'p0', 'p1'), line('e', [4000, 0], [4000, 3000], 'p1', 'p2'), line('n', [4000, 3000], [0, 3000], 'p2', 'p3'), line('w', [0, 3000], [0, 0], 'p3', 'p0')];
const near = (a: number[], b: number[], tol = 1e-6) => a.every((v, i) => Math.abs(v - b[i]) < tol);
const box = (id: string, c: [number, number], w: number, d: number, h = 800, y0 = 0, turn = 0): PlanBox => ({ id, name: id, c, e1: [Math.cos(turn), Math.sin(turn)], e2: [-Math.sin(turn), Math.cos(turn)], h1: w / 2, h2: d / 2, y0, y1: y0 + h });

describe('walls from a floor plan', () => {
  const walls = roomWalls(RECT, 100);
  it('grows every wall away from the room, so the plan is the clear size', () => {
    const byId = Object.fromEntries(walls.map((w) => [w.id, w]));
    expect(near(byId.s.n, [0, 1])).toBe(true);
    expect(near(byId.e.n, [-1, 0])).toBe(true);
    expect(near(byId.n.n, [0, -1])).toBe(true);
    expect(near(byId.w.n, [1, 0])).toBe(true);
    for (const w of walls) expect([w.lo, w.hi, w.outside]).toEqual([-100, 0, true]);
  });
  it('gives the same walls whichever way the lines were drawn', () => {
    const flipped = RECT.map((l) => line(l.id, l.b, l.a, l.pb, l.pa));
    const w2 = roomWalls(flipped, 100);
    walls.forEach((w, i) => {
      expect(near(w.n, w2[i].n)).toBe(true);
      expect(near(w.s, w2[i].s)).toBe(true);
    });
  });
  it('mitres the outside corners', () => {
    const s = walls.find((w) => w.id === 's')!;
    const xs = s.quad.map((p) => p[0]).sort((a, b) => a - b);
    expect(near(xs, [-100, 0, 4000, 4100])).toBe(true);
    // Mitred walls add up to the ring around the room.
    const area = (q: number[][]) => Math.abs(q.reduce((sum, p, i) => sum + p[0] * q[(i + 1) % q.length][1] - p[1] * q[(i + 1) % q.length][0], 0)) / 2;
    expect(walls.reduce((sum, w) => sum + area(w.quad), 0)).toBeCloseTo(4200 * 3200 - 4000 * 3000, 3);
  });
  it('starts each wall at its left corner seen from inside the room', () => {
    const s = walls.find((w) => w.id === 's')!;
    // Standing in the room looking at the south wall, east is on the left.
    expect(near(s.s, [4000, 0])).toBe(true);
    expect(near(s.u, [-1, 0])).toBe(true);
    expect(s.length).toBeCloseTo(4000);
  });
  it('centres a partition that has room on both sides', () => {
    const lines = [...RECT, line('m', [2000, 500], [2000, 2500], 'q0', 'q1')];
    const m = roomWalls(lines, 100).find((w) => w.id === 'm')!;
    expect([m.lo, m.hi, m.outside]).toEqual([-50, 50, false]);
  });
  it('puts the walls of an alcove on the outside of the bend', () => {
    // Three walls, open to the south.
    const alcove = [line('l', [0, 0], [0, 1000], 'a', 'b'), line('t', [0, 1000], [1500, 1000], 'b', 'c'), line('r', [1500, 1000], [1500, 0], 'c', 'd')];
    const w = Object.fromEntries(roomWalls(alcove, 100).map((x) => [x.id, x]));
    expect(near(w.l.n, [1, 0])).toBe(true);
    expect(near(w.t.n, [0, -1])).toBe(true);
    expect(near(w.r.n, [-1, 0])).toBe(true);
    const f = Object.fromEntries(roomWalls(alcove, 100, true).map((x) => [x.id, x]));
    expect(near(f.t.n, [0, 1])).toBe(true);
    expect(near(f.l.n, [-1, 0])).toBe(true);
  });
  it('finds the wall under a spot, and the floor each closed outline covers', () => {
    expect(wallAt(walls, [2000, -50])?.id).toBe('s');
    expect(wallAt(walls, [2000, 50])).toBeNull();
    expect(wallAt(walls, [2000, 10], 12)?.id).toBe('s');
    const floors = floorOutlines([...RECT, line('stub', [4000, 0], [4500, -500], 'p1', 'x')]);
    expect(floors).toHaveLength(1);
    expect(floors[0]).toHaveLength(4);
    // A wall across the middle makes two rooms.
    const split = [line('s1', [0, 0], [2000, 0], 'p0', 'm0'), line('s2', [2000, 0], [4000, 0], 'm0', 'p1'), RECT[1], line('n1', [4000, 3000], [2000, 3000], 'p2', 'm1'), line('n2', [2000, 3000], [0, 3000], 'm1', 'p3'), RECT[3], line('mid', [2000, 0], [2000, 3000], 'm0', 'm1')];
    expect(floorOutlines(split)).toHaveLength(2);
    expect(roomWalls(split, 100).find((w) => w.id === 'mid')!.outside).toBe(false);
  });
  it('hides only the walls between the camera and the room', () => {
    // Looking north-east: the south and west walls are in the way.
    const hidden = walls.filter((w) => wallInTheWay(w, [0.6, 0.6])).map((w) => w.id).sort();
    expect(hidden).toEqual(['s', 'w']);
    expect(walls.filter((w) => wallInTheWay(w, [0, 0]))).toHaveLength(0);
  });
  it('runs trim along the room side, mitred into the corners', () => {
    const s = walls.find((w) => w.id === 's')!;
    const [a, b] = edgeAt(s, 12);
    expect(near(a, [3988, 12])).toBe(true);
    expect(near(b, [12, 12])).toBe(true);
    expect(baseboardQuads(walls, 12)).toHaveLength(4);
  });
});

describe('openings', () => {
  const walls = roomWalls(RECT, 100);
  const door: Opening = { id: 'd', kind: 'door', name: 'Door1', wall: 's', at: 500, width: 800, height: 2000, sill: 0, hinge: 'left', swing: 'in' };
  it('checks that an opening fits its wall', () => {
    expect(openingProblem(door, walls, 2400)).toBeNull();
    expect(openingProblem({ ...door, at: 3500 }, walls, 2400)).toMatch(/does not fit/);
    expect(openingProblem({ ...door, wall: 'gone' }, walls, 2400)).toMatch(/gone/);
    expect(placeOpening(walls[0], 100, 800)).toBe(0);
    expect(placeOpening(walls[0], 2000, 800)).toBe(1600);
    expect(placeOpening(walls[0], 3900, 800)).toBe(3200);
  });
  it('sweeps a door into the room from its hinge', () => {
    const sw = doorSwing(walls[0], door)!;
    // South wall starts at the east corner: 500 along is x = 3500.
    expect(near(sw.hinge, [3500, 0])).toBe(true);
    expect(near(sw.closed, [2700, 0])).toBe(true);
    expect(near(sw.open, [3500, 800])).toBe(true);
    expect(doorSwing(walls[0], { ...door, swing: 'none' })).toBeNull();
    const out = doorSwing(walls[0], { ...door, swing: 'out', hinge: 'right' })!;
    expect(near(out.open, [2700, -900])).toBe(true);
  });
});

describe('placing furniture', () => {
  const walls = roomWalls(RECT, 100);
  it('squares a piece up and pushes it back to the nearest wall', () => {
    const b = box('cab', [1000, 600], 900, 500, 800, 30, 0.2);
    const p = snapToWall(b, walls, { floor: true })!;
    const at = movedBox(b, p);
    expect(p.against).toEqual(['Wall 1']);
    expect(Math.abs(at.e1[1])).toBeLessThan(1e-9);
    expect(gapToWall(at, walls[0])).toBeCloseTo(0);
    expect(at.c[1]).toBeCloseTo(250);
    expect(at.y0).toBeCloseTo(0);
    // The turn is the small one: 0.2 rad back, not most of a quarter turn.
    expect(p.turn).toBeCloseTo(-0.2);
  });
  it('turns a piece with a known back so its back is to the wall', () => {
    const walls = roomWalls(RECT, 100);
    // Near the south wall (y = 0), with its back facing north, into the room: it has to turn half way round.
    const b: PlanBox = { ...box('v', [2000, 400], 900, 500), back: [0, 1] };
    const p = snapToWall(b, walls)!;
    const at = movedBox(b, p);
    expect(near(at.back!, [0, -1])).toBe(true);
    expect(at.c[1]).toBeCloseTo(250);
    // Beside the west wall the same piece makes a quarter turn.
    const w = movedBox(b, snapToWall({ ...b, c: [300, 1500] }, walls)!);
    expect(near(w.back!, [-1, 0])).toBe(true);
  });

  it('leaves a gap, and stops at the baseboard when the piece reaches down to it', () => {
    const b = box('cab', [1000, 600], 900, 500);
    expect(movedBox(b, snapToWall(b, walls, { gap: 20 })!).c[1]).toBeCloseTo(270);
    expect(movedBox(b, snapToWall(b, walls, { baseboard: { height: 90, thickness: 12 } })!).c[1]).toBeCloseTo(262);
    const up = box('wallcab', [1000, 600], 900, 300, 700, 1400);
    expect(movedBox(up, snapToWall(up, walls, { baseboard: { height: 90, thickness: 12 } })!).c[1]).toBeCloseTo(150);
  });
  it('pushes a piece into the nearest corner', () => {
    const b = box('cab', [800, 700], 900, 500);
    const p = snapToCorner(b, walls)!;
    const at = movedBox(b, p);
    expect(p.against.sort()).toEqual(['Wall 1', 'Wall 4']);
    expect(near(at.c, [450, 250])).toBe(true);
  });
  it('snaps a dragged piece to a wall, into a corner and against its neighbour', () => {
    const b = box('cab', [1000, 262], 900, 500);
    const one = dragSnap(b, walls, [], 20);
    expect(near(one.move, [0, -12])).toBe(true);
    const corner = dragSnap(box('cab', [460, 255], 900, 500), walls, [], 20);
    expect(near(corner.move, [-10, -5])).toBe(true);
    expect(corner.against).toHaveLength(2);
    const other = box('other', [2000, 250], 900, 500);
    const beside = dragSnap(box('cab', [1085, 300], 900, 500), walls, [other], 20);
    // 15 mm short of the neighbour: slide right to touch it. The wall is 50 away, too far to snap.
    expect(near(beside.move, [15, 0])).toBe(true);
    expect(beside.against).toEqual(['other']);
    expect(dragSnap(box('cab', [2000, 1500], 900, 500), walls, [], 20).against).toHaveLength(0);
  });
});

describe('clearance checks', () => {
  const walls = roomWalls(RECT, 100);
  const door: Opening = { id: 'd', kind: 'door', name: 'Door1', wall: 's', at: 500, width: 800, height: 2000, sill: 0, hinge: 'left', swing: 'in' };
  const window: Opening = { id: 'w', kind: 'window', name: 'Window1', wall: 'n', at: 1000, width: 1000, height: 1000, sill: 900 };
  const room = { walls, height: 2400, baseboard: null, openings: [door, window] };
  it('measures from each side of a piece to what is in front of it', () => {
    const b = box('cab', [1000, 250], 900, 500);
    const other = box('other', [2000, 250], 600, 500);
    const gaps = clearances(b, room, [b, other]);
    const to = (name: string) => gaps.find((g) => g.to.name === name)?.gap;
    expect(to('Wall 1')).toBeCloseTo(0);
    expect(to('Wall 4')).toBeCloseTo(550);
    expect(to('other')).toBeCloseTo(250);
    expect(to('Wall 3')).toBeCloseTo(2500);
    expect(to('ceiling height')).toBeCloseTo(1600);
  });
  it('measures to the baseboard when the piece reaches down to it', () => {
    const b = box('cab', [1000, 300], 900, 500);
    const gaps = clearances(b, { ...room, baseboard: { height: 90, thickness: 12 } }, [b]);
    expect(gaps.find((g) => g.to.name === 'baseboard on Wall 1')?.gap).toBeCloseTo(38);
  });
  it('looks through a doorway', () => {
    // In front of the door (x 2700..3500 on the south wall), low enough to pass through it.
    const b = box('stool', [3100, 600], 400, 400, 450);
    expect(clearances(b, room, [b]).some((g) => g.to.name === 'Wall 1')).toBe(false);
  });
  it('spots collisions and things in the way', () => {
    const inWall = box('cab', [1000, 200], 900, 500);
    expect(clashes(inWall, room, [inWall]).map((c) => c.kind)).toEqual(['wall']);
    const two = box('b', [1500, 1500], 900, 500);
    const hits = clashes(box('a', [1200, 1500], 900, 500), room, [two]);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: 'piece', other: 'b', hard: true });
    // Touching is not a collision.
    expect(clashes(box('a', [600, 1500], 900, 500), room, [two])).toHaveLength(0);
    const atDoor = box('cab', [3100, 300], 600, 500);
    expect(clashes(atDoor, room, [atDoor]).map((c) => [c.kind, c.hard])).toEqual([['door', false]]);
    const underWindow = box('cab', [1500, 2750], 900, 500, 800);
    expect(clashes(underWindow, room, [underWindow])).toHaveLength(0);
    const tall = box('tall', [1500, 2750], 900, 500, 2000);
    expect(clashes(tall, room, [tall]).map((c) => c.kind)).toEqual(['window']);
    const tooTall = box('wardrobe', [2000, 1500], 900, 500, 2500);
    expect(clashes(tooTall, room, [tooTall])[0]).toMatchObject({ kind: 'ceiling', amount: 100 });
  });
  it('boxes a turned piece by its own sides', () => {
    const s = Math.SQRT1_2;
    const pts: [number, number, number][] = [];
    for (const [a, b] of [[-450, -250], [450, -250], [450, 250], [-450, 250]]) for (const y of [0, 800]) pts.push([1000 + a * s - b * s, 1000 + a * s + b * s, y]);
    const b = planBox('cab', 'cab', pts, [s, s]);
    expect([b.h1, b.h2, b.y1]).toEqual([expect.closeTo(450), expect.closeTo(250), 800]);
    expect(near(b.c, [1000, 1000])).toBe(true);
    expect(boxCorners(b)).toHaveLength(4);
  });
});

describe('the room as solids', () => {
  beforeAll(loadTestKernel, 60_000);
  it('builds a floor and four walls, with a door and a window cut out', () => {
    const made = makeRoom(newProject(), { width: 4000, depth: 3000, height: 2400, thickness: 100, eye: 1600 });
    expect(made.asm.room?.walls).toBe(made.asm.components[0].id);
    expect(made.asm.components[0].fixed).toBe(true);
    expect(made.part.room).toBe(true);
    const model = roomModel(made.part)!;
    expect(model.walls).toHaveLength(4);
    expect(planLines(model.sketch)).toHaveLength(4);
    expect(near(roomCentre(model.walls), [2000, 1500])).toBe(true);
    const built = buildPart(made.part);
    expect(built.errors).toEqual({});
    expect(built.bodies).toHaveLength(5);
    const ring = (4200 * 3200 - 4000 * 3000) * 2400;
    const floor = 4000 * 3000 * FLOOR_THICKNESS;
    expect(built.volume).toBeCloseTo(ring + floor, -2);
    // The floor plan is on the Top plane: the room stands on y = 0 and reaches up to the wall height.
    expect(built.bbox!.min[1]).toBeCloseTo(-FLOOR_THICKNESS);
    expect(built.bbox!.max[1]).toBeCloseTo(2400);

    const f = made.part.features[1] as RoomWallsFeature;
    const w = model.walls[0];
    const openings: Opening[] = [
      { id: 'd', kind: 'door', name: 'Door1', wall: w.id, at: 500, width: 800, height: 2000, sill: 0, hinge: 'left', swing: 'in' },
      { id: 'w', kind: 'window', name: 'Window1', wall: model.walls[2].id, at: 1000, width: 1000, height: 1000, sill: 900 },
      { id: 'x', kind: 'window', name: 'Window2', wall: w.id, at: 3800, width: 1000, height: 1000, sill: 900 },
    ];
    const withHoles = buildPart({ ...made.part, features: [made.part.features[0], { ...f, openings, baseboard: { height: 100, thickness: 10 } }] });
    const cut = 800 * 2000 * 100 + 1000 * 1000 * 100;
    const trim = ((4000 * 3000 - 3980 * 2980) - 800 * 10) * 100;
    expect(withHoles.volume).toBeCloseTo(ring + floor - cut + trim, -2);
    // One floor, four walls and four baseboards, one of them cut in two by the door.
    expect(withHoles.bodies).toHaveLength(10);
    // The window that runs past the corner is left out, with a note on the feature.
    expect(withHoles.errors[f.id]).toMatch(/Window2 does not fit/);
    // Walls are not something to cut: the room adds nothing to the cut list.
    expect(bomRows(made.project, made.asm, (p) => buildPart(p))).toEqual([]);
  });
});
