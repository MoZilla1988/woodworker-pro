import { describe, expect, it } from 'vitest';
import {
  addMate,
  addWall,
  allParts,
  assemblyBox,
  assemblyPath,
  createAssembly,
  deleteAssembly,
  makeMate,
  mateOrder,
  moveAssembly,
  newWall,
  setAssemblyParent,
  solveMates,
  unitIn,
} from './assembly';
import { buildCutList } from './cutlist';
import { ORIENTATIONS, boardBox, newProject, type Board, type Project } from './model';
import { rotateTargets } from './pose';
import { reducer, type AppState } from './store';
import { copyAssembly, exportAssembly, insertAssembly } from './subassembly';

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

/** A cabinet (two sides) and a drawer (front and bottom) each in their own assembly. */
function cabinetAndDrawer() {
  let p: Project = newProject();
  p.boards = [
    board('left', [0, 0, 0], ORIENTATIONS.side, [700, 500, 19]),
    board('right', [581, 0, 0], ORIENTATIONS.side, [700, 500, 19]),
    board('front', [1000, 0, 500], ORIENTATIONS.back, [540, 150, 19]),
    board('bottom', [1000, 0, 0], ORIENTATIONS.flat, [540, 500, 12]),
  ];
  const cab = createAssembly(p, ['left', 'right'], 'Cabinet');
  p = cab.project;
  const drawer = createAssembly(p, ['bottom', 'front'], 'Drawer');
  p = drawer.project;
  return { p, cab: cab.assembly.id, drawer: drawer.assembly.id };
}

describe('sub-assemblies', () => {
  it('nest an assembly in another, never inside itself', () => {
    const { p, cab, drawer } = cabinetAndDrawer();
    const n = setAssemblyParent(p, drawer, cab);
    expect(n.assemblies!.find((a) => a.id === drawer)!.parentId).toBe(cab);
    expect(assemblyPath(n, drawer)).toBe('Cabinet › Drawer');
    expect(allParts(n, cab).map((b) => b.id).sort()).toEqual(['bottom', 'front', 'left', 'right']);
    // The cabinet cannot go inside its own drawer.
    expect(setAssemblyParent(n, cab, drawer)).toBe(n);
    expect(setAssemblyParent(n, cab, cab)).toBe(n);
  });

  it('move, turn and box as one with their parent', () => {
    const { p, cab, drawer } = cabinetAndDrawer();
    const n = setAssemblyParent(p, drawer, cab);
    const moved = moveAssembly(n, cab, [0, 100, 0]);
    expect(moved.boards.every((b) => b.position[1] === 100)).toBe(true);
    expect(rotateTargets(n, cab)).toHaveLength(4);
    expect(assemblyBox(n, cab)!.max[0]).toBe(1540);
  });

  it('a mate in the parent moves the whole sub-assembly, keeping its parts together', () => {
    const { p, cab, drawer } = cabinetAndDrawer();
    let n = setAssemblyParent(p, drawer, cab);
    expect(unitIn(n, cab, 'front')).toEqual({ kind: 'assembly', id: drawer });
    expect(unitIn(n, cab, 'left')).toEqual({ kind: 'part', id: 'left' });
    // The drawer bottom's left end sits on the left side's right face.
    const left = n.boards.find((b) => b.id === 'left')!;
    const bottom = n.boards.find((b) => b.id === 'bottom')!;
    const r = makeMate(bottom, { axis: 0, side: 0 }, left, { axis: 2, side: 1 });
    if (!('mate' in r)) throw new Error(r.error);
    n = solveMates(addMate(n, cab, r.mate));
    const b = n.boards.find((x) => x.id === 'bottom')!;
    const f = n.boards.find((x) => x.id === 'front')!;
    expect(boardBox(b).min[0]).toBeCloseTo(19);
    // The front came along by the same amount.
    expect(boardBox(f).min[0]).toBeCloseTo(19);
    // The cabinet's sides did not move.
    expect(n.boards.find((x) => x.id === 'left')!.position).toEqual([0, 0, 0]);
  });

  it('a fixed sub-assembly stays put and the other side moves instead', () => {
    const { p, cab, drawer } = cabinetAndDrawer();
    // A new top assembly whose first (fixed) member is the drawer.
    const top = createAssembly(p, [], 'Top', [drawer, cab]);
    const n = top.project;
    expect(n.assemblies!.find((a) => a.id === drawer)!.fixed).toBe(true);
    const [first] = mateOrder(n, { id: 'front', face: { axis: 2, side: 0 } }, { id: 'left', face: { axis: 2, side: 1 } }, top.assembly.id);
    expect(first.id).toBe('left');
  });

  it('ungrouping moves parts and sub-assemblies up a level; deleting removes them all', () => {
    const { p, cab, drawer } = cabinetAndDrawer();
    const top = createAssembly(p, [], 'Room', [cab]);
    const n = setAssemblyParent(top.project, drawer, cab);
    const up = deleteAssembly(n, cab, true);
    expect(up.assemblies!.find((a) => a.id === drawer)!.parentId).toBe(top.assembly.id);
    expect(up.boards.find((b) => b.id === 'left')!.assemblyId).toBe(top.assembly.id);
    const gone = deleteAssembly(n, cab, false);
    expect(gone.boards).toHaveLength(0);
    expect(gone.assemblies!.map((a) => a.id)).toEqual([top.assembly.id]);
  });

  it('cut list names parts by where they sit', () => {
    const { p, cab, drawer } = cabinetAndDrawer();
    const rows = buildCutList(setAssemblyParent(p, drawer, cab));
    expect(rows.find((r) => r.names.includes('front'))!.assembly).toBe('Cabinet › Drawer');
  });
});

