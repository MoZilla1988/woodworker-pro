// Sheet metal, following "SolidWorks for Sheetmetal" (Mark Eilers): a 6 inch
// square 14 gauge plate, edge flanges with Material Outside and Material
// Inside, a miter flange, a hem, a sketched bend, a jog, unfold-cut-fold and
// the flat pattern.
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPart, type BuiltPart } from './build';
import { newPart, newProject, type Feature, type PartDoc, type SheetMetalParams, type SketchFeature } from './doc';
import { bendAllowance, flangeSetback, flangeStraight, flatPattern, GAUGE_TABLES, jogMiddle, panelFrames } from './sheetmetal';
import { addCenterRectangle, addCircle, addLine, emptySketch, ORIGIN } from './sketch/edit';
import { loadTestKernel } from './testKernel';
import { bendAtFace } from './sheetbuild';
import { kernel } from './kernel';

beforeAll(loadTestKernel, 60_000);

const IN = 25.4;
const T14 = 0.0747 * IN;
const R = 0.125 * IN;
const PARAMS: SheetMetalParams = { thickness: T14, radius: R, allowance: 'kfactor', k: 0.5, relief: 'rectangular', reliefRatio: 0.5 };

const push = (p: PartDoc, ...f: Feature[]): PartDoc => ({ ...p, features: [...p.features, ...f] });

function plate(size = 6 * IN): PartDoc {
  let p = newPart(newProject(), 'sheet');
  let sk = emptySketch('sk1', 'Sketch1', { kind: 'std', which: 'front' });
  [sk] = addCenterRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x: size / 2, y: size / 2 });
  p = push(p, { type: 'sheetMetal', id: 'sm', name: 'Sheet-Metal1', params: PARAMS }, sk, { type: 'baseFlange', id: 'bf', name: 'Base-Flange1', sketchId: 'sk1', depth: 10, end: 'blind' });
  return p;
}

const ok = (b: BuiltPart) => expect(b.errors).toEqual({});
const size = (b: BuiltPart) => b.bbox!.max.map((v, i) => v - b.bbox!.min[i]);

/** The top (z = T) edge of the plate along a side: +x, -x, +y or -y. */
function topEdge(b: BuiltPart, side: 'x+' | 'x-' | 'y+' | 'y-') {
  const h = 3 * IN;
  return b.edges.find((e) => {
    const { a, b: c } = e.sig;
    if (e.sig.kind !== 'line' || Math.abs(a[2] - T14) > 1e-6 || Math.abs(c[2] - T14) > 1e-6) return false;
    if (side[0] === 'x') return Math.abs(a[0] - (side[1] === '+' ? h : -h)) < 1e-6 && Math.abs(c[0] - a[0]) < 1e-6;
    return Math.abs(a[1] - (side[1] === '+' ? h : -h)) < 1e-6 && Math.abs(c[1] - a[1]) < 1e-6;
  })!.sig;
}

describe('sheet metal numbers', () => {
  it('works out bend allowance, setbacks and flange lengths', () => {
    expect(bendAllowance(90, 3, 2, { allowance: 'kfactor', k: 0.5 })).toBeCloseTo((Math.PI / 2) * 4, 9);
    expect(bendAllowance(90, 3, 2, { allowance: 'allowance', k: 0.5, allowanceValue: 5 })).toBeCloseTo(5, 9);
    // BA = 2 (R + T) tan(45) - BD
    expect(bendAllowance(90, 3, 2, { allowance: 'deduction', k: 0.5, allowanceValue: 4 })).toBeCloseTo(6, 9);
    expect(flangeSetback('materialInside', 90, 3, 2)).toBeCloseTo(5, 9);
    expect(flangeSetback('materialOutside', 90, 3, 2)).toBeCloseTo(3, 9);
    expect(flangeSetback('bendOutside', 90, 3, 2)).toBe(0);
    expect(flangeStraight(50, 'outer', 90, 3, 2)).toBeCloseTo(45, 9);
    expect(flangeStraight(50, 'inner', 90, 3, 2)).toBeCloseTo(47, 9);
    expect(GAUGE_TABLES[0].rows.find((r) => r.gauge === '14 Gauge')!.thickness).toBeCloseTo(T14, 3);
  });
});

