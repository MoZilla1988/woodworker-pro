// Convert to Sheet Metal, Rip + Insert Bends, Lofted Bend and forming tools.
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPart, type BuiltPart } from './build';
import { newPart, newProject, type Feature, type PartDoc, type SheetMetalParams, type SketchFeature } from './doc';
import { projectView } from './drawingView';
import { flatPattern } from './sheetmetal';
import { facetCount } from './sheetloft';
import { addArc, addCenterRectangle, addLine, addPoint, emptySketch, ORIGIN } from './sketch/edit';
import { loadTestKernel } from './testKernel';

beforeAll(loadTestKernel, 60_000);

const PARAMS: SheetMetalParams = { thickness: 2, radius: 1, allowance: 'kfactor', k: 0.5, relief: 'rectangular', reliefRatio: 0.5 };
const push = (p: PartDoc, ...f: Feature[]): PartDoc => ({ ...p, features: [...p.features, ...f] });
const ok = (b: BuiltPart) => expect(b.errors).toEqual({});
const size = (b: BuiltPart) => b.bbox!.max.map((v, i) => v - b.bbox!.min[i]);

/** A 100 x 60 x 40 block standing on the front plane. */
function block(): PartDoc {
  let p = newPart(newProject(), 'box');
  let sk = emptySketch('sk1', 'Sketch1', { kind: 'std', which: 'front' });
  [sk] = addCenterRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x: 50, y: 30 });
  p = push(p, sk, { type: 'extrude', id: 'ex', name: 'Boss-Extrude1', op: 'boss', sketchId: 'sk1', end: 'blind', depth: 40 });
  return p;
}

const face = (b: BuiltPart, n: number[], at?: (p: number[]) => boolean) => b.faces.find((f) => f.sig.kind === 'plane' && f.sig.n.every((v, i) => Math.abs(v - n[i]) < 1e-6) && (!at || at(f.sig.p)))!.sig;
const edgesAt = (b: BuiltPart, test: (a: number[], c: number[]) => boolean) => b.edges.filter((e) => e.sig.kind === 'line' && test(e.sig.a, e.sig.b)).map((e) => e.sig);

// 2 mm sheet, 1 mm radius, K 0.5: a 90 degree bend is pi long and starts 3 mm in from the outside corner.
const FLAT_L = 94 + 2 * Math.PI + 2 * 37;
const FLAT_W = 54 + 2 * Math.PI + 2 * 37;

