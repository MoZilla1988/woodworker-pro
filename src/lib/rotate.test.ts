import { describe, expect, it } from 'vitest';
import { addMate, createAssembly, flipMate, mateOrder, setFixed, setPartAssembly, edgeLabel, cornerLabel, endGeometry, makeMate, pickMateEnd, solveMates } from './assembly';
import { buildCutList } from './cutlist';
import { extrudeToBoard, faceFromNormal, faceNormalWorld, facePointWorld, worldToFaceUV } from './faces';
import { ORIENTATIONS, boardBox, newProject, type Board, type Project } from './model';
import { rotateByAngle, rotateSolid, rotateTarget, solidCentre, straighten } from './pose';
import { IDENTITY, parseAngle, qAngle, qClean, qFromAxisAngle, qMul, qRotate, qToEuler, type Vec3 } from './quat';
import { boxPoints } from './measure';

const close = (a: number[], b: number[], digits = 6) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], digits));

const board = (id: string, pos: Vec3, o = ORIENTATIONS.flat, size = [600, 400, 19]): Board => ({
  id,
  name: id,
  material: 'Pine',
  length: size[0],
  width: size[1],
  thickness: size[2],
  position: pos,
  orientation: o,
});

describe('quaternions', () => {
  it('turns vectors the right-hand way', () => {
    // A quarter turn about Y takes +X to -Z.
    close(qRotate(qFromAxisAngle([0, 1, 0], 90), [1, 0, 0]), [0, 0, -1]);
    close(qRotate(qFromAxisAngle([1, 0, 0], 90), [0, 1, 0]), [0, 0, 1]);
  });

  it('lands exactly back after four quarter turns', () => {
    const q90 = qFromAxisAngle([0, 1, 0], 90);
    let q = IDENTITY;
    for (let i = 0; i < 4; i++) q = qClean(qMul(q90, q));
    expect(qAngle(q)).toBeCloseTo(0, 9);
  });

  it('shows angles as X, Y, Z degrees and reads typed angles', () => {
    expect(qToEuler(qFromAxisAngle([0, 0, 1], 30))).toEqual([0, 0, 30]);
    expect(qToEuler(qFromAxisAngle([1, 0, 0], -45))).toEqual([-45, 0, 0]);
    // A turn on the floor then a tilt reads back as those two numbers.
    expect(qToEuler(qMul(qFromAxisAngle([1, 0, 0], 30), qFromAxisAngle([0, 1, 0], 90)))).toEqual([30, 90, 0]);
    expect(parseAngle('22.5°')).toBe(22.5);
    expect(parseAngle(' -90 ')).toBe(-90);
    expect(parseAngle('abc')).toBeNull();
  });
});

describe('turning parts', () => {
  it('turns a part about its own centre and keeps its sizes for the cut list', () => {
    const b = board('a', [0, 0, 0]);
    const p: Project = { ...newProject(), boards: [b] };
    const turned = rotateByAngle(p, 'a', 1, 30);
    const t = turned.boards[0];
    expect(t.rotation).toBeDefined();
    close(solidCentre(t), solidCentre(b), 3);
    expect([t.length, t.width, t.thickness]).toEqual([600, 400, 19]);
    expect(buildCutList(turned)).toEqual(buildCutList(p));
  });

  it('turns a quarter turn about Y into a box that runs along Z', () => {
    const p: Project = { ...newProject(), boards: [board('a', [0, 0, 0])] };
    const t = rotateByAngle(p, 'a', 1, 90).boards[0];
    const box = boardBox(t);
    close(box.min, [100, 0, -100]);
    close(box.max, [500, 19, 500]);
    // The top face still looks up; the right end now looks toward -Z.
    close(faceNormalWorld(t, { axis: 2, side: 1 }), [0, 1, 0]);
    close(faceNormalWorld(t, { axis: 0, side: 1 }), [0, 0, -1]);
    expect(faceFromNormal(t, [0, 0, -1])).toEqual({ axis: 0, side: 1 });
    // Straighten undoes it.
    const back = straighten({ ...p, boards: [t] }, 'a').boards[0];
    expect(back.rotation).toBeUndefined();
    close(back.position, [0, 0, 0], 3);
  });

  it('maps sketch points on a turned face both ways', () => {
    const t = rotateSolid(board('a', [0, 0, 0]), qFromAxisAngle([1, 1, 0], 37), [10, 20, 30]);
    const face = { axis: 2 as const, side: 1 as const };
    const w = facePointWorld(t, face, 120, 80);
    close(worldToFaceUV(t, face, w), [120, 80]);
  });

  it('turns a whole assembly as one about its middle', () => {
    let p: Project = { ...newProject(), boards: [board('a', [0, 0, 0]), board('b', [0, 19, 0])] };
    p = createAssembly(p, ['a', 'b']).project;
    const asm = p.assemblies![0].id;
    const turned = rotateTarget(p, asm, qFromAxisAngle([0, 0, 1], 90));
    // The two boards were stacked in Y; after a quarter turn about Z they sit side by side in X.
    const [a, b] = turned.boards.map(solidCentre);
    expect(Math.abs(a[0] - b[0])).toBeCloseTo(19, 3);
    expect(a[1]).toBeCloseTo(b[1], 3);
    expect(turned.boards.every((x) => x.rotation)).toBe(true);
  });

  it('carries the turn over to a part extruded from a turned face', () => {
    const t = rotateSolid(board('a', [0, 0, 0]), qFromAxisAngle([0, 1, 0], 45), [300, 9.5, 200]);
    const nb = extrudeToBoard(t, { axis: 2, side: 1 }, { kind: 'rect', u: 0, v: 0, w: 100, h: 50 }, 30, 'New');
    expect(nb.rotation).toEqual(t.rotation);
    // Its bottom face sits on the parent's top face.
    const parentTop = facePointWorld(t, { axis: 2, side: 1 }, 0, 0);
    const corners = boxPoints(nb).map((x) => x.p);
    expect(corners.some((c) => Math.hypot(c[0] - parentTop[0], c[1] - parentTop[1], c[2] - parentTop[2]) < 1e-3)).toBe(true);
  });
});

