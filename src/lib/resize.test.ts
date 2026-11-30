import { describe, expect, it } from 'vitest';
import { addMate, createAssembly, joinForMate, makeMate, mateAssemblyFor, solveMates } from './assembly';
import { buildCutList } from './cutlist';
import { facePointWorld } from './faces';
import { ORIENTATIONS, boardBox, newProject, type Board, type FaceRef, type Project, type Wall } from './model';
import { rotateSolid, solidCentre } from './pose';
import { qFromAxisAngle, type Vec3 } from './quat';
import { canPushFace, nearestStop, pushFace, pushStops } from './resize';
import { reducer, type AppState } from './store';

const close = (a: number[], b: number[], digits = 6) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));

const board = (id: string, pos: Vec3, o = ORIENTATIONS.flat, size = [609.6, 304.8, 19.05]): Board => ({
  id,
  name: id,
  material: '3/4" Plywood',
  length: size[0],
  width: size[1],
  thickness: size[2],
  position: pos,
  orientation: o,
});

const RIGHT_END: FaceRef = { axis: 0, side: 1 };
const LEFT_END: FaceRef = { axis: 0, side: 0 };

describe('pushFace', () => {
  it('pulls the right end out; the left end stays put', () => {
    const b = board('top', [100, 500, 0]);
    const g = pushFace(b, RIGHT_END, 200);
    expect(g.length).toBeCloseTo(809.6);
    expect(g.width).toBe(b.width);
    expect(g.position).toEqual([100, 500, 0]);
  });

  it('pulls the left end out; the right end stays put', () => {
    const b = board('top', [100, 500, 0]);
    const g = pushFace(b, LEFT_END, 200);
    expect(g.length).toBeCloseTo(809.6);
    expect(boardBox(g).max[0]).toBeCloseTo(boardBox(b).max[0]);
    expect(g.position[0]).toBeCloseTo(-100);
  });

  it('pushes a face in to make the part smaller, never thinner than 1 mm', () => {
    const b = board('top', [0, 0, 0]);
    expect(pushFace(b, { axis: 1, side: 1 }, -100).width).toBeCloseTo(204.8);
    expect(pushFace(b, { axis: 2, side: 1 }, -500).thickness).toBe(1);
  });

  it('keeps the far face put on a turned part', () => {
    const b = rotateSolid(board('top', [0, 0, 0]), qFromAxisAngle([0, 1, 0], 30), solidCentre(board('top', [0, 0, 0])));
    const anchor = facePointWorld(b, LEFT_END, 10, 5);
    const g = pushFace(b, RIGHT_END, 150);
    close(facePointWorld(g, LEFT_END, 10, 5), anchor, 3);
    expect(g.rotation).toEqual(b.rotation);
    // The pulled end moved 150 mm along the part.
    const before = facePointWorld(b, RIGHT_END, 0, 0);
    const after = facePointWorld(g, RIGHT_END, 0, 0);
    expect(Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2])).toBeCloseTo(150, 3);
  });

  it('keeps holes and sketches in the same place on the wood', () => {
    const b: Board = {
      ...board('top', [0, 0, 0]),
      sketches: [{ id: 's', name: 'Sketch 1', face: { axis: 2, side: 1 }, shape: { kind: 'circle', u: 100, v: 50, d: 10 } }],
      cuts: [{ id: 'c', sketchId: 's', face: { axis: 2, side: 1 }, shape: { kind: 'circle', u: 100, v: 50, d: 10 }, depth: null }],
    };
    const hole = (x: Board) => facePointWorld(x, { axis: 2, side: 1 }, (x.cuts![0].shape as { u: number }).u, 50);
    const left = pushFace(b, LEFT_END, 80);
    close(hole(left), hole(b));
    expect(left.sketches![0].shape).toEqual(left.cuts![0].shape);
    // Pulling the right end leaves them alone.
    expect(pushFace(b, RIGHT_END, 80).cuts![0].shape).toEqual(b.cuts![0].shape);
  });

  it('only lets a shaped part get thicker or thinner', () => {
    const b: Board = { ...board('arch', [0, 0, 0]), profile: { axis: 2, points: [{ u: 0, v: 0 }, { u: 600, v: 0 }, { u: 300, v: 300 }] } };
    expect(canPushFace(b, RIGHT_END)).toBe(false);
    expect(pushFace(b, RIGHT_END, 50)).toBe(b);
    expect(pushFace(b, { axis: 2, side: 1 }, 5).thickness).toBeCloseTo(24.05);
  });

  it('a pushed extruded part no longer rebuilds from its sketch', () => {
    const b: Board = { ...board('p', [0, 0, 0]), source: { boardId: 'x', face: RIGHT_END, shape: { kind: 'rect', u: 0, v: 0, w: 1, h: 1 }, distance: 10, group: 'g', index: 0 } };
    expect(pushFace(b, RIGHT_END, 10).source).toBeUndefined();
  });

  it('the cut list shows the new size', () => {
    const p: Project = { ...newProject(), boards: [pushFace(board('top', [0, 0, 0]), RIGHT_END, 25.4 * 11.25)] };
    expect(buildCutList(p)[0].length).toBeCloseTo(25.4 * 35.25);
  });
});

