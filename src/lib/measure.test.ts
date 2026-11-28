import { describe, expect, it } from 'vitest';
import { addDimension, axisDeltas, boxPoints, clearDimensions, distance, measureText, removeDimension, snapMeasure, snapOnFace } from './measure';
import { ORIENTATIONS, newProject, type Board } from './model';

const board: Board = {
  id: 'b1',
  name: 'Top',
  material: 'Pine',
  length: 600,
  width: 300,
  thickness: 19,
  position: [100, 50, 200],
  orientation: ORIENTATIONS.flat, // length x, width z, thickness y
};
const top = { axis: 2 as const, side: 1 as const }; // top face, y = 69

describe('snapOnFace', () => {
  it('snaps to a nearby corner', () => {
    const r = snapOnFace(board, top, [104, 69, 203], 10);
    expect(r.kind).toBe('corner');
    expect(r.p.map(Math.round)).toEqual([100, 69, 200]);
    expect(r.boardId).toBe('b1');
  });

  it('snaps to the midpoint of an edge and to the face centre', () => {
    const mid = snapOnFace(board, top, [398, 69, 202], 10);
    expect(mid.kind).toBe('midpoint');
    expect(mid.p.map(Math.round)).toEqual([400, 69, 200]);
    const c = snapOnFace(board, top, [397, 69, 352], 10);
    expect(c.kind).toBe('center');
    expect(c.p.map(Math.round)).toEqual([400, 69, 350]);
  });

  it('slides onto an edge when close to it', () => {
    const r = snapOnFace(board, top, [250, 69, 203], 10);
    expect(r.kind).toBe('edge');
    expect(r.p.map(Math.round)).toEqual([250, 69, 200]);
  });

  it('leaves a point in the middle of the face where it is', () => {
    const r = snapOnFace(board, top, [250, 69, 300], 10);
    expect(r.kind).toBe('face');
    expect(r.p.map(Math.round)).toEqual([250, 69, 300]);
  });
});

describe('snapMeasure', () => {
  const side: Board = { ...board, id: 'side', length: 400, width: 300, thickness: 19, position: [81, 0, 200], orientation: ORIENTATIONS.side }; // x 81..100
  const sideInner = { axis: 2 as const, side: 1 as const }; // inner face at x = 100, against the top board

  it('lists 8 corners and 12 midpoints of a box', () => {
    const pts = boxPoints(board);
    expect(pts.filter((p) => p.kind === 'corner')).toHaveLength(8);
    expect(pts.filter((p) => p.kind === 'midpoint')).toHaveLength(12);
    expect(pts.some((p) => p.p.join() === '700,69,500')).toBe(true);
  });

  it("grabs a neighbouring board's corner whichever face was hit", () => {
    // Hit the side panel's face right next to the top board's corner at (100, 69, 200).
    const r = snapMeasure([board, side], side, sideInner, [100, 67, 203], 10);
    expect(r.kind).toBe('corner');
    expect(r.boardId).toBe('b1');
    expect(r.p.map(Math.round)).toEqual([100, 69, 200]);
  });

  it('prefers a corner over a midpoint at the same distance and falls back to the face', () => {
    const r = snapMeasure([board], board, top, [250, 69, 300], 10);
    expect(r.kind).toBe('face');
  });
});

describe('measureText', () => {
  it('shows only the total when the points line up along one axis', () => {
    const t = measureText([0, 0, 0], [609.6, 0, 0], 'in');
    expect(t).toEqual({ total: '24"', parts: null });
  });

  it('adds the distance along each axis for a diagonal', () => {
    const t = measureText([0, 0, 0], [300, 0, 400], 'mm');
    expect(t.total).toBe('500 mm');
    expect(t.parts).toBe('X 300 mm  Z 400 mm');
  });

  it('measures distance and axis deltas', () => {
    expect(distance([1, 2, 3], [1, 2, 3])).toBe(0);
    expect(axisDeltas([5, 0, 0], [2, 4, -1])).toEqual([3, 4, 1]);
  });
});

describe('dimensions on a project', () => {
  it('adds, removes and clears, dropping the field when empty', () => {
    let p = addDimension(newProject(), { id: 'd1', a: [0, 0, 0], b: [100, 0, 0] });
    p = addDimension(p, { id: 'd2', a: [0, 0, 0], b: [0, 50, 0] });
    expect(p.dimensions?.map((d) => d.id)).toEqual(['d1', 'd2']);
    p = removeDimension(p, 'd1');
    expect(p.dimensions?.map((d) => d.id)).toEqual(['d2']);
    expect(removeDimension(p, 'd2').dimensions).toBeUndefined();
    expect(clearDimensions(p).dimensions).toBeUndefined();
  });

  it('ignores a zero-length measurement', () => {
    expect(addDimension(newProject(), { id: 'd', a: [1, 1, 1], b: [1, 1, 1] }).dimensions).toBeUndefined();
  });
});
