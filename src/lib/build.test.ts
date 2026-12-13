// Builds real solids with the OpenCascade kernel in Node, following the
// SolidWorks introduction's step-by-step lesson (box, lid) and its part chapter.
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPart } from './build';
import { featureName, newPart, newProject, partDimensions, setPartDimension, type Feature, type PartDoc, type SketchFeature } from './doc';
import { addCircle, addDim, addLine, addPoint, addRectangle, emptySketch, ORIGIN } from './sketch/edit';
import { setDimension } from './sketch/solver';
import { loadTestKernel } from './testKernel';

beforeAll(loadTestKernel, 60_000);

const part = (): PartDoc => newPart(newProject(), 'box');
const push = (p: PartDoc, f: Feature): PartDoc => ({ ...p, features: [...p.features, f] });

/** A w x h rectangle from the origin, fully dimensioned. */
function rectSketch(p: PartDoc, plane: SketchFeature['plane'], w: number, h: number, at: [number, number] = [0, 0]): SketchFeature {
  let sk = emptySketch(`sk${p.features.length}`, featureName(p, 'sketch'), plane);
  let ids: string[];
  const origin = at[0] === 0 && at[1] === 0;
  [sk, ids] = addRectangle(sk, { x: at[0], y: at[1], id: origin ? ORIGIN : undefined }, { x: at[0] + w * 0.7, y: at[1] + h * 0.6 });
  for (const [line, value] of [
    [ids[0], w],
    [ids[1], h],
  ] as const) {
    let d: string;
    [sk, d] = addDim(sk, 'distance', [line]);
    const r = setDimension(sk, d, value);
    sk = { ...sk, points: r.points, entities: r.entities, dims: sk.dims.map((x) => (x.id === d ? { ...x, value } : x)) };
  }
  return sk;
}

function box(): PartDoc {
  let p = part();
  const sk = rectSketch(p, { kind: 'std', which: 'front' }, 100, 100);
  p = push(p, sk);
  p = push(p, { type: 'extrude', id: 'ex1', name: featureName(p, 'extrude', 'boss'), op: 'boss', sketchId: sk.id, end: 'blind', depth: 100 });
  return p;
}

