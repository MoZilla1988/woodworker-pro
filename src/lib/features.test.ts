import { describe, expect, it } from 'vitest';
import { cutSummary, newCut } from './faces';
import { buildExtrude, cutSketch, cutTitle, deleteSketch, extrudeGroup, extrudeSketch, featureTree, nextSketchName, saveSketch, sketchUses, upgradeProject } from './features';
import { ORIENTATIONS, newProject, type Board, type Project, type Sketch, type SketchShape } from './model';
import { reducer, type AppState } from './store';

const top: Board = {
  id: 'top', name: 'Top', material: 'Oak', length: 600, width: 300, thickness: 19,
  position: [0, 0, 0], orientation: ORIENTATIONS.flat,
};
const topFace = { axis: 2 as const, side: 1 as const };
const fmt = (mm: number) => `${Math.round(mm)}`;

describe('cuts with copies', () => {
  it('stores one cut that counts every copy', () => {
    const cut = newCut(topFace, { kind: 'circle', u: 50, v: 40, d: 6 }, 12, { countU: 6, stepU: 100, countV: 2, stepV: 200 });
    const b = { ...top, cuts: [cut] };
    expect(cutSummary(b)).toBe('12 holes');
    expect(cutTitle(b, cut)).toBe('Hole ×12 (Top face)');
  });
  it('drops a repeat that makes only one copy', () => {
    const cut = newCut(topFace, { kind: 'circle', u: 50, v: 40, d: 6 }, 12, { countU: 1, stepU: 100, countV: 1, stepV: 0 });
    expect(cut.repeat).toBeUndefined();
  });
});

describe('extrudes remember how they were made', () => {
  const spec = { parent: top, face: topFace, shape: { kind: 'rect' as const, u: 100, v: 100, w: 25, h: 100 }, distance: 50 };

  it('makes one board per copy, sharing a group', () => {
    const boards = buildExtrude({ ...spec, repeat: { countU: 3, stepU: 75, countV: 1, stepV: 0 } }, 2);
    expect(boards.map((b) => b.name)).toEqual(['Part 2', 'Part 3', 'Part 4']);
    expect(new Set(boards.map((b) => b.source!.group)).size).toBe(1);
    expect(boards.map((b) => b.source!.index)).toEqual([0, 1, 2]);
    expect(boards[2].position[0]).toBeCloseTo(100 + 150);
  });

  it('rebuilds after an edit, keeping ids, names and materials', () => {
    const first = buildExtrude({ ...spec, repeat: { countU: 3, stepU: 75, countV: 1, stepV: 0 } }, 2);
    first[0].name = 'Slat A';
    first[0].material = 'Maple';
    const again = buildExtrude({ ...spec, distance: 80, repeat: { countU: 2, stepU: 75, countV: 1, stepV: 0 } }, 9, first);
    expect(again.map((b) => b.id)).toEqual([first[0].id, first[1].id]);
    expect(again[0].name).toBe('Slat A');
    expect(again[0].material).toBe('Maple');
    expect(again[0].length).toBe(100); // 25 x 100 x 80: longest side is the length
    expect(again[0].width).toBe(80);
    expect(again[0].source!.group).toBe(first[0].source!.group);
  });

  it('replaces the group in the model as one undo step when its sketch changes', () => {
    let s: AppState = { project: { ...newProject(), boards: [top] }, past: [], future: [], selectedId: null, unit: 'in' };
    const sketch: Sketch = { id: 'sk', name: 'Sketch 1', face: topFace, shape: spec.shape, repeat: { countU: 3, stepU: 75, countV: 1, stepV: 0 } };
    s = reducer(s, { type: 'extrudeSketch', id: 'top', sketch, distance: 50 });
    expect(s.project.boards.map((b) => b.name)).toEqual(['Top', 'Part 2', 'Part 3', 'Part 4']);
    expect(s.selectedId).toBe(s.project.boards[1].id);
    const group = s.project.boards[1].source!.group;
    expect(extrudeGroup(s.project, group)).toHaveLength(3);
    s = reducer(s, { type: 'saveSketch', id: 'top', sketch: { ...sketch, repeat: { countU: 2, stepU: 75, countV: 1, stepV: 0 } } });
    expect(s.project.boards.map((b) => b.name)).toEqual(['Top', 'Part 2', 'Part 3']);
    expect(s.project.boards[1].source!.sketchId).toBe('sk');
    s = reducer(s, { type: 'undo' });
    expect(s.project.boards).toHaveLength(4);
  });

  it('a duplicated board leaves the group', () => {
    let s: AppState = { project: { ...newProject(), boards: [top] }, past: [], future: [], selectedId: null, unit: 'in' };
    const [b] = buildExtrude(spec, 2);
    s = reducer(s, { type: 'addBoards', boards: [b] });
    s = reducer(s, { type: 'duplicate', id: b.id });
    expect(s.project.boards.at(-1)!.source).toBeUndefined();
  });
});

