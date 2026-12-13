// Draft, Rib, Dome and the surface tools, built with the real kernel.
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPart } from './build';
import { newPart, newProject, partDimensions, setPartDimension, type Feature, type PartDoc, type SketchFeature } from './doc';
import { addCircle, addLine, addRectangle, emptySketch, ORIGIN } from './sketch/edit';
import { loadTestKernel } from './testKernel';

beforeAll(loadTestKernel, 60_000);

const part = (): PartDoc => newPart(newProject(), 'p');
const push = (p: PartDoc, ...fs: Feature[]): PartDoc => ({ ...p, features: [...p.features, ...fs] });
const FRONT = { kind: 'std', which: 'front' } as const;
const TOP = { kind: 'std', which: 'top' } as const;

function rect(id: string, plane: SketchFeature['plane'], x: number, y: number, w: number, h: number): SketchFeature {
  let sk = emptySketch(id, id, plane);
  [sk] = addRectangle(sk, { x, y, id: x === 0 && y === 0 ? ORIGIN : undefined }, { x: x + w, y: y + h });
  return sk;
}
function lines(id: string, plane: SketchFeature['plane'], pts: [number, number][]): SketchFeature {
  let sk = emptySketch(id, id, plane);
  let prev: string | undefined;
  for (let i = 1; i < pts.length; i++) {
    let lid: string;
    [sk, lid] = addLine(sk, { x: pts[i - 1][0], y: pts[i - 1][1], id: prev }, { x: pts[i][0], y: pts[i][1] }, { infer: false });
    const l = sk.entities.find((e) => e.id === lid);
    prev = l?.type === 'line' ? l.b : undefined;
  }
  return sk;
}
/** A 100 x 60 block, 40 deep (z from 0 to 40). */
function block(): PartDoc {
  return push(part(), rect('sk1', FRONT, 0, 0, 100, 60), { type: 'extrude', id: 'ex1', name: 'Boss-Extrude1', op: 'boss', sketchId: 'sk1', end: 'blind', depth: 40 });
}
/** An L bracket: a 100 x 10 floor and a 10 x 80 wall, 40 deep. */
function bracket(): PartDoc {
  const sk = lines('sk1', FRONT, [
    [0, 0],
    [100, 0],
    [100, 10],
    [10, 10],
    [10, 80],
    [0, 80],
    [0, 0],
  ]);
  // close the loop on the first point
  const first = sk.entities[0];
  const last = sk.entities[sk.entities.length - 1];
  if (first.type === 'line' && last.type === 'line') {
    const dead = last.b;
    last.b = first.a;
    sk.points = sk.points.filter((p) => p.id !== dead);
  }
  return push(part(), sk, { type: 'extrude', id: 'ex1', name: 'Boss-Extrude1', op: 'boss', sketchId: 'sk1', end: 'blind', depth: 40 });
}

describe('Draft', () => {
  it('extrudes with Draft On: the walls lean in by the angle', () => {
    const p = block();
    const b = buildPart({ ...p, features: p.features.map((f) => (f.id === 'ex1' ? { ...f, draft: 5 } : f)) as Feature[] });
    expect(b.errors).toEqual({});
    const t = Math.tan((5 * Math.PI) / 180) * 40;
    // A prismoid: base 100 x 60, top (100-2t) x (60-2t), middle section halfway between.
    const a1 = 100 * 60;
    const a2 = (100 - 2 * t) * (60 - 2 * t);
    const am = (100 - t) * (60 - t);
    expect(b.volume).toBeCloseTo((40 / 6) * (a1 + 4 * am + a2), 0);
    expect(b.bbox!.max[0]).toBeCloseTo(100, 4);
  });

  it('drafts picked faces from a neutral plane, and reverses', () => {
    let p = block();
    const base = buildPart(p);
    const back = base.faces.find((f) => f.sig.n[2] < -0.99)!;
    const right = base.faces.find((f) => f.sig.n[0] > 0.99)!;
    p = push(p, { type: 'draft', id: 'dr', name: 'Draft1', neutral: { kind: 'face', sig: back.sig }, faces: [right.sig], angle: 10 });
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    const t = Math.tan((10 * Math.PI) / 180) * 40;
    // The neutral face looks down -z, so the pull is -z and the face pivots at z = 0; it leans as it goes up.
    const vol = (dir: number) => 60 * 40 * (100 + (dir * t) / 2);
    const rev = buildPart({ ...p, features: p.features.map((f) => (f.id === 'dr' ? { ...f, reverse: true } : f)) as Feature[] });
    expect([b.volume, rev.volume].sort((x, y) => x - y)[0]).toBeCloseTo(vol(-1), 0);
    expect([b.volume, rev.volume].sort((x, y) => x - y)[1]).toBeCloseTo(vol(1), 0);
    expect(partDimensions(p).find((d) => d.key === 'D1@Draft1')?.value).toBe(10);
    expect(buildPart(setPartDimension(p, 'D1@Draft1', 0.001)).volume).toBeCloseTo(240000, -1);
  });

  it('explains when a face cannot be drafted', () => {
    let p = block();
    const base = buildPart(p);
    const back = base.faces.find((f) => f.sig.n[2] < -0.99)!;
    const front = base.faces.find((f) => f.sig.n[2] > 0.99)!;
    p = push(p, { type: 'draft', id: 'dr', name: 'Draft1', neutral: { kind: 'face', sig: back.sig }, faces: [front.sig], angle: 10 });
    const b = buildPart(p);
    expect(b.errors.dr).toBeTruthy();
    expect(b.volume).toBeCloseTo(240000, 0);
  });
});

