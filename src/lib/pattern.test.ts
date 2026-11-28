import { describe, expect, it } from 'vitest';
import type { SketchShape } from './model';
import { clampRepeat, copiesOverlap, defaultRepeat, evenStep, moveShape, repeatFits, repeatShape } from './pattern';

const rect: SketchShape = { kind: 'rect', u: 10, v: 20, w: 30, h: 5 };
const hole: SketchShape = { kind: 'circle', u: 50, v: 37, d: 6 };

describe('repeatShape', () => {
  it('returns just the shape with no repeat', () => {
    expect(repeatShape(rect, undefined)).toEqual([rect]);
    expect(repeatShape(rect, { countU: 1, stepU: 99, countV: 1, stepV: 99 })).toEqual([rect]);
  });

  it('makes a row of copies', () => {
    const out = repeatShape(hole, { countU: 4, stepU: 32, countV: 1, stepV: 0 });
    expect(out.map((s) => (s as { u: number }).u)).toEqual([50, 82, 114, 146]);
    expect(out.every((s) => (s as { v: number }).v === 37)).toBe(true);
  });

  it('makes a grid, row by row', () => {
    const out = repeatShape(hole, { countU: 2, stepU: 10, countV: 3, stepV: 100 });
    expect(out.map((s) => [(s as { u: number }).u, (s as { v: number }).v])).toEqual([
      [50, 37], [60, 37], [50, 137], [60, 137], [50, 237], [60, 237],
    ]);
  });

  it('moves every point of an outline, keeping arcs', () => {
    const tomb: SketchShape = { kind: 'profile', points: [{ u: 0, v: 0 }, { u: 10, v: 0, bulge: 1 }, { u: 10, v: 10 }] };
    const moved = moveShape(tomb, 5, -2);
    expect(moved).toEqual({ kind: 'profile', points: [{ u: 5, v: -2 }, { u: 15, v: -2, bulge: 1 }, { u: 15, v: 8 }] });
  });
});

describe('clampRepeat', () => {
  it('keeps counts whole and positive', () => {
    expect(clampRepeat({ countU: 0, stepU: 1, countV: 2.6, stepV: 1 })).toMatchObject({ countU: 1, countV: 3 });
  });
  it('caps the total number of copies', () => {
    const r = clampRepeat({ countU: 50, stepU: 1, countV: 50, stepV: 1 });
    expect(r.countU * r.countV).toBeLessThanOrEqual(200);
  });
});

describe('fits and overlaps', () => {
  it('default spacing leaves a 1/2" gap', () => {
    const r = defaultRepeat(rect);
    expect(r.stepU).toBeCloseTo(42.7);
    expect(r.stepV).toBeCloseTo(17.7);
    expect(copiesOverlap(rect, { ...r, countU: 3 })).toBe(false);
  });
  it('notices copies running off the face', () => {
    const r = { countU: 3, stepU: 50, countV: 1, stepV: 0 };
    expect(repeatFits(rect, r, 200, 100)).toBe(true); // last copy ends at 140
    expect(repeatFits(rect, r, 130, 100)).toBe(false);
  });
  it('notices copies closer than their size', () => {
    expect(copiesOverlap(rect, { countU: 2, stepU: 20, countV: 1, stepV: 0 })).toBe(true);
    expect(copiesOverlap(rect, { countU: 1, stepU: 20, countV: 1, stepV: 0 })).toBe(false);
  });
  it('spreads copies evenly with matching end margins', () => {
    // Face 300 long, shape 30 wide starting at 10: last copy should end at 290.
    const step = evenStep(10, 30, 300, 5);
    expect(10 + 4 * step + 30).toBeCloseTo(290);
  });
});
