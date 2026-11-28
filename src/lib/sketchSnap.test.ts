import { describe, expect, it } from 'vitest';
import { crossing, snapScene, snapSketchPoint } from './sketchSnap';

const face: [number, number] = [600, 300];
const grid = 25.4 / 16;

describe('snapScene', () => {
  it('has the face corners, edges and edge midpoints', () => {
    const s = snapScene(face, []);
    expect(s.points.filter((p) => p.kind === 'corner').map((p) => p.p)).toEqual([[0, 0], [600, 0], [600, 300], [0, 300]]);
    expect(s.points.filter((p) => p.kind === 'midpoint')).toHaveLength(4);
    expect(s.segments).toHaveLength(4);
  });

  it('adds the corners, sides, midpoints and crossings of shapes on the face', () => {
    const s = snapScene(face, [{ shape: { kind: 'rect', u: 100, v: -50, w: 50, h: 80 } }]);
    expect(s.points.some((p) => p.kind === 'endpoint' && p.p[0] === 150 && p.p[1] === 30)).toBe(true);
    expect(s.points.some((p) => p.kind === 'midpoint' && p.p[0] === 125 && p.p[1] === 30)).toBe(true);
    // The rectangle pokes out past the bottom edge, so its sides cross that edge.
    const x = s.points.filter((p) => p.kind === 'intersection').map((p) => p.p);
    expect(x).toEqual(expect.arrayContaining([[100, 0], [150, 0]]));
  });

  it('includes every copy of a repeated shape', () => {
    const s = snapScene(face, [{ shape: { kind: 'circle', u: 50, v: 50, d: 10 }, repeat: { countU: 3, stepU: 100, countV: 1, stepV: 0 } }]);
    expect(s.points.filter((p) => p.kind === 'center').map((p) => p.p[0])).toEqual([50, 150, 250]);
  });

  it('includes the points of an outline being drawn', () => {
    const s = snapScene(face, [], [{ u: 10, v: 10 }, { u: 110, v: 10 }]);
    expect(s.points.some((p) => p.kind === 'endpoint' && p.p[0] === 10)).toBe(true);
    expect(s.points.some((p) => p.kind === 'midpoint' && p.p[0] === 60)).toBe(true);
  });
});

describe('crossing', () => {
  it('finds where two lines cross, but not when they only touch at an end', () => {
    expect(crossing({ a: [0, 0], b: [10, 10], kind: 'sketch' }, { a: [0, 10], b: [10, 0], kind: 'sketch' })).toEqual([5, 5]);
    expect(crossing({ a: [0, 0], b: [10, 0], kind: 'sketch' }, { a: [10, 0], b: [10, 10], kind: 'sketch' })).toBeNull();
    expect(crossing({ a: [0, 0], b: [10, 0], kind: 'sketch' }, { a: [0, 5], b: [10, 5], kind: 'sketch' })).toBeNull();
  });
});

describe('snapSketchPoint', () => {
  const scene = snapScene(face, [{ shape: { kind: 'rect', u: 100, v: 100, w: 50, h: 40 } }]);

  it('grabs a corner before anything else', () => {
    expect(snapSketchPoint([3, 2], scene, 5, grid)).toMatchObject({ p: [0, 0], kind: 'corner' });
    expect(snapSketchPoint([148, 141], scene, 5, grid)).toMatchObject({ p: [150, 140], kind: 'endpoint' });
    expect(snapSketchPoint([301, 2], scene, 5, grid)).toMatchObject({ p: [300, 0], kind: 'midpoint' });
  });

  it('slides along a face edge, keeping the free direction on the grid', () => {
    const r = snapSketchPoint([2, 77.3], scene, 5, grid);
    expect(r.kind).toBe('edge');
    expect(r.p[0]).toBe(0);
    expect(r.p[1]).toBeCloseTo(Math.round(77.3 / grid) * grid);
  });

  it('lines up with an existing point and shows a guide', () => {
    const r = snapSketchPoint([101.5, 240], scene, 5, grid);
    expect(r.kind).toBe('align');
    expect(r.p[0]).toBe(100);
    expect(r.p[1]).toBeCloseTo(Math.round(240 / grid) * grid);
    expect(r.guides).toHaveLength(1);
    expect(r.guides[0].from[0]).toBe(100);
  });

  it('lines up in both directions at once', () => {
    const r = snapSketchPoint([101, 139], scene, 5, grid);
    // Close to the rectangle's top-left corner: that wins outright.
    expect(r.kind).toBe('endpoint');
    const r2 = snapSketchPoint([101, 240], snapScene(face, [{ shape: { kind: 'rect', u: 100, v: 100, w: 50, h: 40 } }, { shape: { kind: 'circle', u: 400, v: 240, d: 10 } }]), 5, grid);
    expect(r2.p).toEqual([100, 240]);
    expect(r2.guides).toHaveLength(2);
  });

  it('stays exactly on a slanted line', () => {
    const slant = snapScene(face, [{ shape: { kind: 'profile', points: [{ u: 0, v: 0 }, { u: 100, v: 100 }, { u: 0, v: 100 }] } }]);
    const r = snapSketchPoint([30, 32.5], slant, 5, grid);
    expect(r.kind).toBe('line');
    expect(r.p[0]).toBeCloseTo(31.25);
    expect(r.p[1]).toBeCloseTo(31.25);
  });

  it('falls back to the grid', () => {
    const r = snapSketchPoint([200.3, 200.9], scene, 5, grid);
    expect(r.kind).toBe('grid');
    expect(r.p[0]).toBeCloseTo(Math.round(200.3 / grid) * grid);
    expect(r.guides).toHaveLength(0);
  });
});