describe('mates with turned parts', () => {
  function pair(): { project: Project; asm: string } {
    let p: Project = { ...newProject(), boards: [board('base', [0, 0, 0]), board('top', [50, 200, 70])] };
    const r = createAssembly(p, ['base', 'top']);
    p = r.project;
    return { project: p, asm: r.assembly.id };
  }

  it('turns a tilted part back to sit face to face', () => {
    let { project, asm } = pair();
    project = rotateByAngle(project, 'top', 0, 25);
    const [base, top] = project.boards;
    const r = makeMate(top, { axis: 2, side: 0 }, base, { axis: 2, side: 1 });
    if ('error' in r) throw new Error(r.error);
    const solved = solveMates(addMate(project, asm, r.mate));
    const t = solved.boards[1];
    close(faceNormalWorld(t, { axis: 2, side: 0 }), [0, -1, 0]);
    expect(boardBox(t).min[1]).toBeCloseTo(19, 3);
  });

  it('keeps a turn about the mated face: a face mate leaves the part free to spin flat', () => {
    let { project, asm } = pair();
    const [base, top] = project.boards;
    const r = makeMate(top, { axis: 2, side: 0 }, base, { axis: 2, side: 1 });
    if ('error' in r) throw new Error(r.error);
    project = solveMates(addMate(project, asm, r.mate));
    const spun = solveMates(rotateByAngle(project, 'top', 1, 30));
    expect(qToEuler(spun.boards[1].rotation!)[1]).toBeCloseTo(30, 1);
    expect(boardBox(spun.boards[1]).min[1]).toBeCloseTo(19, 3);
  });

  it('lines up two edges, and turns the part so they run the same way', () => {
    let { project, asm } = pair();
    project = rotateByAngle(project, 'top', 1, 20);
    const [base, top] = project.boards;
    // The top's bottom/back edge onto the base's top/front edge (both run along length).
    const r = makeMate(top, { id: 'top', edge: { axis: 0, sides: [0, 0] } }, base, { id: 'base', edge: { axis: 0, sides: [1, 1] } });
    if ('error' in r) throw new Error(r.error);
    expect(r.mate.kind).toBe('edge');
    const solved = solveMates(addMate(project, asm, r.mate));
    const p = endGeometry(solved.boards[1], r.mate.part);
    const t = endGeometry(solved.boards[0], r.mate.target);
    close(p.dir!.map(Math.abs), [1, 0, 0]);
    // On the same line: same y and z.
    expect(p.point[1]).toBeCloseTo(t.point[1], 3);
    expect(p.point[2]).toBeCloseTo(t.point[2], 3);
  });

  it('puts two corners together', () => {
    let { project, asm } = pair();
    const [base, top] = project.boards;
    const r = makeMate(top, { id: 'top', corner: [0, 0, 0] }, base, { id: 'base', corner: [1, 1, 1] });
    if ('error' in r) throw new Error(r.error);
    const solved = solveMates(addMate(project, asm, r.mate));
    close(solved.boards[1].position, [600, 19, 400], 3);
  });

  it('picks a face, an edge or a corner from where a click lands', () => {
    const b = board('a', [0, 0, 0]);
    const top = { axis: 2 as const, side: 1 as const };
    expect(pickMateEnd(b, top, [300, 19, 200], 5)).toEqual({ id: 'a', face: top });
    expect(pickMateEnd(b, top, [300, 19, 398], 5)).toEqual({ id: 'a', edge: { axis: 0, sides: [1, 1] } });
    expect(pickMateEnd(b, top, [2, 19, 200], 5)).toEqual({ id: 'a', edge: { axis: 1, sides: [0, 1] } });
    expect(pickMateEnd(b, top, [599, 19, 1], 5)).toEqual({ id: 'a', corner: [1, 0, 1] });
    // The board's 19 mm front edge: its middle still picks the face even with a big tolerance.
    expect(pickMateEnd(b, { axis: 1, side: 1 }, [300, 9.5, 400], 30)).toEqual({ id: 'a', face: { axis: 1, side: 1 } });
    expect(edgeLabel({ axis: 0, sides: [1, 1] })).toBe('Top/front edge');
    expect(cornerLabel([1, 0, 1])).toBe('Top/back/right corner');
  });
});

