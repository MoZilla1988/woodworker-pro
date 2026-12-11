import { describe, expect, it } from 'vitest';
import { addDim, addRectangle, emptySketch, ORIGIN } from './edit';
import { addPolygon, chamferCorner, filletCorner } from './corner';
import { sketchProfiles, loopPoints, polygonArea } from './profiles';
import { setDimension, solveSketch } from './solver';

const FRONT = { kind: 'std', which: 'front' } as const;

function rect(w: number, h: number) {
  let sk = emptySketch('s', 'Sketch1', FRONT);
  let ids: string[];
  [sk, ids] = addRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x: w, y: h });
  return { sk, ids };
}
const area = (sk: ReturnType<typeof rect>['sk']) => {
  const r = sketchProfiles(sk.points, sk.entities).regions;
  expect(r).toHaveLength(1);
  return Math.abs(polygonArea(loopPoints(r[0].outer)));
};

describe('Sketch Fillet', () => {
  it('rounds a rectangle corner with a tangent arc and a radius dimension', () => {
    const { sk } = rect(100, 60);
    const corner = sk.points.find((p) => p.x === 100 && p.y === 60)!;
    const f = filletCorner(sk, corner.id, 10)!;
    expect(f).not.toBeNull();
    expect(f.entities.filter((e) => e.type === 'arc')).toHaveLength(1);
    expect(f.dims).toHaveLength(1);
    expect(f.dims[0]).toMatchObject({ type: 'radius', value: 10 });
    expect(f.relations.filter((r) => r.type === 'tangent')).toHaveLength(2);
    // The corner point is gone (nothing used it) and the outline is still closed.
    expect(f.points.some((p) => p.id === corner.id)).toBe(false);
    expect(area(f)).toBeCloseTo(6000 - (100 - Math.PI * 25), 0);
    const solved = solveSketch(f);
    expect(solved.ok).toBe(true);
    const moved = solved.points.some((p) => {
      const q = f.points.find((x) => x.id === p.id)!;
      return Math.hypot(p.x - q.x, p.y - q.y) > 1e-6;
    });
    expect(moved).toBe(false);
  });

  it('keeps side lengths measured to the corner (virtual sharp), and the radius can be changed', () => {
    let { sk, ids } = rect(100, 60);
    let dw: string;
    [sk, dw] = addDim(sk, 'distance', [ids[0]]);
    [sk] = addDim(sk, 'distance', [ids[1]]);
    const corner = sk.points.find((p) => p.x === 100 && p.y === 0)!;
    let f = filletCorner(sk, corner.id, 10)!;
    expect(f.points.some((p) => p.id === corner.id)).toBe(true);
    expect(f.dims.find((d) => d.id === dw)!.items).toHaveLength(2);
    let res = solveSketch(f);
    expect(res.ok).toBe(true);
    f = { ...f, points: res.points, entities: res.entities };
    expect(area(f)).toBeCloseTo(6000 - (100 - Math.PI * 25), 0);
    // Width 100 -> 120 still means corner to corner.
    res = setDimension(f, dw, 120);
    expect(res.ok).toBe(true);
    const g = { ...f, points: res.points, entities: res.entities, dims: f.dims.map((d) => (d.id === dw ? { ...d, value: 120 } : d)) };
    expect(area(g)).toBeCloseTo(7200 - (100 - Math.PI * 25), 0);
    const rad = f.dims.find((d) => d.type === 'radius')!;
    res = setDimension(g, rad.id, 20);
    expect(res.ok).toBe(true);
    expect(area({ ...g, points: res.points, entities: res.entities })).toBeCloseTo(7200 - (400 - Math.PI * 100), -1);
  });

  it('refuses a radius that does not fit, or a point that is not a corner', () => {
    const { sk } = rect(100, 60);
    const corner = sk.points.find((p) => p.x === 100 && p.y === 60)!;
    expect(filletCorner(sk, corner.id, 60)).toBeNull();
    expect(filletCorner(sk, 'nope', 5)).toBeNull();
  });

  it('chamfers a corner', () => {
    const { sk } = rect(100, 60);
    const corner = sk.points.find((p) => p.x === 100 && p.y === 60)!;
    const c = chamferCorner(sk, corner.id, 10)!;
    expect(c.entities).toHaveLength(5);
    expect(area(c)).toBeCloseTo(6000 - 50, 6);
    expect(solveSketch(c).ok).toBe(true);
  });
});

describe('Polygon', () => {
  it('draws a hexagon around a construction circle that stays regular when solved', () => {
    for (const mode of ['inscribed', 'circumscribed'] as const) {
      const made = addPolygon(emptySketch('s', 'Sketch1', FRONT), { x: 0, y: 0, id: ORIGIN }, { x: 50, y: 0 }, 6, mode)!;
      const [sk, ids] = made;
      expect(ids).toHaveLength(7);
      expect(sk.entities.filter((e) => e.type === 'line')).toHaveLength(6);
      const circle = sk.entities.find((e) => e.type === 'circle')!;
      expect(circle.construction).toBe(true);
      expect(circle.type === 'circle' && circle.r).toBeCloseTo(mode === 'inscribed' ? 50 * Math.cos(Math.PI / 6) : 50, 6);
      expect(area(sk)).toBeCloseTo(((3 * Math.sqrt(3)) / 2) * 2500, 3);
      const res = solveSketch(sk);
      expect(res.ok).toBe(true);
      // Size it by the circle: the polygon follows and stays regular.
      let s2 = sk;
      let d: string;
      [s2, d] = addDim(s2, 'diameter', [circle.id]);
      const r2 = setDimension(s2, d, 80);
      expect(r2.ok).toBe(true);
      const g = { ...s2, points: r2.points, entities: r2.entities };
      const R = mode === 'inscribed' ? 40 / Math.cos(Math.PI / 6) : 40;
      expect(area(g)).toBeCloseTo(((3 * Math.sqrt(3)) / 2) * R * R, -1);
    }
  });
  it('clamps the number of sides to 3..40', () => {
    const [sk] = addPolygon(emptySketch('s', 'Sketch1', FRONT), { x: 10, y: 10 }, { x: 30, y: 10 }, 2)!;
    expect(sk.entities.filter((e) => e.type === 'line')).toHaveLength(3);
  });
});
