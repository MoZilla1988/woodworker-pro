// Weldments: structural members along sketch lines with mitred and butt
// corners, trim/extend, end caps, gussets and the weldment cut list.
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPart, type BuiltPart } from './build';
import { bomRows } from './bom';
import { newPart, newProject, type Feature, type PartDoc, type SketchFeature } from './doc';
import { tableLayout } from './drawing';
import { addCircle, addLine, addRectangle, emptySketch } from './sketch/edit';
import { loadTestKernel } from './testKernel';
import { weldMembers, weldPieces } from './weldbuild';
import { gussetGeom, layoutMembers, libraryProfile, memberAt, memberEndAt, memberSize, profileDescription, profileShape, PROFILE_LIBRARY, weldCutList, type PathSeg, type StructuralMemberFeature, type WeldProfile } from './weldment';

beforeAll(loadTestKernel, 60_000);

const W = 50;
const T = 5;
/** A plain square tube with sharp corners, so areas are easy to check. */
const TUBE: WeldProfile = { std: 'iso', type: 'squareTube', size: 'Custom', dims: { w: W, h: W, t: T, r: 0 } };
const AREA = W * W - (W - 2 * T) ** 2;

const push = (p: PartDoc, ...f: Feature[]): PartDoc => ({ ...p, features: [...p.features, ...f] });
const ok = (b: BuiltPart) => expect(b.errors).toEqual({});
const size = (b: BuiltPart) => b.bbox!.max.map((v, i) => v - b.bbox!.min[i]);

function rectSketch(w = 600, h = 400): SketchFeature {
  let sk = emptySketch('sk1', 'Sketch1', { kind: 'std', which: 'top' });
  [sk] = addRectangle(sk, { x: 0, y: 0 }, { x: w, y: h });
  return sk;
}

const member = (over: Partial<StructuralMemberFeature> = {}): StructuralMemberFeature => ({ type: 'structuralMember', id: 'sm1', name: 'Structural Member1', profile: TUBE, sketchIds: ['sk1'], corner: 'miter', gap: 0, angle: 0, anchor: 'c', ...over });

function frame(over: Partial<StructuralMemberFeature> = {}): PartDoc {
  return push(newPart(newProject(), 'frame'), { type: 'weldment', id: 'wd', name: 'Weldment' }, rectSketch(), member(over));
}

const rectSegs = (w: number, h: number): PathSeg[] => {
  const n: [number, number, number] = [0, 1, 0];
  const p = (x: number, z: number): [number, number, number] => [x, 0, z];
  return [
    { key: 'a', a: p(0, 0), b: p(w, 0), n },
    { key: 'b', a: p(w, 0), b: p(w, -h), n },
    { key: 'c', a: p(w, -h), b: p(0, -h), n },
    { key: 'd', a: p(0, -h), b: p(0, 0), n },
  ];
};

describe('profile library', () => {
  it('every library size makes a closed outline with a sensible box', () => {
    for (const t of PROFILE_LIBRARY)
      for (const s of t.sizes) {
        const shape = profileShape({ std: t.std, type: t.type, size: s.name, dims: s.dims }, t.anchor);
        expect(shape.outline.length, `${t.label} ${s.name}`).toBeGreaterThan(2);
        expect(shape.box[2] - shape.box[0]).toBeGreaterThan(0);
        expect(shape.box[3] - shape.box[1]).toBeGreaterThan(0);
      }
  });

  it('describes library and custom sizes', () => {
    expect(profileDescription(libraryProfile('ansi', 'squareTube', '2 x 2 x 0.25'))).toBe('TUBE, SQUARE 2 x 2 x 0.25');
    expect(profileDescription(libraryProfile('wood', 'lumber', '2x4'))).toBe('LUMBER 2x4');
    expect(profileDescription(TUBE)).toBe('TUBE, SQUARE 50 x 50 x 5');
  });

  it('puts the anchor point on the sketch line', () => {
    const s = profileShape(libraryProfile('wood', 'lumber', '2x4'), 'bl');
    expect(s.box[0]).toBeCloseTo(0);
    expect(s.box[1]).toBeCloseTo(0);
    expect(s.box[2]).toBeCloseTo(38.1);
    expect(s.box[3]).toBeCloseTo(88.9);
  });
});

