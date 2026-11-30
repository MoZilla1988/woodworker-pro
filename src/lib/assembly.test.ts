import { describe, expect, it } from 'vitest';
import {
  addMate,
  addWall,
  assemblyBox,
  attachToWall,
  checkMate,
  createAssembly,
  deleteAssembly,
  deleteWall,
  makeMate,
  mateLabel,
  moveAssembly,
  newWall,
  setPartAssembly,
  solveMates,
  wallFaceLabel,
} from './assembly';
import { ORIENTATIONS, newProject, type Board, type Project } from './model';

const board = (id: string, pos: [number, number, number], o = ORIENTATIONS.flat, size = [600, 400, 19]): Board => ({
  id,
  name: id,
  material: 'Pine',
  length: size[0],
  width: size[1],
  thickness: size[2],
  position: pos,
  orientation: o,
});

function vanity(): Project {
  const p = newProject();
  // A back panel standing up (back orientation: length x, width y, thickness z)
  // and a top lying flat on it.
  p.boards = [board('back', [0, 0, 0], ORIENTATIONS.back, [900, 800, 19]), board('top', [0, 800, 0], ORIENTATIONS.flat, [900, 500, 19])];
  return p;
}

describe('assemblies', () => {
  it('groups parts and names assemblies in order', () => {
    const { project, assembly } = createAssembly(vanity(), ['back', 'top']);
    expect(assembly.name).toBe('Assembly 1');
    expect(project.boards.every((b) => b.assemblyId === assembly.id)).toBe(true);
    const second = createAssembly(project, [], 'Vanity');
    expect(second.assembly.name).toBe('Vanity');
    expect(createAssembly(second.project, []).assembly.name).toBe('Assembly 2');
  });

  it('measures the box around the parts and moves them together', () => {
    const { project, assembly } = createAssembly(vanity(), ['back', 'top']);
    expect(assemblyBox(project, assembly.id)).toEqual({ min: [0, 0, 0], max: [900, 819, 500] });
    const moved = moveAssembly(project, assembly.id, [100, 0, -50]);
    expect(moved.boards.map((b) => b.position)).toEqual([
      [100, 0, -50],
      [100, 800, -50],
    ]);
  });

  it('can ungroup or delete the parts', () => {
    const { project, assembly } = createAssembly(vanity(), ['back', 'top']);
    const kept = deleteAssembly(project, assembly.id, true);
    expect(kept.boards).toHaveLength(2);
    expect(kept.boards.some((b) => b.assemblyId)).toBe(false);
    expect(kept.assemblies).toBeUndefined();
    expect(deleteAssembly(project, assembly.id, false).boards).toHaveLength(0);
  });
});

describe('walls', () => {
  it('stands a default wall just behind the model', () => {
    const p = vanity();
    const w = newWall(p);
    expect(w.name).toBe('Back wall');
    expect(w.position).toEqual([0, 0, -w.thickness]);
    expect(wallFaceLabel(w, { axis: 2, side: 1 })).toBe('Front (room side)');
    expect(wallFaceLabel(w, { axis: 2, side: 0 })).toBe('Back');
    expect(wallFaceLabel(w, { axis: 1, side: 1 })).toBe('Top');
    expect(wallFaceLabel(w, { axis: 0, side: 0 })).toBe('Left side');
  });
});