describe('Rib', () => {
  const ribLine = (): SketchFeature => lines('sk2', { kind: 'plane', featureId: 'pl' }, [
    [60, 10],
    [10, 60],
  ]);
  const withPlane = (): PartDoc => push(bracket(), { type: 'plane', id: 'pl', name: 'Plane1', base: FRONT, offset: 20 });

  it('fills a triangle between the wall and the floor (parallel to sketch, both sides)', () => {
    const p = push(withPlane(), ribLine(), { type: 'rib', id: 'rib', name: 'Rib1', sketchId: 'sk2', thickness: 6, side: 'both', dir: 'parallel' });
    const before = buildPart(bracket()).volume;
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.volume - before).toBeCloseTo((50 * 50) / 2 * 6, 0);
    // Centred on the sketch plane at z = 20.
    expect(b.vertices.some((v) => Math.abs(v[2] - 17) < 1e-6)).toBe(true);
    expect(b.vertices.some((v) => Math.abs(v[2] - 23) < 1e-6)).toBe(true);
  });

  it('extends a short sketch line to the walls, like SolidWorks', () => {
    const short = lines('sk2', { kind: 'plane', featureId: 'pl' }, [
      [50, 20],
      [20, 50],
    ]);
    const p = push(withPlane(), short, { type: 'rib', id: 'rib', name: 'Rib1', sketchId: 'sk2', thickness: 6, side: 'first', dir: 'parallel' });
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.volume - buildPart(bracket()).volume).toBeCloseTo((50 * 50) / 2 * 6, 0);
    expect(b.vertices.some((v) => Math.abs(v[2] - 26) < 1e-6)).toBe(true);
  });

  it('refuses to grow away from the part', () => {
    const p = push(withPlane(), ribLine(), { type: 'rib', id: 'rib', name: 'Rib1', sketchId: 'sk2', thickness: 6, side: 'both', dir: 'parallel', flip: true });
    const q = push(withPlane(), ribLine(), { type: 'rib', id: 'rib', name: 'Rib1', sketchId: 'sk2', thickness: 6, side: 'both', dir: 'parallel', flip: false });
    const errs = [buildPart(p).errors.rib, buildPart(q).errors.rib];
    expect(errs.filter(Boolean)).toHaveLength(1);
  });

  it('grows normal to the sketch down onto the floor', () => {
    // A line drawn on a plane 30 above the floor top, across the floor, from the wall outwards.
    let p = push(bracket(), { type: 'plane', id: 'pl', name: 'Plane1', base: TOP, offset: 40 });
    // Top plane: x = X, y = -Z. Line from the wall (X = 10) to X = 60 at Z = 20.
    p = push(p, lines('sk2', { kind: 'plane', featureId: 'pl' }, [
      [10, -20],
      [60, -20],
    ]), { type: 'rib', id: 'rib', name: 'Rib1', sketchId: 'sk2', thickness: 4, side: 'both', dir: 'normal' });
    const b = buildPart(p);
    expect(b.errors.rib).toBeTruthy(); // the far end is open: SolidWorks would also refuse
  });

  it('grows normal to the sketch between the walls of a channel', () => {
    const sk = lines('sk1', FRONT, [
      [0, 0],
      [100, 0],
      [100, 80],
      [90, 80],
      [90, 10],
      [10, 10],
      [10, 80],
      [0, 80],
      [0, 0],
    ]);
    const first = sk.entities[0];
    const last = sk.entities[sk.entities.length - 1];
    if (first.type === 'line' && last.type === 'line') {
      const dead = last.b;
      last.b = first.a;
      sk.points = sk.points.filter((p) => p.id !== dead);
    }
    let p = push(part(), sk, { type: 'extrude', id: 'ex1', name: 'Boss-Extrude1', op: 'boss', sketchId: 'sk1', end: 'blind', depth: 40 });
    const before = buildPart(p).volume;
    p = push(p, { type: 'plane', id: 'pl', name: 'Plane1', base: TOP, offset: 50 });
    p = push(p, lines('sk2', { kind: 'plane', featureId: 'pl' }, [
      [10, -20],
      [90, -20],
    ]), { type: 'rib', id: 'rib', name: 'Rib1', sketchId: 'sk2', thickness: 4, side: 'both', dir: 'normal' });
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.volume - before).toBeCloseTo(80 * 40 * 4, 0);
  });
});