describe('pushStops', () => {
  // A vanity top lying on two side panels, short of the right-hand one.
  const left = board('left', [0, 0, 0], ORIENTATIONS.side, [762, 508, 19.05]);
  const right = board('right', [900, 0, 0], ORIENTATIONS.side, [762, 508, 19.05]);
  const top = board('top', [0, 762, 0], ORIENTATIONS.flat, [609.6, 508, 19.05]);

  it('stops at the near and far faces of the part in the way', () => {
    const stops = pushStops(top, RIGHT_END, [left, right]);
    const r = stops.filter((s) => s.id === 'right').map((s) => s.amount);
    expect(r).toEqual([900 - 609.6, 919.05 - 609.6].map((v) => expect.closeTo(v, 4)));
  });

  it('lines up with a part off to one side, and prefers a part right in front', () => {
    // The top sits on the panels, so the right panel is below its end, not in front of it.
    expect(pushStops(top, RIGHT_END, [left, right]).find((s) => s.id === 'right')?.inLine).toBe(false);
    const block = board('block', [900, 770, 0], ORIENTATIONS.side, [100, 508, 19.05]);
    const stops = pushStops(top, RIGHT_END, [right, block]);
    expect(nearestStop(stops, 291, 5)?.id).toBe('block');
  });

  it('stops at walls and the floor', () => {
    const wall: Wall = { ...board('wall', [-500, 0, -100], ORIENTATIONS.back, [3000, 2400, 100]), kind: 'wall' };
    // The top's back edge already touches the wall; the next stop is the wall's far side.
    const back = pushStops(top, { axis: 1, side: 0 }, [wall]);
    expect(back).toEqual([{ id: 'wall', name: 'wall', amount: 100, inLine: true }]);
    const down = pushStops(left, { axis: 0, side: 0 }, []);
    expect(down).toEqual([]);
    const raised = board('shelf', [0, 300, 0]);
    expect(pushStops(raised, { axis: 2, side: 0 }, []).find((s) => s.id === 'floor')?.amount).toBeCloseTo(300);
  });

  it('snaps to the nearest stop within reach', () => {
    const stops = pushStops(top, RIGHT_END, [left, right]);
    expect(nearestStop(stops, 285, 10)?.amount).toBeCloseTo(290.4);
    expect(nearestStop(stops, 250, 10)).toBeNull();
  });
});

describe('push/pull in the app', () => {
  const state = (project: Project): AppState => ({ project, past: [], future: [], selectedId: null, unit: 'in' });

  it('is one undo step, and a part mated to the pulled part follows it', () => {
    const left = board('left', [0, 0, 0], ORIENTATIONS.side, [762, 508, 19.05]);
    const top = board('top', [19.05, 762, 0], ORIENTATIONS.flat, [609.6, 508, 19.05]);
    const right = board('right', [700, 0, 0], ORIENTATIONS.side, [762, 508, 19.05]);
    let p: Project = { ...newProject(), boards: [left, top, right] };
    const r = createAssembly(p, ['left', 'top', 'right']);
    p = r.project;
    // The right side is held against the right end of the top.
    const m = makeMate(p.boards[2], { axis: 2, side: 0 }, p.boards[1], RIGHT_END);
    if ('error' in m) throw new Error(m.error);
    p = solveMates(addMate(p, r.assembly.id, m.mate));
    const s1 = reducer(state(p), { type: 'pushFace', id: 'top', face: RIGHT_END, amount: 100 });
    const t = s1.project.boards.find((b) => b.id === 'top')!;
    expect(t.length).toBeCloseTo(709.6);
    expect(t.position[0]).toBeCloseTo(19.05);
    expect(s1.project.boards.find((b) => b.id === 'right')!.position[0]).toBeCloseTo(19.05 + 709.6);
    const s2 = reducer(s1, { type: 'undo' });
    expect(s2.project.boards.find((b) => b.id === 'top')!.length).toBeCloseTo(609.6);
  });
});

describe('Mate button', () => {
  it('mates in the selected assembly, the selected part’s assembly, or the only one', () => {
    let p: Project = { ...newProject(), boards: [board('a', [0, 0, 0]), board('b', [700, 0, 0]), board('c', [1400, 0, 0])] };
    expect(mateAssemblyFor(p, 'a')).toBeNull();
    const r = createAssembly(p, ['a'], 'Vanity');
    p = r.project;
    expect(mateAssemblyFor(p, r.assembly.id)).toBe(r.assembly.id);
    expect(mateAssemblyFor(p, 'a')).toBe(r.assembly.id);
    expect(mateAssemblyFor(p, 'b')).toBe(r.assembly.id);
    expect(mateAssemblyFor(p, null)).toBe(r.assembly.id);
  });

  it('puts a loose part in the assembly when it is mated', () => {
    let p: Project = { ...newProject(), boards: [board('a', [0, 0, 0]), board('b', [700, 0, 0])] };
    const r = createAssembly(p, ['a'], 'Vanity');
    p = r.project;
    const m = makeMate(p.boards[1], LEFT_END, p.boards[0], RIGHT_END);
    if ('error' in m) throw new Error(m.error);
    const s = reducer({ project: p, past: [], future: [], selectedId: r.assembly.id, unit: 'in' }, { type: 'addMate', assemblyId: r.assembly.id, mate: m.mate, join: ['b'] });
    const b = s.project.boards.find((x) => x.id === 'b')!;
    expect(b.assemblyId).toBe(r.assembly.id);
    expect(b.fixed).toBeFalsy();
    expect(b.position[0]).toBeCloseTo(609.6);
    // Joining does nothing to a part already in an assembly.
    expect(joinForMate(s.project, 'other', 'b')).toBe(s.project);
  });

  it('a new assembly can be given its id up front', () => {
    const p: Project = { ...newProject(), boards: [board('a', [0, 0, 0])] };
    expect(createAssembly(p, ['a'], undefined, [], 'asm-1').assembly.id).toBe('asm-1');
  });
});