describe('fixed parts, like SolidWorks', () => {
  it('fixes the first part of a new assembly and the first part added to an empty one', () => {
    const p: Project = { ...newProject(), boards: [board('a', [0, 0, 0]), board('b', [0, 100, 0]), board('c', [0, 200, 0])] };
    const r = createAssembly(p, ['a', 'b']);
    expect(r.project.boards.map((b) => !!b.fixed)).toEqual([true, false, false]);
    const empty = createAssembly(r.project, []);
    const added = setPartAssembly(empty.project, 'c', empty.assembly.id);
    expect(added.boards[2].fixed).toBe(true);
    expect(setPartAssembly(added, 'c', null).boards[2].fixed).toBeUndefined();
  });

  it('moves the floating part even when the fixed part is picked first', () => {
    let { project, assembly } = createAssembly({ ...newProject(), boards: [board('base', [0, 0, 0]), board('top', [50, 200, 70])] }, ['base', 'top']);
    const [part, target] = mateOrder(project, { id: 'base', face: { axis: 2, side: 1 } }, { id: 'top', face: { axis: 2, side: 0 } });
    expect(part.id).toBe('top');
    const r = makeMate(project.boards[1], part, project.boards[0], target);
    if ('error' in r) throw new Error(r.error);
    project = solveMates(addMate(project, assembly.id, r.mate));
    expect(project.boards[0].position).toEqual([0, 0, 0]);
    expect(project.boards[1].position[1]).toBeCloseTo(19, 3);
    // Let the base float and fix the top instead: a mate the other way round then moves nothing it should not.
    const floated = setFixed(setFixed(project, 'base', false), 'top', true);
    expect(floated.boards.map((b) => !!b.fixed)).toEqual([false, true]);
  });

  it('flips a face mate between face to face and flush, and an edge mate end for end', () => {
    let { project, assembly } = createAssembly({ ...newProject(), boards: [board('base', [0, 0, 0]), board('top', [50, 200, 70])] }, ['base', 'top']);
    const r = makeMate(project.boards[1], { axis: 2, side: 0 }, project.boards[0], { axis: 2, side: 1 });
    if ('error' in r) throw new Error(r.error);
    project = addMate(project, assembly.id, r.mate);
    const flipped = solveMates(flipMate(project, assembly.id, r.mate.id));
    expect(flipped.assemblies![0].mates[0].kind).toBe('flush');
    // Flush: the top's bottom face lines up with the base's top face, so the top turns over.
    close(faceNormalWorld(flipped.boards[1], { axis: 2, side: 0 }), [0, 1, 0]);
    const e = makeMate(project.boards[1], { id: 'top', edge: { axis: 0, sides: [0, 0] } }, project.boards[0], { id: 'base', edge: { axis: 0, sides: [1, 1] } });
    if ('error' in e) throw new Error(e.error);
    expect(e.mate.aligned).toBe(true);
    const withEdge = addMate({ ...project, assemblies: [{ ...project.assemblies![0], mates: [] }] }, assembly.id, e.mate);
    const turned = solveMates(flipMate(withEdge, assembly.id, e.mate.id));
    close(endGeometry(turned.boards[1], e.mate.part).dir!, [-1, 0, 0]);
  });
});