describe('saving and inserting an assembly', () => {
  it('saves just the assembly, its sub-assemblies and their own mates', () => {
    const { p, cab, drawer } = cabinetAndDrawer();
    let n = setAssemblyParent(p, drawer, cab);
    const wall = newWall(n);
    n = addWall(n, wall);
    const r = makeMate(n.boards[0], { axis: 1, side: 0 }, wall, { axis: 2, side: 1 });
    if (!('mate' in r)) throw new Error(r.error);
    n = addMate(n, cab, r.mate);
    const saved = exportAssembly(n, drawer)!;
    expect(saved.name).toBe('Drawer');
    expect(saved.boards.map((b) => b.id).sort()).toEqual(['bottom', 'front']);
    expect(saved.assemblies).toHaveLength(1);
    expect(saved.assemblies![0].parentId).toBeUndefined();
    const whole = exportAssembly(n, cab)!;
    expect(whole.boards).toHaveLength(4);
    // The mate to the wall stays behind: the wall is not in the file.
    expect(whole.assemblies!.find((a) => a.name === 'Cabinet')!.mates).toHaveLength(0);
  });

  it('inserts a saved assembly with new ids, as a sub-assembly, to the right of the model', () => {
    const { p, cab, drawer } = cabinetAndDrawer();
    const saved = exportAssembly(p, drawer)!;
    const r = insertAssembly(p, saved, cab)!;
    const n = r.project;
    expect(n.boards).toHaveLength(6);
    const ids = new Set(n.boards.map((b) => b.id));
    expect(ids.size).toBe(6);
    const a = n.assemblies!.find((x) => x.id === r.assemblyId)!;
    // A second Drawer is numbered, like SolidWorks' instances.
    expect(a.name).toBe('Drawer (2)');
    expect(a.parentId).toBe(cab);
    const added = allParts(n, r.assemblyId);
    expect(added).toHaveLength(2);
    expect(Math.min(...added.map((b) => boardBox(b).min[0]))).toBeCloseTo(1540 + 50.8);
    // The original is untouched.
    expect(allParts(n, drawer)).toHaveLength(2);
  });

  it('wraps a saved project with loose parts in one new assembly', () => {
    const loose: Project = { ...newProject(), name: 'Shelf unit', boards: [board('a', [0, 0, 0]), board('b', [0, 100, 0])] };
    const r = insertAssembly(newProject(), loose, null)!;
    const a = r.project.assemblies!.find((x) => x.id === r.assemblyId)!;
    expect(a.name).toBe('Shelf unit');
    expect(allParts(r.project, a.id)).toHaveLength(2);
    expect(r.project.boards.filter((b) => b.fixed)).toHaveLength(1);
  });

  it('keeps sketches, cuts and extrudes linked in the copy', () => {
    const { p, drawer } = cabinetAndDrawer();
    p.boards[3] = {
      ...p.boards[3],
      sketches: [{ id: 'sk', name: 'Sketch 1', face: { axis: 2, side: 1 }, shape: { kind: 'circle', u: 50, v: 50, d: 20 } }],
      cuts: [{ id: 'c', sketchId: 'sk', face: { axis: 2, side: 1 }, shape: { kind: 'circle', u: 50, v: 50, d: 20 }, depth: null }],
    };
    const r = copyAssembly(p, drawer)!;
    const copy = allParts(r.project, r.assemblyId).find((b) => b.cuts?.length)!;
    expect(copy.cuts![0].sketchId).toBe(copy.sketches![0].id);
    expect(copy.sketches![0].id).not.toBe('sk');
    expect(r.project.assemblies!.find((a) => a.id === r.assemblyId)!.name).toBe('Drawer copy');
  });

  it('works through the store: nest, insert and copy with undo', () => {
    const { p, cab, drawer } = cabinetAndDrawer();
    const s0: AppState = { project: p, past: [], future: [], selectedId: null, unit: 'mm' };
    const s1 = reducer(s0, { type: 'setAssemblyParent', id: drawer, parentId: cab });
    expect(s1.project.assemblies!.find((a) => a.id === drawer)!.parentId).toBe(cab);
    const s2 = reducer(s1, { type: 'duplicate', id: drawer });
    expect(s2.project.boards).toHaveLength(6);
    expect(s2.project.assemblies!.find((a) => a.id === s2.selectedId)!.parentId).toBe(cab);
    const s3 = reducer(s2, { type: 'insertAssembly', source: exportAssembly(p, cab)!, parentId: null });
    expect(s3.project.boards).toHaveLength(8);
    expect(reducer(s3, { type: 'undo' }).project.boards).toHaveLength(6);
  });
});