describe('Convert to Sheet Metal', () => {
  it('turns a block into an open box with four bends and ripped corners', () => {
    const p0 = block();
    const b0 = buildPart(p0);
    const bottom = face(b0, [0, 0, -1]);
    const bends = edgesAt(b0, (a, c) => Math.abs(a[2]) < 1e-6 && Math.abs(c[2]) < 1e-6);
    expect(bends).toHaveLength(4);
    const p = push(p0, { type: 'sheetMetal', id: 'sm', name: 'Sheet-Metal1', params: PARAMS }, { type: 'convertSheet', id: 'cv', name: 'Convert-Solid1', fixed: bottom, bends, ripKind: 'butt', gap: 1 });
    const b = buildPart(p);
    ok(b);
    expect(b.sheet!.panels).toHaveLength(5);
    expect(b.sheet!.bends).toHaveLength(4);
    const s = size(b);
    expect(s[0]).toBeCloseTo(100, 3);
    expect(s[1]).toBeCloseTo(60, 3);
    expect(s[2]).toBeCloseTo(40, 3);
    // Hollow: a little less metal than five 2 mm plates.
    expect(b.volume).toBeLessThan(18800 * 2);
    expect(b.volume).toBeGreaterThan(18800 * 2 * 0.85);
    const fp = flatPattern(b.sheet!);
    expect(fp.size.length).toBeCloseTo(FLAT_L, 2);
    expect(fp.size.width).toBeCloseTo(FLAT_W, 2);
    expect(fp.bendLines).toHaveLength(4);
  });

  it('bends only the picked edges, and refuses a loop of bends', () => {
    const p0 = block();
    const b0 = buildPart(p0);
    const bottom = face(b0, [0, 0, -1]);
    const one = edgesAt(b0, (a, c) => Math.abs(a[2]) < 1e-6 && Math.abs(c[2]) < 1e-6 && Math.abs(a[0] - 50) < 1e-6 && Math.abs(c[0] - 50) < 1e-6);
    const b = buildPart(push(p0, { type: 'convertSheet', id: 'cv', name: 'Convert-Solid1', fixed: bottom, bends: one, ripKind: 'butt', gap: 1, params: PARAMS }));
    ok(b);
    expect(b.sheet!.panels).toHaveLength(2);
    const fp = flatPattern(b.sheet!);
    expect(fp.size.length).toBeCloseTo(97 + Math.PI + 37, 2);
    // Bottom, two neighbouring walls, and the corner between them too: a closed loop.
    const loop = edgesAt(b0, (a, c) => (Math.abs(a[2]) < 1e-6 && Math.abs(c[2]) < 1e-6 && (Math.abs(a[0] - 50) < 1e-6 || Math.abs(a[1] - 30) < 1e-6) && (Math.abs(c[0] - 50) < 1e-6 || Math.abs(c[1] - 30) < 1e-6)) || (Math.abs(a[0] - 50) < 1e-6 && Math.abs(c[0] - 50) < 1e-6 && Math.abs(a[1] - 30) < 1e-6 && Math.abs(c[1] - 30) < 1e-6));
    expect(loop).toHaveLength(3);
    const bad = buildPart(push(p0, { type: 'convertSheet', id: 'cv', name: 'Convert-Solid1', fixed: bottom, bends: loop, ripKind: 'butt', gap: 1, params: PARAMS }));
    expect(bad.errors.cv).toMatch(/loop/);
  });
});

