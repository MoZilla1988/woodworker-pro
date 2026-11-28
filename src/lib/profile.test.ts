import { describe, expect, it } from 'vitest';
import {
  arcMid,
  arcPoint,
  arcRadius,
  bulgeForRadius,
  bulgeThrough,
  profileBounds,
  sampleProfile,
  shapeToProfile,
  transformProfile,
} from './profile';

const close = (a: number[], b: number[]) => a.forEach((x, i) => expect(x).toBeCloseTo(b[i], 6));

describe('arcs', () => {
  it('a half circle bulging right of travel', () => {
    // From (0,0) to (2,0), right of travel is -v.
    close(arcMid([0, 0], [2, 0], 1), [1, -1]);
    close(arcPoint([0, 0], [2, 0], 1, 0.5), [1, -1]);
    close(arcPoint([0, 0], [2, 0], 1, 1), [2, 0]);
    expect(arcRadius([0, 0], [2, 0], 1)).toBeCloseTo(1);
  });

  it('a negative bulge bows left', () => {
    close(arcMid([0, 0], [2, 0], -1), [1, 1]);
    close(arcPoint([0, 0], [2, 0], -1, 0.5), [1, 1]);
  });

  it('finds the bulge through a third point', () => {
    expect(bulgeThrough([0, 0], [2, 0], [1, -1])).toBeCloseTo(1);
    expect(bulgeThrough([0, 0], [2, 0], [1, 1])).toBeCloseTo(-1);
    // A shallow arc: sagitta 0.5 on a chord of 2 -> bulge 0.5.
    expect(bulgeThrough([0, 0], [2, 0], [1, -0.5])).toBeCloseTo(0.5);
    // Any point on the same circle gives the same arc.
    const b = bulgeThrough([0, 0], [2, 0], [1 + Math.cos(-1.2), Math.sin(-1.2)]);
    expect(b).toBeCloseTo(1);
    expect(bulgeThrough([0, 0], [2, 0], [5, 0])).toBe(0);
  });

  it('a major arc through a far point', () => {
    // Circle radius 1 centered (1, -0.5)... use a point beyond the half circle.
    const b = bulgeThrough([0, 0], [1, 0], [0.5, -1.5]);
    expect(Math.abs(b)).toBeGreaterThan(1);
    close(arcMid([0, 0], [1, 0], b), [0.5, -1.5]);
  });

  it('converts radius to bulge and back', () => {
    const b = bulgeForRadius([0, 0], [10, 0], 8, 1);
    expect(arcRadius([0, 0], [10, 0], b)).toBeCloseTo(8);
    expect(b).toBeGreaterThan(0);
    expect(bulgeForRadius([0, 0], [10, 0], 2, -1)).toBeCloseTo(-1); // too small -> half circle
  });
});

describe('shapes as outlines', () => {
  it('a rounded rectangle has 8 points and the right bounds', () => {
    const p = shapeToProfile({ kind: 'rect', u: 10, v: 20, w: 100, h: 50, r: 10 });
    expect(p).toHaveLength(8);
    const b = profileBounds(p);
    close(b.min, [10, 20]);
    close(b.max, [110, 70]);
    // The corner arcs bow outward: the arc midpoint at the bottom-right corner.
    const mid = arcMid([p[1].u, p[1].v], [p[2].u, p[2].v], p[1].bulge!);
    close(mid, [100 + 10 * Math.SQRT1_2, 30 - 10 * Math.SQRT1_2]);
  });

  it('a circle is two half arcs with round bounds', () => {
    const p = shapeToProfile({ kind: 'circle', u: 50, v: 50, d: 20 });
    const b = profileBounds(p);
    close(b.min, [40, 40]);
    close(b.max, [60, 60]);
  });

  it('samples a closed outline back to its start', () => {
    const pts = sampleProfile(shapeToProfile({ kind: 'rect', u: 0, v: 0, w: 1, h: 1 }));
    expect(pts).toHaveLength(5);
    expect(pts[4]).toEqual([0, 0]);
  });

  it('swapping axes mirrors arcs', () => {
    const t = transformProfile([{ u: 0, v: 0, bulge: 0.5 }, { u: 2, v: 0 }], 1, 2, true);
    expect(t).toEqual([{ u: 2, v: 1, bulge: -0.5 }, { u: 2, v: 3 }]);
  });
});