describe('member layout', () => {
  const outline = profileShape(TUBE).outline;

  it('mitres a closed rectangle: every piece is the outside length with 45 degree ends', () => {
    const ms = layoutMembers(rectSegs(600, 400), { outline, corner: 'miter', gap: 0, angle: 0 });
    const sizes = ms.map((m) => memberSize(m, outline));
    expect(sizes.map((s) => Math.round(s.length))).toEqual([650, 450, 650, 450]);
    for (const s of sizes) expect([s.angle1, s.angle2]).toEqual([45, 45]);
  });

  it('butt corners: every other member runs through, the rest fit between', () => {
    const ms = layoutMembers(rectSegs(600, 400), { outline, corner: 'butt1', gap: 0, angle: 0 });
    const lens = ms.map((m) => Math.round(memberSize(m, outline).length)).sort((a, b) => a - b);
    // Either the 600 pair or the 400 pair runs through (+50), the other pair fits between (-50).
    expect([
      [350, 350, 650, 650],
      [450, 450, 550, 550],
    ]).toContainEqual(lens);
    const other = layoutMembers(rectSegs(600, 400), { outline, corner: 'butt2', gap: 0, angle: 0 }).map((m) => Math.round(memberSize(m, outline).length)).sort((a, b) => a - b);
    expect(other).not.toEqual(lens);
    for (const m of ms) expect(memberSize(m, outline).angle1).toBe(0);
  });

  it('a weld gap pulls the mitred ends apart', () => {
    const ms = layoutMembers(rectSegs(600, 400), { outline, corner: 'miter', gap: 2, angle: 0 });
    // 1 mm off each end, measured square to a 45 degree cut.
    expect(memberSize(ms[0], outline).length).toBeCloseTo(650 - 2 * Math.SQRT2, 5);
  });

  it('a rail that ends part-way along a stile stops against its side', () => {
    const n: [number, number, number] = [0, 0, 1];
    const segs: PathSeg[] = [
      { key: 'stile', a: [0, 0, 0], b: [0, 800, 0], n },
      { key: 'rail', a: [0, 400, 0], b: [500, 400, 0], n },
    ];
    const ms = layoutMembers(segs, { outline, corner: 'miter', gap: 0, angle: 0 });
    expect(memberSize(ms[0], outline).length).toBeCloseTo(800);
    expect(memberSize(ms[1], outline).length).toBeCloseTo(500 - W / 2);
  });

  it('three members at a corner: two mitre, the leg stops under them', () => {
    const top: [number, number, number] = [0, 1, 0];
    const front: [number, number, number] = [0, 0, 1];
    const segs: PathSeg[] = [
      { key: 'x', a: [0, 700, 0], b: [600, 700, 0], n: top },
      { key: 'z', a: [0, 700, 0], b: [0, 700, -400], n: top },
      { key: 'leg', a: [0, 0, 0], b: [0, 700, 0], n: front },
    ];
    const ms = layoutMembers(segs, { outline, corner: 'miter', gap: 0, angle: 0 });
    const leg = ms.find((m) => m.key === 'leg')!;
    expect(memberSize(leg, outline).length).toBeCloseTo(700 - W / 2);
    expect(memberSize(ms.find((m) => m.key === 'x')!, outline).angle1 + memberSize(ms.find((m) => m.key === 'x')!, outline).angle2).toBe(45);
  });

  it('groups identical pieces in the cut list', () => {
    const rows = weldCutList([
      { kind: 'member', description: 'A', length: 650, width: 50, thickness: 50, angle1: 45, angle2: 45 },
      { kind: 'member', description: 'A', length: 450, width: 50, thickness: 50, angle1: 45, angle2: 45 },
      { kind: 'member', description: 'A', length: 650, width: 50, thickness: 50, angle1: 45, angle2: 45 },
      { kind: 'plate', description: 'P', length: 40, width: 40, thickness: 3 },
    ]);
    expect(rows.map((r) => [r.item, r.qty, r.length])).toEqual([
      [1, 2, 650],
      [2, 1, 450],
      [3, 1, 40],
    ]);
  });

  it('a gusset sits in the corner between two faces', () => {
    const g = gussetGeom({ faces: [{ kind: 'plane', p: [25, 300, 0], n: [1, 0, 0] }, { kind: 'plane', p: [300, 675, 0], n: [0, -1, 0] }], profile: 'triangular', d1: 100, d2: 80, d3: 0, chamfer: 0, thickness: 6, side: 'mid', offset: 0 });
    expect(g.o[0]).toBeCloseTo(25);
    expect(g.o[1]).toBeCloseTo(675);
    expect(g.o[2]).toBeCloseTo(0);
    // d1 runs along the first face (down the leg), d2 along the second (out along the rail).
    expect(g.a1).toEqual([0, -1, 0]);
    expect(g.a2).toEqual([1, 0, 0]);
  });
});