describe('sheet metal parts', () => {
  it('makes a 6 inch base flange from a closed sketch', () => {
    const b = buildPart(plate());
    ok(b);
    expect(b.sheet).toBeTruthy();
    expect(size(b)[0]).toBeCloseTo(6 * IN, 4);
    expect(size(b)[2]).toBeCloseTo(T14, 6);
  });

  it('adds edge flanges: Material Outside grows the part by the thickness, Material Inside does not', () => {
    let p = plate();
    const b0 = buildPart(p);
    p = push(p, { type: 'edgeFlange', id: 'ef1', name: 'Edge-Flange1', edges: [topEdge(b0, 'x+')], angle: 90, length: 2.5 * IN, lengthRef: 'outer', position: 'materialOutside', gap: 0.5 });
    const b1 = buildPart(p);
    ok(b1);
    expect(size(b1)[0]).toBeCloseTo(6 * IN + T14, 4);
    expect(size(b1)[2]).toBeCloseTo(2.5 * IN, 4);
    p = push(p, { type: 'edgeFlange', id: 'ef2', name: 'Edge-Flange2', edges: [topEdge(b1, 'y+')], angle: 90, length: 2.5 * IN, lengthRef: 'outer', position: 'materialInside', gap: 0.5 });
    const b2 = buildPart(p);
    ok(b2);
    expect(size(b2)[1]).toBeCloseTo(6 * IN, 4);
    // Flat pattern: 6 - R + BA + (2.5 - (R + T)) along x.
    const fp = flatPattern(b2.sheet!);
    const ba = bendAllowance(90, R, T14, PARAMS);
    const along = 6 * IN - R + ba + 2.5 * IN - (R + T14);
    const bb = fp.shape!.boundingBox.bounds;
    const dims = [bb[1][0] - bb[0][0], bb[1][1] - bb[0][1]].sort((a, c) => c - a);
    expect(dims[0]).toBeCloseTo(Math.max(along, 6 * IN - (R + T14) + ba + 2.5 * IN - (R + T14)), 3);
    expect(fp.bendLines).toHaveLength(2);
    // K = 0.5: the flat pattern holds exactly as much metal as the folded part.
    expect(flatVolume(b2)).toBeCloseTo(b2.volume, 0);
  });

  it('flanges two edges at once with a mitred corner and a gap', () => {
    let p = plate();
    const b0 = buildPart(p);
    p = push(p, { type: 'edgeFlange', id: 'ef1', name: 'Edge-Flange1', edges: [topEdge(b0, 'x+'), topEdge(b0, 'y+')], angle: 90, length: 1 * IN, lengthRef: 'outer', position: 'materialInside', gap: 0.5 });
    const b = buildPart(p);
    ok(b);
    expect(size(b)[0]).toBeCloseTo(6 * IN, 3);
    expect(size(b)[1]).toBeCloseTo(6 * IN, 3);
    expect(flatVolume(b)).toBeCloseTo(b.volume, 0);
  });

  it('bends a channel from an open sketch of lines', () => {
    let p = newPart(newProject(), 'channel');
    let sk = emptySketch('sk1', 'Sketch1', { kind: 'std', which: 'front' }) as SketchFeature;
    const end = (id: string) => (sk.entities.find((e) => e.id === id) as { b: string }).b;
    let l: string;
    [sk, l] = addLine(sk, { x: 0, y: 40 }, { x: 0, y: 0 });
    [sk, l] = addLine(sk, { x: 0, y: 0, id: end(l) }, { x: 60, y: 0 });
    [sk] = addLine(sk, { x: 60, y: 0, id: end(l) }, { x: 60, y: 40 });
    p = push(p, { type: 'sheetMetal', id: 'sm', name: 'Sheet-Metal1', params: { ...PARAMS, thickness: 2, radius: 2 } }, sk, { type: 'baseFlange', id: 'bf', name: 'Base-Flange1', sketchId: 'sk1', depth: 100, end: 'blind' });
    const b = buildPart(p);
    ok(b);
    const s = size(b);
    // The sketch is the outside of the channel; Reverse Direction puts the metal outside it.
    expect(s[0]).toBeCloseTo(60, 3);
    expect(s[1]).toBeCloseTo(40, 3);
    expect(s[2]).toBeCloseTo(100, 3);
    expect(b.sheet!.bends).toHaveLength(2);
    expect(flatVolume(b)).toBeCloseTo(b.volume, 0);
    const rev = buildPart({ ...p, features: p.features.map((f) => (f.type === 'baseFlange' ? { ...f, reverse: true } : f)) });
    ok(rev);
    expect(size(rev)[0]).toBeCloseTo(64, 3);
    expect(size(rev)[1]).toBeCloseTo(42, 3);
  });

  it('hems an edge (closed and rolled)', () => {
    let p = plate();
    const b0 = buildPart(p);
    p = push(p, { type: 'hem', id: 'h1', name: 'Hem1', edges: [topEdge(b0, 'x-')], kind: 'closed', length: 0.5 * IN, gap: 1, angle: 270, radius: R, position: 'materialInside' });
    let b = buildPart(p);
    ok(b);
    expect(size(b)[2]).toBeCloseTo(2 * T14, 3);
    expect(size(b)[0]).toBeCloseTo(6 * IN, 3);
    const p2 = push(plate(), { type: 'hem', id: 'h1', name: 'Hem1', edges: [topEdge(b0, 'x-')], kind: 'rolled', length: 0, gap: 1, angle: 270, radius: R, position: 'bendOutside' });
    b = buildPart(p2);
    ok(b);
    expect(b.sheet!.bends).toHaveLength(1);
  });

  it('makes a miter flange from a profile at the end of an edge', () => {
    let p = plate();
    const b0 = buildPart(p);
    const e = topEdge(b0, 'x+');
    // Profile on a plane across the edge at its end: up 0.5 inch, sketched on the Right plane moved to the edge end.
    const end = e.a[1] < e.b[1] ? e.a : e.b;
    p = push(p, { type: 'plane', id: 'pl', name: 'Plane1', base: { kind: 'std', which: 'top' }, offset: -end[1] });
    let sk = emptySketch('skm', 'Sketch2', { kind: 'plane', featureId: 'pl' }) as SketchFeature;
    // Top plane frame: x = +X, y = -Z. Start at the top edge corner and go up (+Z = -y).
    [sk] = addLine(sk, { x: end[0], y: -T14, id: 'm0' }, { x: end[0], y: -(T14 + 0.5 * IN), id: 'm1' });
    p = push(p, sk, { type: 'miterFlange', id: 'mf', name: 'Miter Flange1', sketchId: 'skm', edges: [e], position: 'materialInside', gap: 0.5 });
    const b = buildPart(p);
    ok(b);
    expect(size(b)[0]).toBeCloseTo(6 * IN, 3);
    expect(size(b)[2]).toBeCloseTo(0.5 * IN + T14, 2);
  });

  it('keeps the flat pattern the same size across a sketched bend', () => {
    let p = plate();
    let sk = emptySketch('skb', 'Sketch2', { kind: 'face', sig: { kind: 'plane', p: [0, 0, T14], n: [0, 0, 1] } }) as SketchFeature;
    [sk] = addLine(sk, { x: -100, y: 1 * IN }, { x: 100, y: 1 * IN });
    p = push(p, sk, { type: 'sketchedBend', id: 'sb', name: 'SketchedBend1', sketchId: 'skb', fixed: { kind: 'plane', p: [0, -IN, T14], n: [0, 0, 1] }, position: 'centerline', angle: 90 });
    const b = buildPart(p);
    ok(b);
    expect(size(b)[2]).toBeGreaterThan(IN);
    const fp = flatPattern(b.sheet!);
    expect(fp.size.length).toBeCloseTo(6 * IN, 3);
    expect(fp.size.width).toBeCloseTo(6 * IN, 3);
    // The fixed side did not move.
    expect(b.bbox!.min[1]).toBeCloseTo(-3 * IN, 3);
  });

  it('jogs a plate up by an offset', () => {
    let p = plate();
    let sk = emptySketch('skj', 'Sketch2', { kind: 'face', sig: { kind: 'plane', p: [0, 0, T14], n: [0, 0, 1] } }) as SketchFeature;
    [sk] = addLine(sk, { x: -100, y: 1 * IN }, { x: 100, y: 1 * IN });
    p = push(p, sk, { type: 'jog', id: 'jg', name: 'Jog1', sketchId: 'skj', fixed: { kind: 'plane', p: [0, -IN, T14], n: [0, 0, 1] }, offset: 0.5 * IN, dimPos: 'outside', fixProjected: false, position: 'centerline', angle: 90 });
    const b = buildPart(p);
    ok(b);
    expect(size(b)[2]).toBeCloseTo(0.5 * IN + T14, 3);
    expect(jogMiddle(0.5 * IN, 'outside', 90, R, true, T14)).toBeGreaterThan(0);
    expect(flatVolume(b)).toBeCloseTo(b.volume, 0);
  });

  it('unfolds a bend, cuts across it, and folds it back; the flat pattern shows the cut', () => {
    let p = plate();
    const b0 = buildPart(p);
    p = push(p, { type: 'edgeFlange', id: 'ef1', name: 'Edge-Flange1', edges: [topEdge(b0, 'x+')], angle: 90, length: 2 * IN, lengthRef: 'outer', position: 'materialInside', gap: 0.5 });
    const b1 = buildPart(p);
    const bendFace = b1.faces.find((f) => f.sig.kind === 'cylinder')!;
    const bendId = bendAtFace(b1.sheet!, bendFace.sig)!;
    expect(bendId).toBeTruthy();
    p = push(p, { type: 'unfold', id: 'uf', name: 'Unfold1', fixed: { kind: 'plane', p: [0, 0, T14], n: [0, 0, 1] }, bends: [bendId] });
    const b2 = buildPart(p);
    ok(b2);
    expect(size(b2)[2]).toBeCloseTo(T14, 4);
    // A slot right across the flat bend.
    const xFlat = 3 * IN - (R + T14);
    let sk = emptySketch('skc', 'Sketch3', { kind: 'face', sig: { kind: 'plane', p: [0, 0, T14], n: [0, 0, 1] } }) as SketchFeature;
    [sk] = addCircle(sk, { x: xFlat + 3, y: 0 }, 6);
    p = push(p, sk, { type: 'extrude', id: 'cx', name: 'Cut-Extrude1', op: 'cut', sketchId: 'skc', end: 'blind', depth: 1, linkThickness: true, flip: false });
    p = push(p, { type: 'fold', id: 'fo', name: 'Fold1', fixed: null, bends: 'all' });
    const b3 = buildPart(p);
    ok(b3);
    expect(size(b3)[2]).toBeCloseTo(2 * IN, 3);
    expect(b3.volume).toBeLessThan(b1.volume - 50);
    // The hole is in the flat pattern, and the flat holds the same metal.
    expect(flatVolume(b3)).toBeCloseTo(b3.volume, -1);
    void panelFrames;
  });

  it('shows the flat pattern when Flat-Pattern is unsuppressed', () => {
    let p = plate();
    const b0 = buildPart(p);
    p = push(p, { type: 'edgeFlange', id: 'ef1', name: 'Edge-Flange1', edges: [topEdge(b0, 'x+')], angle: 90, length: 2 * IN, lengthRef: 'outer', position: 'materialInside', gap: 0.5 });
    p = push(p, { type: 'flatPattern', id: 'fp', name: 'Flat-Pattern1', fixed: null });
    const b = buildPart(p);
    ok(b);
    expect(size(b)[2]).toBeCloseTo(T14, 4);
  });

  it('breaks a corner of the plate', () => {
    let p = plate();
    const t = T14;
    p = push(p, { type: 'breakCorner', id: 'bc', name: 'Break-Corner1', edges: [{ kind: 'line', a: [3 * IN, 3 * IN, 0], b: [3 * IN, 3 * IN, t], m: [3 * IN, 3 * IN, t / 2] }], kind: 'chamfer', size: 10 });
    const b = buildPart(p);
    ok(b);
    expect(b.volume).toBeCloseTo((6 * IN) ** 2 * t - 50 * t, 0);
  });
});

function flatVolume(b: BuiltPart): number {
  return kernel().measureVolume(flatPattern(b.sheet!).shape!);
}