describe('sketches', () => {
  const base = (): Project => ({ ...newProject(), boards: [top] });
  const rect: SketchShape = { kind: 'rect', u: 10, v: 10, w: 50, h: 20 };
  const sketch = (shape: SketchShape | null = rect): Sketch => ({ id: 'sk1', name: 'Sketch 1', face: topFace, shape });

  it('numbers new sketches across the whole project', () => {
    expect(nextSketchName(base())).toBe('Sketch 1');
    const p = saveSketch(base(), 'top', { ...sketch(), name: 'Sketch 7' });
    expect(nextSketchName(p)).toBe('Sketch 8');
  });

  it('keeps a sketch with nothing made from it', () => {
    const p = saveSketch(base(), 'top', sketch());
    expect(p.boards[0].sketches).toHaveLength(1);
    expect(p.boards[0].cuts ?? []).toHaveLength(0);
    expect(sketchUses(p, 'top', 'sk1')).toEqual({ cut: undefined, extruded: [] });
  });

  it('cuts a sketch and updates the cut when the sketch is edited', () => {
    let p = cutSketch(base(), 'top', sketch(), 6);
    const cut = p.boards[0].cuts![0];
    expect(cut).toMatchObject({ sketchId: 'sk1', depth: 6, shape: rect });
    p = saveSketch(p, 'top', sketch({ ...rect, w: 80 }));
    expect(p.boards[0].cuts).toHaveLength(1);
    expect(p.boards[0].cuts![0]).toMatchObject({ id: cut.id, depth: 6, shape: { w: 80 } });
    // Cutting again from the same sketch changes the depth instead of adding a cut.
    p = cutSketch(p, 'top', sketch(), null);
    expect(p.boards[0].cuts).toHaveLength(1);
    expect(p.boards[0].cuts![0].depth).toBeNull();
  });

  it('extrudes a sketch and rebuilds the parts when the sketch is edited', () => {
    let p = extrudeSketch(base(), 'top', sketch(), 40);
    expect(p.boards.map((b) => b.name)).toEqual(['Top', 'Part 2']);
    const id = p.boards[1].id;
    expect(p.boards[1].source).toMatchObject({ boardId: 'top', sketchId: 'sk1', distance: 40 });
    p = saveSketch(p, 'top', sketch({ ...rect, h: 100 }));
    expect(p.boards[1].id).toBe(id);
    expect(p.boards[1].length).toBe(100);
    expect(p.boards[1].source!.distance).toBe(40);
    p = extrudeSketch(p, 'top', sketch({ ...rect, h: 100 }), 70);
    expect(p.boards).toHaveLength(2);
    expect(p.boards[1].width).toBe(70);
  });

  it('a sketch with no shape loses what was made from it', () => {
    let p = cutSketch(base(), 'top', sketch(), 6);
    p = saveSketch(p, 'top', sketch(null));
    expect(p.boards[0].cuts).toHaveLength(0);
    expect(p.boards[0].sketches![0].shape).toBeNull();
  });

  it('deleting a sketch removes its cut or its parts', () => {
    let p = cutSketch(base(), 'top', sketch(), 6);
    p = extrudeSketch(p, 'top', { ...sketch(), id: 'sk2', name: 'Sketch 2' }, 40);
    expect(p.boards).toHaveLength(2);
    p = deleteSketch(p, 'top', 'sk2');
    expect(p.boards).toHaveLength(1);
    expect(p.boards[0].sketches!.map((s) => s.id)).toEqual(['sk1']);
    p = deleteSketch(p, 'top', 'sk1');
    expect(p.boards[0].cuts).toHaveLength(0);
    expect(p.boards[0].sketches).toHaveLength(0);
  });

  it('a duplicated part copies its sketches with their cuts still linked', () => {
    let s: AppState = { project: cutSketch(base(), 'top', sketch(), 6), past: [], future: [], selectedId: null, unit: 'in' };
    s = reducer(s, { type: 'duplicate', id: 'top' });
    const copy = s.project.boards[1];
    expect(copy.sketches).toHaveLength(1);
    expect(copy.sketches![0].id).not.toBe('sk1');
    expect(copy.cuts![0].sketchId).toBe(copy.sketches![0].id);
  });

  it('upgrades older projects so every cut and extrude has a sketch', () => {
    const cut = newCut(topFace, rect, 6);
    const [a, b] = buildExtrude({ parent: top, face: topFace, shape: rect, distance: 50, repeat: { countU: 2, stepU: 75, countV: 1, stepV: 0 } }, 2);
    const orphan = buildExtrude({ parent: { ...top, id: 'gone' }, face: topFace, shape: rect, distance: 50 }, 4)[0];
    const old: Project = { ...newProject(), boards: [{ ...top, cuts: [cut] }, a, b, orphan] };
    const p = upgradeProject(old);
    const sketches = p.boards[0].sketches!;
    expect(sketches.map((s) => s.name)).toEqual(['Sketch 1', 'Sketch 2']);
    expect(p.boards[0].cuts![0].sketchId).toBe(sketches[0].id);
    expect(p.boards[1].source!.sketchId).toBe(sketches[1].id);
    expect(p.boards[2].source!.sketchId).toBe(sketches[1].id);
    expect(p.boards[3].source!.sketchId).toBeUndefined();
    expect(upgradeProject(p)).toBe(p);
  });
});