describe('Dome', () => {
  const dowel = (): PartDoc => {
    let sk = emptySketch('sk1', 'Sketch1', TOP);
    [sk] = addCircle(sk, { x: 0, y: 0, id: ORIGIN }, 10);
    return push(part(), sk, { type: 'extrude', id: 'ex1', name: 'Boss-Extrude1', op: 'boss', sketchId: 'sk1', end: 'blind', depth: 30 });
  };
  it('raises a half-ellipsoid on the end of a dowel, or hollows it', () => {
    let p = dowel();
    const top = buildPart(p).faces.find((f) => f.sig.kind === 'plane' && f.sig.n[1] > 0.99)!;
    p = push(p, { type: 'dome', id: 'dm', name: 'Dome1', face: top.sig, distance: 5 });
    const cyl = Math.PI * 100 * 30;
    const cap = (2 / 3) * Math.PI * 10 * 10 * 5;
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.volume).toBeCloseTo(cyl + cap, 0);
    expect(b.bbox!.max[1]).toBeCloseTo(35, 3);
    const tall = buildPart(setPartDimension(p, 'D1@Dome1', 20));
    expect(tall.volume).toBeCloseTo(cyl + (2 / 3) * Math.PI * 100 * 20, 0);
    const hollow = buildPart({ ...p, features: p.features.map((f) => (f.id === 'dm' ? { ...f, reverse: true } : f)) as Feature[] });
    expect(hollow.volume).toBeCloseTo(cyl - cap, 0);
  });
  it('asks for a round face', () => {
    let p = block();
    const f = buildPart(p).faces[0];
    p = push(p, { type: 'dome', id: 'dm', name: 'Dome1', face: f.sig, distance: 5 });
    expect(buildPart(p).errors.dm).toMatch(/round/);
  });
});

