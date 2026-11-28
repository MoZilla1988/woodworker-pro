import { describe, expect, it } from 'vitest';
import { cutSummary, newCut } from './faces';
import { buildExtrude, cutTitle, extrudeGroup, featureTree } from './features';
import { ORIENTATIONS, newProject, type Board } from './model';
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

  it('replaces the group in the model as one undo step', () => {
    let s: AppState = { project: { ...newProject(), boards: [top] }, past: [], future: [], selectedId: null, unit: 'in' };
    const first = buildExtrude({ ...spec, repeat: { countU: 3, stepU: 75, countV: 1, stepV: 0 } }, 2);
    s = reducer(s, { type: 'addBoards', boards: first });
    const group = first[0].source!.group;
    const edited = buildExtrude({ ...spec, repeat: { countU: 2, stepU: 75, countV: 1, stepV: 0 } }, 5, extrudeGroup(s.project, group));
    s = reducer(s, { type: 'setGroup', group, boards: edited });
    expect(s.project.boards.map((b) => b.name)).toEqual(['Top', 'Part 2', 'Part 3']);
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

describe('featureTree', () => {
  it('lists each part with how it was made, then its cuts', () => {
    const [slat] = buildExtrude({ parent: top, face: topFace, shape: { kind: 'rect', u: 0, v: 0, w: 25, h: 100 }, distance: 50 }, 2);
    const cut = newCut(topFace, { kind: 'rect', u: 10, v: 10, w: 50, h: 20 }, 6);
    const tree = featureTree({ ...newProject(), boards: [{ ...top, cuts: [cut] }, slat] }, fmt);
    expect(tree[0].features.map((f) => f.label)).toEqual(['Board 600 × 300 × 19', 'Pocket (Top face)']);
    expect(tree[1].features[0]).toMatchObject({ kind: 'extrude', label: 'Extrude 50 from Top', parentMissing: false });
  });
});