describe('Rip and Insert Bends', () => {
  function shelled(): PartDoc {
    const p0 = block();
    const top = face(buildPart(p0), [0, 0, 1]);
    return push(p0, { type: 'shell', id: 'sh', name: 'Shell1', faces: [top], thickness: 2 });
  }

  it('needs the corners ripped before a shelled box can be laid flat', () => {
    const p = shelled();
    const b = buildPart(p);
    ok(b);
    expect(size(b)[0]).toBeCloseTo(100, 3);
    const bottom = face(b, [0, 0, -1]);
    const bad = buildPart(push(p, { type: 'flattenBends', id: 'fb', name: 'Flatten-Bends1', fixed: bottom, rips: [], gap: 1, params: PARAMS }));
    expect(bad.errors.fb).toMatch(/Rip/);
  });

  it('rips the corners, inserts bends, flattens and processes them', () => {
    let p = shelled();
    const b1 = buildPart(p);
    const corners = edgesAt(b1, (a, c) => Math.abs(Math.abs(a[0]) - 50) < 1e-6 && Math.abs(Math.abs(a[1]) - 30) < 1e-6 && Math.abs(a[0] - c[0]) < 1e-6 && Math.abs(a[1] - c[1]) < 1e-6 && Math.abs(a[2] - c[2]) > 39);
    expect(corners).toHaveLength(4);
    p = push(p, { type: 'rip', id: 'rip', name: 'Rip1', edges: corners, gap: 1, direction: 'both' });
    const b2 = buildPart(p);
    ok(b2);
    expect(b2.volume).toBeLessThan(b1.volume);
    const bottom = face(b2, [0, 0, -1]);
    p = push(p, { type: 'sheetMetal', id: 'sm', name: 'Sheet-Metal1', params: { ...PARAMS, thickness: 5 } }, { type: 'flattenBends', id: 'fb', name: 'Flatten-Bends1', fixed: bottom, rips: [], gap: 1 });
    const flat = buildPart(p);
    ok(flat);
    // The thickness comes from the part, not from the Sheet-Metal feature.
    expect(flat.sheet!.params.thickness).toBeCloseTo(2, 6);
    expect(flat.sheet!.bends).toHaveLength(4);
    expect(Math.min(...size(flat))).toBeCloseTo(2, 3);
    p = push(p, { type: 'processBends', id: 'pb', name: 'Process-Bends1' });
    const b = buildPart(p);
    ok(b);
    const s = size(b);
    expect(s[0]).toBeCloseTo(100, 3);
    expect(s[1]).toBeCloseTo(60, 3);
    expect(s[2]).toBeCloseTo(40, 3);
    const fp = flatPattern(b.sheet!);
    expect(fp.size.length).toBeCloseTo(FLAT_L, 2);
    expect(fp.size.width).toBeCloseTo(FLAT_W, 2);
  });

  it('takes the edges to rip in Insert Bends itself, and rips one wall only', () => {
    let p = shelled();
    const b1 = buildPart(p);
    const corners = edgesAt(b1, (a, c) => Math.abs(Math.abs(a[0]) - 50) < 1e-6 && Math.abs(Math.abs(a[1]) - 30) < 1e-6 && Math.abs(a[0] - c[0]) < 1e-6 && Math.abs(a[1] - c[1]) < 1e-6 && Math.abs(a[2] - c[2]) > 39);
    const one = buildPart(push(p, { type: 'rip', id: 'rip', name: 'Rip1', edges: corners, gap: 1, direction: 'first' }));
    ok(one);
    expect(one.volume).toBeLessThan(b1.volume);
    const bottom = face(b1, [0, 0, -1]);
    p = push(p, { type: 'flattenBends', id: 'fb', name: 'Flatten-Bends1', fixed: bottom, rips: corners, gap: 1, params: PARAMS }, { type: 'processBends', id: 'pb', name: 'Process-Bends1' });
    const b = buildPart(p);
    ok(b);
    expect(b.sheet!.bends).toHaveLength(4);
    expect(size(b)[2]).toBeCloseTo(40, 3);
  });
});

/** Lines joined end to end. */
function polyline(sk0: SketchFeature, pts: [number, number][]): SketchFeature {
  let sk = sk0;
  let last: string | undefined;
  for (let i = 1; i < pts.length; i++) {
    let id: string;
    [sk, id] = addLine(sk, { x: pts[i - 1][0], y: pts[i - 1][1], id: last }, { x: pts[i][0], y: pts[i][1] });
    const e = sk.entities.find((x) => x.id === id);
    last = e?.type === 'line' ? e.b : undefined;
  }
  return sk;
}

