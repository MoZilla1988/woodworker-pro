import { describe, expect, it } from 'vitest';
import { emptySketch, addRectangle, addDim, addLine, addCircle, addRelation, addArc, addSlot, mirrorEntities, offsetEntities, ORIGIN, deleteItems } from './edit';
import { setDimension, solveSketch } from './solver';
import { sketchProfiles, loopPoints, polygonArea } from './profiles';
import type { SketchFeature } from '../doc';

const sk0 = () => emptySketch('s', 'Sketch1', { kind: 'std', which: 'front' });
const solved = (sk: SketchFeature): SketchFeature => {
  const r = solveSketch(sk);
  return { ...sk, points: r.points, entities: r.entities };
};
const pt = (sk: SketchFeature, id: string) => sk.points.find((p) => p.id === id)!;

describe('sketch solver', () => {
  it('a free rectangle is under defined with 4 degrees of freedom', () => {
    const [sk] = addRectangle(sk0(), { x: 10, y: 10 }, { x: 60, y: 40 });
    const r = solveSketch(sk);
    expect(r.ok).toBe(true);
    expect(r.status).toBe('under');
    expect(r.dof).toBe(4);
  });

  it('a rectangle from the origin with two dimensions is fully defined', () => {
    let [sk, ids] = addRectangle(sk0(), { x: 0, y: 0, id: ORIGIN }, { x: 60, y: 40 });
    let d1: string, d2: string;
    [sk, d1] = addDim(sk, 'distance', [ids[0]]);
    [sk, d2] = addDim(sk, 'distance', [ids[1]]);
    let r = solveSketch(sk);
    expect(r.status).toBe('fully');
    expect(r.free.size).toBe(0);
    r = setDimension(sk, d1, 100);
    sk = { ...sk, points: r.points, entities: r.entities, dims: sk.dims.map((d) => (d.id === d1 ? { ...d, value: 100 } : d)) };
    r = setDimension(sk, d2, 100);
    expect(r.ok).toBe(true);
    const xs = r.points.map((p) => p.x).sort((a, b) => a - b);
    const ys = r.points.map((p) => p.y).sort((a, b) => a - b);
    expect(xs[xs.length - 1]).toBeCloseTo(100, 6);
    expect(ys[ys.length - 1]).toBeCloseTo(100, 6);
    expect(xs[0]).toBeCloseTo(0, 6);
  });

  it('dimensioning both vertical sides of a rectangle is over defined', () => {
    let [sk, ids] = addRectangle(sk0(), { x: 0, y: 0, id: ORIGIN }, { x: 60, y: 35 });
    let d2: string;
    [sk] = addDim(sk, 'distance', [ids[1]]);
    [sk, d2] = addDim(sk, 'distance', [ids[3]]);
    const r = solveSketch(sk);
    expect(r.status).toBe('over');
    expect(r.redundant).toContain(d2);
  });

  it('dragging a corner keeps the rectangle square', () => {
    const [sk, ids] = addRectangle(sk0(), { x: 10, y: 10 }, { x: 60, y: 40 });
    const l0 = sk.entities.find((e) => e.id === ids[0])!;
    const corner = (l0 as { b: string }).b;
    const r = solveSketch(sk, { drag: [{ id: corner, x: 80, y: 5 }] });
    expect(r.ok).toBe(true);
    const s2 = { ...sk, points: r.points };
    expect(pt(s2, corner).x).toBeCloseTo(80, 3);
    expect(pt(s2, corner).y).toBeCloseTo(5, 3);
    // horizontal bottom, vertical right
    expect(pt(s2, (l0 as { a: string }).a).y).toBeCloseTo(5, 3);
  });

  it('tangent and equal relations hold', () => {
    let sk = sk0();
    let line: string, circ: string, c2: string;
    [sk, line] = addLine(sk, { x: 0, y: 0, id: ORIGIN }, { x: 100, y: 0 });
    [sk, circ] = addCircle(sk, { x: 40, y: 25 }, 20);
    [sk, c2] = addCircle(sk, { x: 80, y: 30 }, 12);
    sk = addRelation(sk, 'tangent', [line, circ]);
    sk = addRelation(sk, 'equal', [circ, c2]);
    const r = solveSketch(sk);
    expect(r.ok).toBe(true);
    const e1 = r.entities.find((e) => e.id === circ) as { r: number; c: string };
    const e2 = r.entities.find((e) => e.id === c2) as { r: number };
    const cy = r.points.find((p) => p.id === e1.c)!.y;
    expect(Math.abs(cy)).toBeCloseTo(e1.r, 5);
    expect(e1.r).toBeCloseTo(e2.r, 5);
  });

  it('point to line distance (lip offset from an edge) drives the sketch', () => {
    // A fixed outer edge and an inner line 2 mm from it, as in the lid lesson.
    let sk = sk0();
    let edge: string, inner: string, d: string;
    [sk, edge] = addLine(sk, { x: 0, y: 100 }, { x: 100, y: 100 });
    sk = addRelation(sk, 'fix', [edge]);
    [sk, inner] = addLine(sk, { x: 10, y: 90 }, { x: 90, y: 90 });
    [sk, d] = addDim(sk, 'distance', [inner, edge]);
    const r = setDimension(sk, d, 2);
    expect(r.ok).toBe(true);
    const il = r.entities.find((e) => e.id === inner) as { a: string };
    expect(r.points.find((p) => p.id === il.a)!.y).toBeCloseTo(98, 5);
  });
});