describe('buildPart', () => {
  it('extrudes a dimensioned rectangle into a 100 mm cube', () => {
    const b = buildPart(box());
    expect(b.errors).toEqual({});
    expect(b.volume).toBeCloseTo(1e6, 0);
    expect(b.faces).toHaveLength(6);
    expect(b.edges).toHaveLength(12);
    expect(b.vertices).toHaveLength(8);
    expect(b.bbox).toEqual({ min: [0, 0, 0], max: [100, 100, 100] });
    expect(b.faces.every((f) => f.sig.kind === 'plane')).toBe(true);
  });

  it('shells the box 5 mm with the front face removed (lesson: creating a hollow model)', () => {
    let p = box();
    const front = buildPart(p).faces.find((f) => f.sig.n[2] > 0.99)!;
    p = push(p, { type: 'shell', id: 'sh', name: 'Shell1', thickness: 5, faces: [front.sig] });
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.volume).toBeCloseTo(1e6 - 90 * 90 * 95, 0);
    expect(b.bbox!.max).toEqual([100, 100, 100]);
  });

  it('shell with no face chosen keeps the outside and hollows the inside (what the preview shows before a face is clicked)', () => {
    const p = push(box(), { type: 'shell', id: 'sh', name: 'Shell1', thickness: 5, faces: [] });
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.bbox).toEqual({ min: [0, 0, 0], max: [100, 100, 100] });
    expect(b.volume).toBeCloseTo(1e6 - 90 * 90 * 90, 0);
  });

  it('makes the lid with a lip sketched on its face, dimensioned 2 mm from the edges', () => {
    let p = part();
    const sk = rectSketch(p, { kind: 'std', which: 'front' }, 100, 100);
    p = push(p, sk);
    p = push(p, { type: 'extrude', id: 'ex1', name: 'Boss-Extrude1', op: 'boss', sketchId: sk.id, end: 'blind', depth: 10 });
    const front = buildPart(p).faces.find((f) => f.sig.n[2] > 0.99)!;
    const lip = rectSketch(p, { kind: 'face', sig: front.sig }, 96, 96, [2, 2]);
    p = push(p, lip);
    p = push(p, { type: 'extrude', id: 'ex2', name: 'Boss-Extrude2', op: 'boss', sketchId: lip.id, end: 'blind', depth: 5 });
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.volume).toBeCloseTo(100 * 100 * 10 + 96 * 96 * 5, 0);
    expect(b.bbox!.max[2]).toBeCloseTo(15, 6);
    // The lip follows the face when the base gets thicker.
    const thicker = buildPart(setPartDimension(p, 'D1@Boss-Extrude1', 20));
    expect(thicker.bbox!.max[2]).toBeCloseTo(25, 6);
    expect(partDimensions(p).map((d) => d.key)).toContain('D1@Sketch2');
  });

  it('cuts a hole through, fillets and chamfers edges', () => {
    let p = box();
    const top = buildPart(p).faces.find((f) => f.sig.n[1] > 0.99)!;
    let sk = emptySketch('skc', 'Sketch2', { kind: 'face', sig: top.sig });
    [sk] = addCircle(sk, { x: 50, y: -50 }, 20);
    p = push(p, sk);
    p = push(p, { type: 'extrude', id: 'cut', name: 'Cut-Extrude1', op: 'cut', sketchId: 'skc', end: 'throughAll', depth: 10 });
    let b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.volume).toBeCloseTo(1e6 - Math.PI * 400 * 100, -1);
    const cyl = b.faces.find((f) => f.sig.kind === 'cylinder')!;
    expect(cyl.sig.r).toBeCloseTo(20, 4);
    expect(Math.abs(cyl.sig.n[1])).toBeCloseTo(1, 6);
    const edge = b.edges.find((e) => e.sig.kind === 'line' && e.sig.a[1] === 100 && e.sig.b[1] === 100 && e.sig.a[2] === 100 && e.sig.b[2] === 100)!;
    p = push(p, { type: 'fillet', id: 'fi', name: 'Fillet1', radius: 5, edges: [edge.sig] });
    b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.faces.filter((f) => f.sig.kind === 'cylinder')).toHaveLength(2);
    const e2 = b.edges.find((e) => e.sig.kind === 'line' && e.sig.a[1] === 0 && e.sig.b[1] === 0 && e.sig.a[2] === 0 && e.sig.b[2] === 0)!;
    p = push(p, { type: 'chamfer', id: 'ch', name: 'Chamfer1', distance: 4, edges: [e2.sig] });
    const before = b.volume;
    b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.volume).toBeCloseTo(before - (4 * 4 * 100) / 2, 0);
  });

  it('chamfers the end of a bore 2 x 30 degrees (Angle-Distance), measured on the flat end face', () => {
    let p = box();
    const top = buildPart(p).faces.find((f) => f.sig.n[1] > 0.99)!;
    let sk = emptySketch('skc', 'Sketch2', { kind: 'face', sig: top.sig });
    [sk] = addCircle(sk, { x: 50, y: -50 }, 20);
    p = push(p, sk);
    p = push(p, { type: 'extrude', id: 'cut', name: 'Cut-Extrude1', op: 'cut', sketchId: 'skc', end: 'throughAll', depth: 10 });
    const plain = buildPart(p);
    const rim = plain.edges.find((e) => e.circle && Math.abs(e.circle.r - 20) < 1e-6 && Math.abs(e.circle.c[1] - top.sig.p[1]) < 1e-6)!;
    // What a bevel takes away: a cone frustum less the bore inside it.
    const bevel = (radial: number, axial: number) => (Math.PI * axial * ((20 + radial) ** 2 + (20 + radial) * 20 + 400)) / 3 - Math.PI * 400 * axial;
    const short = 2 * Math.tan(Math.PI / 6);
    const b = buildPart(push(p, { type: 'chamfer', id: 'ch', name: 'Chamfer1', distance: 2, angle: 30, edges: [rim.sig] }));
    expect(b.errors).toEqual({});
    expect(plain.volume - b.volume).toBeCloseTo(bevel(2, short), 2);
    const f = buildPart(push(p, { type: 'chamfer', id: 'ch', name: 'Chamfer1', distance: 2, angle: 30, flip: true, edges: [rim.sig] }));
    expect(f.errors).toEqual({});
    expect(plain.volume - f.volume).toBeCloseTo(bevel(short, 2), 2);
    // Exact centre of mass comes from the kernel.
    expect(plain.centre?.[0]).toBeCloseTo(50, 6);
  });

  it('extrudes a ring from two concentric circles, and cuts a ring groove', () => {
    let p = part();
    let sk = emptySketch('ring', 'Sketch1', { kind: 'std', which: 'front' });
    let c: string;
    [sk, c] = addCircle(sk, { x: 0, y: 0, id: ORIGIN }, 30);
    void c;
    [sk] = addCircle(sk, { x: 0, y: 0, id: ORIGIN }, 20);
    p = push(p, sk);
    p = push(p, { type: 'extrude', id: 'ex', name: 'Boss-Extrude1', op: 'boss', sketchId: 'ring', end: 'blind', depth: 10 });
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.volume).toBeCloseTo(Math.PI * (900 - 400) * 10, 3);
    // A ring cut into a solid bar leaves the middle standing.
    let q = part();
    let bar = emptySketch('bar', 'Sketch1', { kind: 'std', which: 'front' });
    [bar] = addCircle(bar, { x: 0, y: 0, id: ORIGIN }, 30);
    q = push(q, bar);
    q = push(q, { type: 'extrude', id: 'ex', name: 'Boss-Extrude1', op: 'boss', sketchId: 'bar', end: 'blind', depth: 50 });
    q = push(q, { ...sk, id: 'groove', name: 'Sketch2', entities: sk.entities.map((e, i) => (e.type === 'circle' ? { ...e, r: i === 0 ? 30 : 20 } : e)) });
    q = push(q, { type: 'extrude', id: 'cut', name: 'Cut-Extrude1', op: 'cut', sketchId: 'groove', end: 'blind', depth: 10, flip: true });
    const g = buildPart(q);
    expect(g.errors).toEqual({});
    expect(g.volume).toBeCloseTo(Math.PI * 900 * 50 - Math.PI * (900 - 400) * 10, 3);
  });

  it('revolves a profile about a centerline', () => {
    let p = part();
    let sk = emptySketch('sk', 'Sketch1', { kind: 'std', which: 'front' });
    let axis: string;
    [sk, axis] = addLine(sk, { x: 0, y: 0, id: ORIGIN }, { x: 0, y: 50 }, { construction: true });
    [sk] = addRectangle(sk, { x: 10, y: 0 }, { x: 20, y: 30 });
    p = push(p, sk);
    p = push(p, { type: 'revolve', id: 'rv', name: 'Revolve1', op: 'boss', sketchId: 'sk', axisId: axis, angle: 360 });
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.volume).toBeCloseTo(Math.PI * (400 - 100) * 30, -1);
  });

  it('lofts between two profiles on different planes and sweeps along a path', () => {
    let p = part();
    let s1 = emptySketch('s1', 'Sketch1', { kind: 'std', which: 'top' });
    [s1] = addCircle(s1, { x: 0, y: 0, id: ORIGIN }, 30);
    p = push(p, s1);
    p = push(p, { type: 'plane', id: 'pl', name: 'Plane1', base: { kind: 'std', which: 'top' }, offset: 60 });
    let s2 = emptySketch('s2', 'Sketch2', { kind: 'plane', featureId: 'pl' });
    [s2] = addCircle(s2, { x: 0, y: 0, id: ORIGIN }, 10);
    p = push(p, s2);
    p = push(p, { type: 'loft', id: 'lf', name: 'Loft1', op: 'boss', profileIds: ['s1', 's2'] });
    let b = buildPart(p);
    expect(b.errors).toEqual({});
    // Frustum volume
    expect(b.volume).toBeCloseTo((Math.PI * 60 * (900 + 300 + 100)) / 3, -2);
    expect(b.bbox!.max[1]).toBeCloseTo(60, 4);

    let q = part();
    let prof = emptySketch('pr', 'Sketch1', { kind: 'std', which: 'top' });
    [prof] = addCircle(prof, { x: 0, y: 0, id: ORIGIN }, 5);
    q = push(q, prof);
    let path = emptySketch('pa', 'Sketch2', { kind: 'std', which: 'front' });
    [path] = addLine(path, { x: 0, y: 0, id: ORIGIN }, { x: 0, y: 80 });
    q = push(q, path);
    q = push(q, { type: 'sweep', id: 'sw', name: 'Sweep1', op: 'boss', profileId: 'pr', pathId: 'pa' });
    b = buildPart(q);
    expect(b.errors).toEqual({});
    expect(b.volume).toBeCloseTo(Math.PI * 25 * 80, -1);
  });

  it('patterns and mirrors a cut, drills Hole Wizard holes, and makes a thin feature', () => {
    let p = part();
    const base = rectSketch(p, { kind: 'std', which: 'top' }, 200, 50);
    p = push(p, base);
    p = push(p, { type: 'extrude', id: 'ex', name: 'Boss-Extrude1', op: 'boss', sketchId: base.id, end: 'blind', depth: 10 });
    let b = buildPart(p);
    expect(b.bbox).toEqual({ min: [0, 0, -50], max: [200, 10, 0] });
    const top = b.faces.find((f) => f.sig.n[1] > 0.99)!;
    let sk = emptySketch('skc', 'Sketch2', { kind: 'face', sig: top.sig });
    [sk] = addRectangle(sk, { x: 10, y: 10 }, { x: 20, y: 40 });
    p = push(p, sk);
    p = push(p, { type: 'extrude', id: 'cut', name: 'Cut-Extrude1', op: 'cut', sketchId: 'skc', end: 'blind', depth: 5 });
    p = push(p, { type: 'linearPattern', id: 'lp', name: 'LPattern1', featureIds: ['cut'], dir: 'x', spacing: 30, count: 3 });
    b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.volume).toBeCloseTo(200 * 50 * 10 - 3 * 10 * 30 * 5, 0);
    p = push(p, { type: 'plane', id: 'mid', name: 'Plane1', base: { kind: 'std', which: 'right' }, offset: 100 });
    p = push(p, { type: 'mirror', id: 'mi', name: 'Mirror1', plane: { kind: 'plane', featureId: 'mid' }, featureIds: ['cut'] });
    b = buildPart(p);
    expect(b.volume).toBeCloseTo(200 * 50 * 10 - 4 * 10 * 30 * 5, 0);
    let hs = emptySketch('hs', 'Sketch3', { kind: 'face', sig: top.sig });
    [hs] = addPoint(hs, { x: 100, y: 25 });
    [hs] = addPoint(hs, { x: 120, y: 25 });
    p = push(p, hs);
    p = push(p, { type: 'hole', id: 'ho', name: 'Hole1', sketchId: 'hs', kind: 'simple', diameter: 8, depth: null });
    const before = b.volume;
    b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.volume).toBeCloseTo(before - 2 * Math.PI * 16 * 10, 0);
    // Suppressing the pattern puts two pockets back; rollback hides later features.
    const sup = buildPart({ ...p, features: p.features.map((f) => (f.id === 'lp' ? { ...f, suppressed: true } : f)) });
    expect(sup.volume).toBeGreaterThan(b.volume);
    expect(buildPart({ ...p, rollback: 2 }).volume).toBeCloseTo(100000, 0);

    let t = part();
    let open = emptySketch('op', 'Sketch1', { kind: 'std', which: 'front' });
    let l1: string;
    [open, l1] = addLine(open, { x: 0, y: 0, id: ORIGIN }, { x: 40, y: 0 });
    const end = (open.entities.find((e) => e.id === l1) as { b: string }).b;
    [open] = addLine(open, { x: 40, y: 0, id: end }, { x: 40, y: 30 });
    t = push(t, open);
    t = push(t, { type: 'extrude', id: 'th', name: 'Extrude-Thin1', op: 'boss', sketchId: 'op', end: 'midplane', depth: 100, thin: 2 });
    const tb = buildPart(t);
    expect(tb.errors).toEqual({});
    expect(tb.volume).toBeCloseTo((40 * 2 + 28 * 2) * 100, 0);
    expect(tb.bbox!.min[2]).toBeCloseTo(-50, 6);
  });

  it('reports a feature that cannot be built without losing the part', () => {
    let p = box();
    p = push(p, { type: 'fillet', id: 'bad', name: 'Fillet1', radius: 500, edges: [buildPart(p).edges[0].sig] });
    const b = buildPart(p);
    expect(b.errors.bad).toBeTruthy();
    expect(b.volume).toBeCloseTo(1e6, 0);
  });

  it('configurations change dimensions without touching the default', () => {
    let p = box();
    p = { ...p, configs: [...p.configs, { id: 'long', name: 'long', dims: { 'D1@Boss-Extrude1': 250, 'D1@Sketch1': 40 }, suppressed: {} }] };
    expect(buildPart(p).volume).toBeCloseTo(1e6, 0);
    const long = buildPart(p, { configId: 'long' });
    expect(long.errors).toEqual({});
    expect(long.volume).toBeCloseTo(40 * 100 * 250, 0);
  });
});