describe('weldment solids', () => {
  it('a mitred tube frame has the right size, volume and cut list', () => {
    const p = frame();
    const b = buildPart(p);
    ok(b);
    const s = size(b);
    expect(s[0]).toBeCloseTo(650, 3);
    expect(s[1]).toBeCloseTo(50, 3);
    expect(s[2]).toBeCloseTo(450, 3);
    expect(b.volume).toBeCloseTo(AREA * 2 * (600 + 400), 0);
    expect(weldMembers(b.weld)).toHaveLength(4);
    const rows = weldCutList(weldPieces(b.weld));
    expect(rows.map((r) => [r.qty, Math.round(r.length), r.angle1, r.angle2])).toEqual(expect.arrayContaining([[2, 650, 45, 45], [2, 450, 45, 45]]));
    expect(rows).toHaveLength(2);
  });

  it('butt corners keep the same outside size and total length of tube', () => {
    const b = buildPart(frame({ corner: 'butt1' }));
    ok(b);
    const s = size(b);
    expect(s[0]).toBeCloseTo(650, 3);
    expect(s[2]).toBeCloseTo(450, 3);
    // Butt joints: the pieces add up to the outside perimeter less two tube widths per corner pair.
    const total = weldPieces(b.weld).reduce((sum, x) => sum + x.length, 0);
    expect(total).toBeCloseTo(2 * (600 + 400), 3);
    expect(b.volume).toBeCloseTo(AREA * 2 * (600 + 400), 0);
  });

  it('wood profiles work the same way: a mitred face frame from 3/4 x 2 stock', () => {
    const b = buildPart(frame({ profile: libraryProfile('wood', 'faceFrame', '3/4 x 2'), angle: 90 }));
    ok(b);
    const s = size(b);
    // Turned 90 degrees the 2 inch face lies in the sketch plane.
    expect(s[0]).toBeCloseTo(600 + 50.8, 3);
    expect(s[1]).toBeCloseTo(19.05, 3);
    expect(weldCutList(weldPieces(b.weld))[0].description).toBe('FACE FRAME 3/4 x 2');
  });

  it('a moulding wraps the outside of a closed outline', () => {
    const b = buildPart(frame({ profile: libraryProfile('wood', 'quarterRound', '3/4'), anchor: 'bl' }));
    ok(b);
    const s = size(b);
    expect(s[0]).toBeCloseTo(600 + 2 * 19.05, 3);
    expect(s[2]).toBeCloseTo(400 + 2 * 19.05, 3);
    expect(b.bbox!.min[1]).toBeCloseTo(0, 3);
  });

  it('end caps: outward adds to the length, inward keeps it', () => {
    let sk = emptySketch('sk1', 'Sketch1', { kind: 'std', which: 'front' });
    [sk] = addLine(sk, { x: 0, y: 0 }, { x: 0, y: 500 });
    const base = push(newPart(newProject(), 'post'), sk, member());
    const b0 = buildPart(base);
    ok(b0);
    const key = weldMembers(b0.weld)[0].key;
    const topFace = b0.faces.find((f) => f.sig.kind === 'plane' && f.sig.n[1] > 0.99)!;
    expect(memberEndAt(weldMembers(b0.weld), topFace.sig)).toMatchObject({ end: 1 });
    const cap = (direction: 'outward' | 'inward' | 'internal') => buildPart(push(base, { type: 'endCap', id: 'ec', name: 'End cap1', ends: [{ key, end: 1 }], thickness: 5, direction, inset: 2.5 }));
    const out = cap('outward');
    ok(out);
    expect(size(out)[1]).toBeCloseTo(505, 3);
    expect(out.volume).toBeCloseTo(AREA * 500 + 45 * 45 * 5, 0);
    const inw = cap('inward');
    ok(inw);
    expect(size(inw)[1]).toBeCloseTo(500, 3);
    expect(weldPieces(inw.weld).find((x) => x.kind === 'member')!.length).toBeCloseTo(495);
    const int = cap('internal');
    ok(int);
    expect(int.volume).toBeCloseTo(AREA * 500 + 40 * 40 * 5, 0);
    expect(weldCutList(weldPieces(out.weld)).map((r) => r.description)).toContain('END CAP PLATE');
  });

  it('trim/extend stops a leg under a rail, and a hole cut earlier survives', () => {
    let rail = emptySketch('sk1', 'Sketch1', { kind: 'std', which: 'front' });
    [rail] = addLine(rail, { x: -300, y: 700 }, { x: 300, y: 700 });
    let leg = emptySketch('sk2', 'Sketch2', { kind: 'std', which: 'front' });
    [leg] = addLine(leg, { x: 0, y: 0 }, { x: 0, y: 600 });
    let hole = emptySketch('sk3', 'Sketch3', { kind: 'std', which: 'front' });
    [hole] = addCircle(hole, { x: 0, y: 300 }, 10);
    let p = push(newPart(newProject(), 'T'), rail, member(), leg, member({ id: 'sm2', name: 'Structural Member2', sketchIds: ['sk2'] }), hole, { type: 'extrude', id: 'cut', name: 'Cut-Extrude1', op: 'cut', sketchId: 'sk3', end: 'midplane', depth: 200 });
    const b0 = buildPart(p);
    ok(b0);
    const ms = weldMembers(b0.weld);
    const legKey = ms.find((m) => m.featureId === 'sm2')!.key;
    const railKey = ms.find((m) => m.featureId === 'sm1')!.key;
    const holeVol = 2 * Math.PI * 100 * T;
    expect(b0.volume).toBeCloseTo(AREA * 1200 - holeVol, 0);
    p = push(p, { type: 'trimExtend', id: 'te', name: 'Trim/Extend1', corner: 'trim', bodies: [legKey], boundary: { t: 'body', key: railKey }, gap: 0 });
    const b = buildPart(p);
    ok(b);
    // The leg is stretched from 600 up to the underside of the rail at 675, and still has its hole.
    expect(weldPieces(b.weld).map((x) => Math.round(x.length)).sort((a, c) => a - c)).toEqual([600, 675]);
    expect(b.volume).toBeCloseTo(AREA * (600 + 675) - holeVol, 0);
    // Picking a face of the leg finds the leg.
    const side = b.faces.find((f) => f.sig.kind === 'plane' && f.sig.n[0] > 0.99 && Math.abs(f.sig.p[0] - 25) < 1e-6 && f.sig.p[1] < 600)!;
    expect(memberAt(weldMembers(b.weld), side.sig.p)?.key).toBe(legKey);
  });

  it('a gusset fills the corner between a leg and a rail', () => {
    let sk = emptySketch('sk1', 'Sketch1', { kind: 'std', which: 'front' });
    [sk] = addLine(sk, { x: 0, y: 0 }, { x: 0, y: 700 });
    [sk] = addLine(sk, { x: 0, y: 700 }, { x: 600, y: 700 });
    const base = push(newPart(newProject(), 'L'), sk, member({ corner: 'butt1' }));
    const b0 = buildPart(base);
    ok(b0);
    const legFace = b0.faces.find((f) => f.sig.kind === 'plane' && f.sig.n[0] > 0.99 && Math.abs(f.sig.p[0] - 25) < 1e-6)!;
    const railFace = b0.faces.find((f) => f.sig.kind === 'plane' && f.sig.n[1] < -0.99 && Math.abs(f.sig.p[1] - 675) < 1e-6)!;
    expect(legFace && railFace).toBeTruthy();
    const b = buildPart(push(base, { type: 'gusset', id: 'g', name: 'Gusset1', faces: [legFace.sig, railFace.sig], profile: 'triangular', d1: 100, d2: 100, d3: 0, chamfer: 0, thickness: 6, side: 'mid', offset: 0 }));
    ok(b);
    expect(b.volume - b0.volume).toBeCloseTo((100 * 100 * 6) / 2, 0);
    const poly = buildPart(push(base, { type: 'gusset', id: 'g', name: 'Gusset1', faces: [legFace.sig, railFace.sig], profile: 'polygonal', d1: 100, d2: 100, d3: 20, chamfer: 10, thickness: 6, side: 'mid', offset: 0 }));
    ok(poly);
    expect(poly.volume - b0.volume).toBeGreaterThan((100 * 100 * 6) / 2);
  });

  it('the cut list table of a drawing lists members with lengths and angles', () => {
    const project = newProject();
    const p = { ...frame(), material: 'Steel' };
    project.docs.push(p);
    const getBuilt = (part: PartDoc) => buildPart(part);
    const rows = bomRows(project, p, getBuilt, 'parts');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ qty: 2, angle1: 45, angle2: 45, material: 'Steel' });
    const L = tableLayout(project, { id: 't', model: p.id, x: 0, y: 0, mode: 'parts', cutList: true }, getBuilt, 'mm');
    expect(L.cols.map((c) => c.title)).toEqual(['ITEM NO.', 'QTY.', 'DESCRIPTION', 'LENGTH', 'ANGLE1', 'ANGLE2', 'MATERIAL']);
    expect(L.cols[2].get(L.rows[0])).toBe('TUBE, SQUARE 50 x 50 x 5');
    expect(L.cols[4].get(L.rows[0])).toBe('45°');
  });
});