describe('mates', () => {
  it('tells face-to-face from flush, and needs two of the same kind of thing', () => {
    const p = vanity();
    const [back, top] = p.boards;
    const f = (b: { id: string }, axis: 0 | 1 | 2, side: 0 | 1) => ({ id: b.id, face: { axis, side } });
    // The back panel's bottom (-y) against the top's top (+y): facing each other.
    expect(checkMate(back, f(back, 1, 0), top, f(top, 2, 1))).toMatchObject({ ok: true, kind: 'touch' });
    // Both left ends look along -x: flush.
    expect(checkMate(back, f(back, 0, 0), top, f(top, 0, 0))).toMatchObject({ ok: true, kind: 'flush' });
    // Faces at right angles can be mated now: the part turns to face the target.
    expect(checkMate(back, f(back, 2, 1), top, f(top, 0, 0))).toMatchObject({ ok: true, kind: 'touch' });
    expect(checkMate(back, f(back, 2, 1), back, f(back, 0, 0))).toMatchObject({ ok: false });
    // A face and an edge do not go together.
    expect(checkMate(back, f(back, 2, 1), top, { id: top.id, edge: { axis: 0, sides: [1, 1] } })).toMatchObject({ ok: false });
    expect(checkMate(back, { id: back.id, edge: { axis: 0, sides: [0, 0] } }, top, { id: top.id, edge: { axis: 0, sides: [1, 1] } })).toMatchObject({ ok: true, kind: 'edge' });
    expect(checkMate(back, { id: back.id, corner: [0, 0, 0] }, top, { id: top.id, corner: [1, 1, 1] })).toMatchObject({ ok: true, kind: 'corner' });
  });

  it('moves one part against another inside the assembly', () => {
    let { project, assembly } = createAssembly(vanity(), ['back', 'top']);
    // Put the top somewhere wrong, then mate its bottom face onto the back panel's top edge.
    project = { ...project, boards: project.boards.map((b) => (b.id === 'top' ? { ...b, position: [50, 1000, 30] as [number, number, number] } : b)) };
    const [back, top] = project.boards;
    const r = makeMate(top, { axis: 2, side: 0 }, back, { axis: 1, side: 1 });
    if ('error' in r) throw new Error(r.error);
    expect(r.mate.kind).toBe('touch');
    project = solveMates(addMate(project, assembly.id, r.mate));
    expect(project.boards[1].position).toEqual([50, 800, 30]);
    expect(project.boards[0].position).toEqual([0, 0, 0]); // the back panel did not move
  });

  it('carries the whole assembly to a wall, and follows the wall when it moves', () => {
    let { project, assembly } = createAssembly(vanity(), ['back', 'top']);
    const wall = newWall(project);
    project = addWall(project, wall);
    const back = project.boards[0];
    // The back panel's back face (-z) against the wall's room side (+z), with a 10 mm gap.
    const r = makeMate(back, { axis: 2, side: 0 }, wall, { axis: 2, side: 1 }, 10);
    if ('error' in r) throw new Error(r.error);
    project = solveMates(addMate(project, assembly.id, r.mate));
    expect(project.boards.map((b) => b.position[2])).toEqual([10, 10]);
    // Move the wall back 200 mm: the vanity follows.
    const moved = { ...project, walls: project.walls!.map((w) => ({ ...w, position: [w.position[0], 0, w.position[2] - 200] as [number, number, number] })) };
    expect(solveMates(moved).boards.map((b) => b.position[2])).toEqual([-190, -190]);
    expect(mateLabel(project, r.mate, (mm) => `${mm}mm`)).toBe('back bottom face 10mm from Back wall front (room side)');
  });

  it('attaches an assembly to a wall in one step, using the part nearest the wall', () => {
    let { project, assembly } = createAssembly(vanity(), ['back', 'top']);
    // The top overhangs the back panel toward the wall by 30 mm, so the top is the nearest part.
    project = { ...project, boards: project.boards.map((b) => (b.id === 'top' ? { ...b, position: [0, 800, -30] as [number, number, number] } : b)) };
    const wall = { ...newWall(project), position: [0, 0, -400] as [number, number, number] };
    project = addWall(project, wall);
    const mate = attachToWall(project, assembly.id, wall)!;
    expect(mate).toMatchObject({ kind: 'touch', part: { id: 'top', face: { axis: 1, side: 0 } }, target: { id: wall.id, face: { axis: 2, side: 1 } }, offset: 0 });
    const solved = solveMates(addMate(project, assembly.id, mate));
    // The wall's room side is at z = -400 + 101.6; the top's back edge lands there and the back panel keeps its 30 mm.
    expect(solved.boards.find((b) => b.id === 'top')!.position[2]).toBeCloseTo(-298.4);
    expect(solved.boards.find((b) => b.id === 'back')!.position[2]).toBeCloseTo(-268.4);
    expect(attachToWall(createAssembly(project, []).project, 'nope', wall)).toBeNull();
  });

  it('drops mates when their part leaves the assembly or the wall is deleted', () => {
    let { project, assembly } = createAssembly(vanity(), ['back', 'top']);
    const wall = newWall(project);
    project = addWall(project, wall);
    const r = makeMate(project.boards[0], { axis: 2, side: 0 }, wall, { axis: 2, side: 1 });
    if ('error' in r) throw new Error(r.error);
    project = addMate(project, assembly.id, r.mate);
    expect(deleteWall(project, wall.id).assemblies![0].mates).toHaveLength(0);
    expect(setPartAssembly(project, 'back', null).assemblies![0].mates).toHaveLength(0);
    expect(setPartAssembly(project, 'top', null).assemblies![0].mates).toHaveLength(1);
  });

  it('settles a chain: part to part, then part to wall', () => {
    let { project, assembly } = createAssembly(vanity(), ['back', 'top']);
    const wall = newWall(project);
    project = addWall(project, wall);
    const [back, top] = project.boards;
    const inner = makeMate(top, { axis: 1, side: 0 }, back, { axis: 2, side: 0 }); // top's back edge flush with back panel's back face
    const outer = makeMate(back, { axis: 2, side: 0 }, wall, { axis: 2, side: 1 });
    if ('error' in inner || 'error' in outer) throw new Error('bad mate');
    expect(inner.mate.kind).toBe('flush');
    project = solveMates(addMate(addMate(project, assembly.id, inner.mate), assembly.id, outer.mate));
    expect(project.boards.map((b) => b.position[2])).toEqual([0, 0]);
    // Shove the top forward; solving pulls it back.
    const shoved = { ...project, boards: project.boards.map((b) => (b.id === 'top' ? { ...b, position: [0, 800, 120] as [number, number, number] } : b)) };
    expect(solveMates(shoved).boards[1].position[2]).toBe(0);
  });
});