describe('featureTree', () => {
  it('lists each part with the board it starts from, then each sketch and what was made from it', () => {
    let p: Project = { ...newProject(), boards: [top] };
    p = cutSketch(p, 'top', { id: 'sk1', name: 'Sketch 1', face: topFace, shape: { kind: 'rect', u: 10, v: 10, w: 50, h: 20 } }, 6);
    p = extrudeSketch(p, 'top', { id: 'sk2', name: 'Sketch 2', face: topFace, shape: { kind: 'rect', u: 0, v: 0, w: 25, h: 100 } }, 50);
    p = saveSketch(p, 'top', { id: 'sk3', name: 'Sketch 3', face: { axis: 1, side: 1 }, shape: null });
    const tree = featureTree(p, fmt);
    expect(tree[0].features.map((f) => f.label)).toEqual(['Board 600 × 300 × 19', 'Sketch 1 (Top face)', 'Sketch 2 (Top face)', 'Sketch 3 (Front edge)']);
    const [, s1, s2, s3] = tree[0].features;
    expect(s1).toMatchObject({ kind: 'sketch', note: null, children: [{ kind: 'cut', label: 'Pocket, 6 deep' }] });
    expect(s2).toMatchObject({ kind: 'sketch', children: [{ kind: 'extrude', label: 'Extrude 50 → Part 2' }] });
    expect(s3).toMatchObject({ kind: 'sketch', note: 'empty', children: [] });
    expect(tree[1].features[0]).toMatchObject({ kind: 'made', label: 'Extruded 50 from Sketch 2 on Top', sketch: { boardId: 'top', sketchId: 'sk2' } });
  });
});