describe('profiles', () => {
  it('finds a rectangle with a circular hole', () => {
    let [sk] = addRectangle(sk0(), { x: 0, y: 0 }, { x: 100, y: 60 });
    [sk] = addCircle(sk, { x: 50, y: 30 }, 10);
    const p = sketchProfiles(sk.points, sk.entities);
    expect(p.regions).toHaveLength(1);
    expect(p.regions[0].holes).toHaveLength(1);
    expect(Math.abs(polygonArea(loopPoints(p.regions[0].outer)))).toBeCloseTo(6000, 6);
  });

  it('leaves construction lines out and reports open chains', () => {
    let sk = sk0();
    [sk] = addLine(sk, { x: 0, y: 0 }, { x: 0, y: 50 }, { construction: true });
    let l1: string;
    [sk, l1] = addLine(sk, { x: 10, y: 0 }, { x: 60, y: 0 });
    const end = (sk.entities.find((e) => e.id === l1) as { b: string }).b;
    [sk] = addLine(sk, { x: 60, y: 0, id: end }, { x: 60, y: 40 });
    const p = sketchProfiles(sk.points, sk.entities);
    expect(p.regions).toHaveLength(0);
    expect(p.open).toHaveLength(1);
    expect(p.open[0].segs).toHaveLength(2);
  });

  it('four separate lines whose ends lie on each other are one closed outline', () => {
    // Drawn one by one without sharing points, as after a Coincident relation or an import.
    let sk = sk0();
    const c = [
      [0, 0],
      [80, 0],
      [80, 50],
      [0, 50],
    ];
    for (let i = 0; i < 4; i++) [sk] = addLine(sk, { x: c[i][0], y: c[i][1] }, { x: c[(i + 1) % 4][0], y: c[(i + 1) % 4][1] }, { infer: false });
    expect(new Set(sk.entities.flatMap((e) => (e.type === 'line' ? [e.a, e.b] : []))).size).toBe(8);
    const p = sketchProfiles(sk.points, sk.entities);
    expect(p.open).toHaveLength(0);
    expect(p.regions).toHaveLength(1);
    expect(Math.abs(polygonArea(loopPoints(p.regions[0].outer)))).toBeCloseTo(4000, 6);
  });

  it('two points made coincident close the outline once solved', () => {
    let sk = sk0();
    let a: string, b: string;
    [sk, a] = addLine(sk, { x: 0, y: 0 }, { x: 80, y: 0 }, { infer: false });
    [sk] = addLine(sk, { x: 80, y: 0, id: (sk.entities.find((e) => e.id === a) as { b: string }).b }, { x: 40, y: 60 }, { infer: false });
    const top = (sk.entities[sk.entities.length - 1] as { b: string }).b;
    [sk, b] = addLine(sk, { x: 0, y: 0, id: (sk.entities.find((e) => e.id === a) as { a: string }).a }, { x: 30, y: 50 }, { infer: false });
    const loose = (sk.entities.find((e) => e.id === b) as { b: string }).b;
    expect(sketchProfiles(sk.points, sk.entities).regions).toHaveLength(0);
    sk = addRelation(sk, 'coincident', [top, loose]);
    const s = solved(sk);
    expect(sketchProfiles(s.points, s.entities).regions).toHaveLength(1);
  });

  it('a slot is one closed outline and solves', () => {
    const [sk] = addSlot(sk0(), { x: 0, y: 0 }, { x: 50, y: 0 }, 20);
    const s = solved(sk);
    const p = sketchProfiles(s.points, s.entities);
    expect(p.regions).toHaveLength(1);
    expect(Math.abs(polygonArea(loopPoints(p.regions[0].outer)))).toBeCloseTo(50 * 20 + Math.PI * 100, -1);
  });

  it('mirrors and offsets', () => {
    let sk = sk0();
    let cl: string, c: string;
    [sk, cl] = addLine(sk, { x: 0, y: -50, id: undefined }, { x: 0, y: 50 }, { construction: true });
    [sk, c] = addCircle(sk, { x: -30, y: 10 }, 8);
    sk = addRelation(sk, 'fix', [cl]);
    sk = mirrorEntities(sk, [c], cl);
    expect(sk.entities.filter((e) => e.type === 'circle')).toHaveLength(2);
    const r = solveSketch(sk, { drag: [{ id: (sk.entities.find((e) => e.id === c) as { c: string }).c, x: -40, y: 20 }] });
    const centres = r.entities.filter((e) => e.type === 'circle').map((e) => r.points.find((p) => p.id === (e as { c: string }).c)!);
    expect(centres[0].x).toBeCloseTo(-centres[1].x, 3);
    expect(centres[0].y).toBeCloseTo(centres[1].y, 3);

    let [rect, ids] = addRectangle(sk0(), { x: 0, y: 0 }, { x: 100, y: 60 });
    rect = offsetEntities(rect, [ids[0]], 5);
    const p = sketchProfiles(rect.points, rect.entities);
    const areas = [p.regions[0].outer, ...p.regions[0].holes].map((l) => Math.abs(polygonArea(loopPoints(l)))).sort((a, b) => a - b);
    expect(areas[0]).toBeCloseTo(6000, 3);
    expect(areas[1]).toBeCloseTo(110 * 70, 3);
  });

  it('offsets a picked line toward the side that was clicked', () => {
    const [rect, ids] = addRectangle(sk0(), { x: 0, y: 0 }, { x: 100, y: 60 });
    const added = (next: typeof rect) => next.entities.filter((e) => !rect.entities.includes(e));
    const ys = (next: typeof rect) => added(next).flatMap((e) => (e.type === 'line' ? [e.a, e.b] : [])).map((id) => next.points.find((q) => q.id === id)!.y);
    // The bottom line alone, clicked above it: one new line 10 up, the same length.
    const up = offsetEntities(rect, [ids[0]], 10, { chain: false, toward: [50, 30] });
    expect(added(up)).toHaveLength(1);
    expect(ys(up)).toEqual([10, 10]);
    // Clicked below it, and Reverse from above: 10 down.
    expect(ys(offsetEntities(rect, [ids[0]], 10, { chain: false, toward: [50, -30] }))).toEqual([-10, -10]);
    expect(ys(offsetEntities(rect, [ids[0]], -10, { chain: false, toward: [50, 30] }))).toEqual([-10, -10]);
    // Two opposite sides, clicked between them: both copies come inward.
    const both = offsetEntities(rect, [ids[0], ids[2]], 10, { chain: false, toward: [50, 30] });
    expect(ys(both).sort((a, b) => a - b)).toEqual([10, 10, 50, 50]);
    // Select chain: the whole rectangle, kept closed, inside when clicked inside and outside when clicked outside.
    const area = (next: typeof rect) => {
      const p = sketchProfiles(next.points, next.entities);
      return [p.regions[0].outer, ...p.regions[0].holes].map((l) => Math.abs(polygonArea(loopPoints(l)))).sort((a, b) => a - b);
    };
    expect(area(offsetEntities(rect, [ids[0]], 10, { chain: true, toward: [50, 30] }))[0]).toBeCloseTo(80 * 40, 3);
    expect(area(offsetEntities(rect, [ids[0]], 10, { chain: true, toward: [150, 30] }))[1]).toBeCloseTo(120 * 80, 3);
    // A construction line is in no outline, but can still be offset.
    const [withCl, cl] = addLine(sk0(), { x: 0, y: 0 }, { x: 0, y: 50 }, { construction: true });
    expect(offsetEntities(withCl, [cl], 5, { toward: [20, 10] }).entities).toHaveLength(2);
    expect(deleteItems(rect, [ids[0]]).entities.length).toBe(rect.entities.length - 1);
  });

  it('arcs chain with lines', () => {
    let sk = sk0();
    let l: string;
    [sk, l] = addLine(sk, { x: 0, y: 0 }, { x: 50, y: 0 });
    const L = sk.entities.find((e) => e.id === l) as { a: string; b: string };
    [sk] = addArc(sk, { x: 25, y: 0 }, { x: 0, y: 0, id: L.b }, { x: 0, y: 0, id: L.a });
    const s = solved(sk);
    const p = sketchProfiles(s.points, s.entities);
    expect(p.regions).toHaveLength(1);
    expect(Math.abs(polygonArea(loopPoints(p.regions[0].outer)))).toBeCloseTo((Math.PI * 625) / 2, -1);
  });
});