describe('Surfaces', () => {
  const curve = (): SketchFeature => lines('sk1', FRONT, [
    [0, 0],
    [50, 0],
    [50, 30],
  ]);
  const sheet = (): PartDoc => push(part(), curve(), { type: 'surfaceExtrude', id: 'se', name: 'Surface-Extrude1', sketchId: 'sk1', end: 'blind', depth: 40 });

  it('extrudes an open sketch into a surface with no volume', () => {
    const b = buildPart(sheet());
    expect(b.errors).toEqual({});
    expect(b.shape).toBeNull();
    expect(b.volume).toBe(0);
    expect(b.faces).toHaveLength(2);
    expect(b.surfaces).toEqual([{ id: 'se', firstFace: 0, faces: 2 }]);
    expect(b.bbox).toEqual({ min: [0, 0, 0], max: [50, 30, 40] });
    expect(b.indices.length).toBeGreaterThan(0);
    const mid = buildPart({ ...sheet(), features: sheet().features.map((f) => (f.id === 'se' ? { ...f, end: 'midplane' } : f)) as Feature[] });
    expect(mid.bbox!.min[2]).toBeCloseTo(-20, 6);
  });

  it('hides a surface when its feature is hidden', () => {
    const p = sheet();
    const b = buildPart({ ...p, features: p.features.map((f) => (f.id === 'se' ? { ...f, hidden: true } : f)) });
    expect(b.faces).toHaveLength(0);
  });

  it('thickens a surface into a solid, on one side or both', () => {
    const p0 = sheet();
    const face = buildPart(p0).faces[0];
    const p = push(p0, { type: 'thicken', id: 'th', name: 'Thicken1', surface: face.sig, thickness: 3, side: 'one' });
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.surfaces).toBeUndefined();
    expect(b.shape).not.toBeNull();
    // An L of 50 + 30 walls, 3 thick, 40 deep: the corner is counted once.
    const one = b.volume;
    expect([40 * 3 * (50 + 30 - 3), 40 * 3 * (50 + 30 + 3)].some((v) => Math.abs(v - one) < 1)).toBe(true);
    const both = buildPart({ ...p, features: p.features.map((f) => (f.id === 'th' ? { ...f, side: 'both' } : f)) as Feature[] });
    expect(both.errors).toEqual({});
    expect(both.volume).toBeCloseTo(40 * 6 * 80, 0);
  });

  it('revolves a line into a cone surface', () => {
    let sk = lines('sk1', FRONT, [
      [10, 0],
      [20, 30],
    ]);
    let axis: string;
    [sk, axis] = addLine(sk, { x: 0, y: 0, id: ORIGIN }, { x: 0, y: 40 }, { construction: true });
    const p = push(part(), sk, { type: 'surfaceRevolve', id: 'sr', name: 'Surface-Revolve1', sketchId: 'sk1', axisId: axis, angle: 360 });
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.faces).toHaveLength(1);
    expect(b.bbox!.max[0]).toBeCloseTo(20, 3);
    expect(b.bbox!.min[2]).toBeCloseTo(-20, 3);
  });

  it('fills a closed sketch with a planar surface and trims it with a sketch', () => {
    let p = push(part(), rect('sk1', FRONT, 0, 0, 100, 60), { type: 'surfacePlanar', id: 'sp', name: 'Surface-Plane1', sketchId: 'sk1' });
    let b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.faces).toHaveLength(1);
    let hole = emptySketch('sk2', 'Sketch2', FRONT);
    [hole] = addCircle(hole, { x: 50, y: 30 }, 10);
    const sig = b.faces[0].sig;
    // Click on the plate away from the circle: keep the plate, lose the disc.
    p = push(p, hole, { type: 'surfaceTrim', id: 'tr', name: 'Surface-Trim1', toolSketchId: 'sk2', toolPlane: null, target: sig, at: [5, 5, 0], mode: 'keep' });
    b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.surfaces).toEqual([{ id: 'tr', firstFace: 0, faces: 1 }]);
    expect(b.edges.filter((e) => e.circle)).toHaveLength(1);
    expect(b.bbox!.max[0]).toBeCloseTo(100, 6);
    // Remove selections with the same click keeps the disc instead.
    const disc = buildPart({ ...p, features: p.features.map((f) => (f.id === 'tr' ? { ...f, mode: 'remove' } : f)) as Feature[] });
    expect(disc.bbox!.max[0]).toBeCloseTo(60, 6);
  });

  it('trims with an open sketch line and with a plane', () => {
    const base = push(part(), rect('sk1', FRONT, 0, 0, 100, 60), { type: 'surfacePlanar', id: 'sp', name: 'Surface-Plane1', sketchId: 'sk1' });
    const sig = buildPart(base).faces[0].sig;
    const knife = lines('sk2', FRONT, [
      [40, 10],
      [40, 50],
    ]);
    const a = buildPart(push(base, knife, { type: 'surfaceTrim', id: 'tr', name: 'Surface-Trim1', toolSketchId: 'sk2', toolPlane: null, target: sig, at: [5, 5, 0], mode: 'keep' }));
    expect(a.errors).toEqual({});
    expect(a.bbox!.max[0]).toBeCloseTo(40, 6);
    const c = buildPart(push(base, { type: 'plane', id: 'pl', name: 'Plane1', base: { kind: 'std', which: 'right' }, offset: 70 }, { type: 'surfaceTrim', id: 'tr', name: 'Surface-Trim1', toolSketchId: '', toolPlane: { kind: 'plane', featureId: 'pl' }, target: sig, at: [90, 5, 0], mode: 'keep' }));
    expect(c.errors).toEqual({});
    expect(c.bbox!.min[0]).toBeCloseTo(70, 6);
    const miss = buildPart(push(base, { type: 'plane', id: 'pl', name: 'Plane1', base: { kind: 'std', which: 'right' }, offset: 170 }, { type: 'surfaceTrim', id: 'tr', name: 'Surface-Trim1', toolSketchId: '', toolPlane: { kind: 'plane', featureId: 'pl' }, target: sig, at: [90, 5, 0], mode: 'keep' }));
    expect(miss.errors.tr).toMatch(/does not cross/);
  });

  it('offsets faces of a solid into a surface; zero copies them', () => {
    let p = block();
    const top = buildPart(p).faces.find((f) => f.sig.n[1] > 0.99)!;
    p = push(p, { type: 'surfaceOffset', id: 'so', name: 'Surface-Offset1', faces: [top.sig], distance: 5 });
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.volume).toBeCloseTo(240000, 0);
    expect(b.faces).toHaveLength(7);
    expect(b.surfaces).toEqual([{ id: 'so', firstFace: 6, faces: 1 }]);
    expect(b.bbox!.max[1]).toBeCloseTo(65, 6);
    const flip = buildPart({ ...p, features: p.features.map((f) => (f.id === 'so' ? { ...f, flip: true } : f)) as Feature[] });
    expect(flip.bbox!.max[1]).toBeCloseTo(60, 6);
    expect(flip.faces[6].sig.p[1]).toBeCloseTo(55, 6);
    const zero = buildPart(setPartDimension(p, 'D1@Surface-Offset1', 0));
    expect(zero.faces[6].sig.p[1]).toBeCloseTo(60, 6);
  });

  it('knits surfaces into one, and into a solid when they close up', () => {
    // Copy all six faces of a block as six separate surfaces, hide nothing, then knit.
    let p = block();
    const faces = buildPart(p).faces.map((f) => f.sig);
    faces.forEach((sig, i) => {
      p = push(p, { type: 'surfaceOffset', id: `so${i}`, name: `Surface-Offset${i + 1}`, faces: [sig], distance: 10 });
    });
    expect(buildPart(p).surfaces).toHaveLength(6);
    const picked = buildPart(p).faces.slice(6).map((f) => f.sig);
    // The offset faces do not touch (each moved out by 10), so they cannot knit.
    const apart = buildPart(push(p, { type: 'surfaceKnit', id: 'kn', name: 'Surface-Knit1', surfaces: picked }));
    expect(apart.errors.kn).toBeTruthy();

    let q = push(part(), rect('sk1', FRONT, 0, 0, 100, 60), { type: 'surfaceExtrude', id: 'se', name: 'Surface-Extrude1', sketchId: 'sk1', end: 'blind', depth: 40 });
    q = push(q, { type: 'surfacePlanar', id: 'sp1', name: 'Surface-Plane1', sketchId: 'sk1' });
    q = push(q, { type: 'plane', id: 'pl', name: 'Plane1', base: FRONT, offset: 40 }, rect('sk2', { kind: 'plane', featureId: 'pl' }, 0, 0, 100, 60), { type: 'surfacePlanar', id: 'sp2', name: 'Surface-Plane2', sketchId: 'sk2' });
    const open = buildPart(q);
    expect(open.errors).toEqual({});
    expect(open.surfaces).toHaveLength(3);
    expect(open.faces).toHaveLength(6);
    const sigs = [open.faces[0].sig, open.faces[4].sig];
    const two = buildPart(push(q, { type: 'surfaceKnit', id: 'kn', name: 'Surface-Knit1', surfaces: sigs }));
    expect(two.errors).toEqual({});
    expect(two.surfaces).toHaveLength(2);
    expect(two.surfaces!.find((s) => s.id === 'kn')!.faces).toBe(5);
    // An open box cannot be made solid.
    const leaky = buildPart(push(q, { type: 'surfaceKnit', id: 'kn', name: 'Surface-Knit1', surfaces: sigs, solid: true }));
    expect(leaky.errors.kn).toMatch(/watertight/);
    const all = buildPart(push(q, { type: 'surfaceKnit', id: 'kn', name: 'Surface-Knit1', surfaces: open.faces.map((f) => f.sig), solid: true }));
    expect(all.errors).toEqual({});
    expect(all.surfaces).toBeUndefined();
    expect(all.volume).toBeCloseTo(240000, 0);
  });
});