describe('Lofted Bend', () => {
  it('counts facets the four ways', () => {
    expect(facetCount(10, Math.PI / 2, 'count', 4)).toBe(4);
    expect(facetCount(10, Math.PI / 2, 'angle', 30)).toBe(3);
    expect(facetCount(10, Math.PI / 2, 'length', 4)).toBe(4);
    expect(facetCount(10, Math.PI / 2, 'chord', 0.1)).toBe(6);
  });

  function hopper(round: boolean): PartDoc {
    let p = newPart(newProject(), 'hopper');
    let s1 = emptySketch('s1', 'Sketch1', { kind: 'std', which: 'front' });
    s1 = polyline(s1, [[-30, 20], [-30, -20], [30, -20], [30, 20]]);
    let s2 = emptySketch('s2', 'Sketch2', { kind: 'plane', featureId: 'pl' });
    if (round) [s2] = addArc(s2, { x: 0, y: 0 }, { x: -50 * Math.SQRT1_2, y: 50 * Math.SQRT1_2 }, { x: 50 * Math.SQRT1_2, y: 50 * Math.SQRT1_2 });
    else s2 = polyline(s2, [[-50, 40], [-50, -40], [50, -40], [50, 40]]);
    p = push(p, s1, { type: 'plane', id: 'pl', name: 'Plane1', base: { kind: 'std', which: 'front' }, offset: 60 }, s2);
    return push(p, { type: 'loftedBend', id: 'lb', name: 'Lofted Bend1', profileIds: ['s1', 's2'], facetBy: 'count', facetValue: 4, params: PARAMS });
  }

  it('joins two channels with three flat faces and two bends', () => {
    const b = buildPart(hopper(false));
    ok(b);
    expect(b.sheet!.panels).toHaveLength(3);
    expect(b.sheet!.bends).toHaveLength(2);
    expect(size(b)[2]).toBeGreaterThan(59);
    const fp = flatPattern(b.sheet!);
    expect(fp.shape).toBeTruthy();
    expect(fp.bendLines).toHaveLength(2);
    // Laid flat it is one sheet thick.
    const bb = fp.shape!.boundingBox.bounds;
    expect(bb[1][2] - bb[0][2]).toBeCloseTo(2, 4);
  });

  it('joins a channel to an arc with facets', () => {
    const b = buildPart(hopper(true));
    ok(b);
    expect(b.sheet!.bends.length).toBeGreaterThan(4);
    const fp = flatPattern(b.sheet!);
    const bb = fp.shape!.boundingBox.bounds;
    expect(bb[1][2] - bb[0][2]).toBeCloseTo(2, 4);
  });
});

describe('forming tools', () => {
  function plate(): PartDoc {
    let p = newPart(newProject(), 'plate');
    let sk = emptySketch('sk1', 'Sketch1', { kind: 'std', which: 'front' });
    [sk] = addCenterRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x: 60, y: 40 });
    return push(p, { type: 'sheetMetal', id: 'sm', name: 'Sheet-Metal1', params: PARAMS }, sk, { type: 'baseFlange', id: 'bf', name: 'Base-Flange1', sketchId: 'sk1', depth: 10, end: 'blind' });
  }

  for (const tool of ['louver', 'lance', 'dimple', 'counterSink', 'extrudedFlange', 'rib'] as const)
    it(`presses a ${tool} at every sketch point and marks it in the flat pattern`, () => {
      let p = plate();
      const b0 = buildPart(p);
      const top = face(b0, [0, 0, 1]);
      let sk = emptySketch('sk2', 'Sketch2', { kind: 'face', sig: top });
      [sk] = addPoint(sk, { x: -25, y: 0 });
      [sk] = addPoint(sk, { x: 25, y: 10 });
      p = push(p, sk, { type: 'formTool', id: 'ft', name: `${tool}1`, sketchId: 'sk2', tool, length: 30, width: 8, height: 4, diameter: 12, rotation: 90 });
      const b = buildPart(p);
      ok(b);
      const s = size(b);
      // Pushed out of the far side of the face it was placed on.
      expect(b.bbox!.min[2]).toBeCloseTo(-4, 3);
      expect(s[0]).toBeCloseTo(120, 3);
      const fp = flatPattern(b.sheet!);
      expect(fp.forms).toHaveLength(2);
      const bb = fp.shape!.boundingBox.bounds;
      expect(bb[1][2] - bb[0][2]).toBeCloseTo(2, 4);
      // A flat pattern drawing view shows where the tool lands: its outline and a centre mark.
      const project = { ...newProject(), docs: [p] };
      const view = { model: p.id, orient: 'flat' as const };
      const withForms = projectView(project, view, (d) => buildPart(d as PartDoc));
      const plain = projectView({ ...project, docs: [{ ...p, features: p.features.filter((f) => f.id !== 'ft') }] }, view, (d) => buildPart(d as PartDoc));
      expect(withForms.visible.length).toBe(plain.visible.length + 6);
      const flipped = buildPart({ ...p, features: p.features.map((f) => (f.id === 'ft' ? { ...f, flip: true } : f)) as Feature[] });
      ok(flipped);
      expect(flipped.bbox!.max[2]).toBeCloseTo(6, 3);
    });
});
