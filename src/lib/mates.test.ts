// The Advanced and Mechanical mates on real solids: Width, Symmetric, Lock, limits, Profile Center,
// Hinge, Slot and the motion mates (Gear, Rack Pinion, Screw, Linear Coupler).
import { beforeAll, describe, expect, it } from 'vitest';
import { arrangeWidthPicks, assemblyDeps, mateEndGeo, mateLabel, mateName, oppositeFace, solveAssembly, widthFaceLookingAway, type GetBuilt } from './assembly';
import { buildPart, type BuiltPart } from './build';
import { newAssembly, newPart, newProject, type AssemblyDoc, type Component, type EdgeSig, type FaceSig, type Feature, type GeoRef, type Mate, type MateEnd, type PartDoc, type Project } from './doc';
import { checkPick, endsFromPicks, MATE_GROUPS, MATE_SPECS, picksOf } from './mateSpecs';
import { qFromAxisAngle, qMul, qRotate, type Quat, type Vec3 } from './quat';
import { addCircle, addRectangle, emptySketch, ORIGIN } from './sketch/edit';
import { loadTestKernel } from './testKernel';

beforeAll(loadTestKernel, 60_000);

const cache = new Map<string, BuiltPart>();
const getBuilt = ((part: PartDoc, cfg?: string) => {
  const k = `${part.id}:${cfg ?? ''}`;
  if (!cache.has(k)) cache.set(k, buildPart(part, { configId: cfg }));
  return cache.get(k)!;
}) satisfies GetBuilt;

function block(project: Project, name: string, w: number, h: number, d: number, extra: Feature[] = []): PartDoc {
  const p = newPart(project, name);
  let sk = emptySketch('sk', 'Sketch1', { kind: 'std', which: 'front' });
  [sk] = addRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x: w, y: h });
  const part: PartDoc = { ...p, features: [sk, { type: 'extrude', id: 'ex', name: 'Boss-Extrude1', op: 'boss', sketchId: 'sk', end: 'blind', depth: d }, ...extra] };
  project.docs.push(part);
  return part;
}

/** A round peg standing along Y, radius r. */
function peg(project: Project, name: string, r: number, h: number): PartDoc {
  const p = newPart(project, name);
  let sk = emptySketch('ps', 'Sketch1', { kind: 'std', which: 'top' });
  [sk] = addCircle(sk, { x: 0, y: 0, id: ORIGIN }, r);
  const part: PartDoc = { ...p, features: [sk, { type: 'extrude', id: 'ex', name: 'Boss-Extrude1', op: 'boss', sketchId: 'ps', end: 'blind', depth: h }] };
  project.docs.push(part);
  return part;
}

const face = (part: PartDoc, n: Vec3): FaceSig => {
  const f = getBuilt(part).faces.find((x) => x.sig.kind === 'plane' && x.sig.n.every((c, i) => Math.abs(c - n[i]) < 1e-6));
  if (!f) throw new Error(`no face ${n}`);
  return f.sig;
};
const round = (part: PartDoc, at?: (p: Vec3) => boolean): FaceSig => {
  const f = getBuilt(part).faces.find((x) => x.sig.kind === 'cylinder' && (!at || at(x.sig.p)));
  if (!f) throw new Error('no round face');
  return f.sig;
};
const edgeAlong = (part: PartDoc, d: Vec3): EdgeSig => {
  const e = getBuilt(part).edges.find((x) => x.sig.kind === 'line' && Math.abs(Math.abs((x.sig.b[0] - x.sig.a[0]) * d[0] + (x.sig.b[1] - x.sig.a[1]) * d[1] + (x.sig.b[2] - x.sig.a[2]) * d[2]) - Math.hypot(x.sig.b[0] - x.sig.a[0], x.sig.b[1] - x.sig.a[1], x.sig.b[2] - x.sig.a[2])) < 1e-6);
  if (!e) throw new Error('no edge');
  return e.sig;
};

const comp = (id: string, part: PartDoc, pos: Vec3 = [0, 0, 0], fixed = false, quat: Quat = [0, 0, 0, 1]): Component => ({ id, ref: part.id, pos, quat, fixed });
const onFace = (c: string, sig: FaceSig): MateEnd => ({ path: [c], ref: { t: 'face', sig } });
const on = (c: string, ref: GeoRef): MateEnd => ({ path: [c], ref });
const asmOf = (project: Project, components: Component[], mates: Mate[]): AssemblyDoc => ({ ...newAssembly(project), components, mates });
const poseOf = (c: Component) => ({ pos: c.pos, quat: c.quat });

describe('Width mate', () => {
  // Two 18 mm panels 400 mm apart, and a 300 mm drawer box between them.
  const setup = (extra: Partial<Mate> = {}, drawerAt: Vec3 = [700, 55, -20], quat: Quat = [0, 0, 0, 1]) => {
    const project = newProject();
    const panel = block(project, 'panel', 18, 500, 400);
    const drawer = block(project, 'drawer', 300, 150, 380);
    const width: Mate = {
      id: 'w',
      name: 'Width1',
      type: 'width',
      a: onFace('p1', face(panel, [1, 0, 0])),
      a2: onFace('p2', face(panel, [-1, 0, 0])),
      b: onFace('d', face(drawer, [-1, 0, 0])),
      b2: onFace('d', face(drawer, [1, 0, 0])),
      ...extra,
    };
    const asm = asmOf(project, [comp('p1', panel, [0, 0, 0], true), comp('p2', panel, [418, 0, 0], true), comp('d', drawer, drawerAt, false, quat)], [width]);
    return { project, asm, out: solveAssembly(project, asm, getBuilt) };
  };

  it('centers the drawer between the two panels and leaves it free to slide in and out', () => {
    const { out } = setup();
    expect(out.status.w).toBe('ok');
    // 18 + (400 - 300) / 2 = 68: the same 50 mm gap on each side.
    expect(out.components[2].pos[0]).toBeCloseTo(68, 6);
    // Height and depth are not the Width mate's business.
    expect(out.components[2].pos[1]).toBeCloseTo(55, 6);
    expect(out.components[2].pos[2]).toBeCloseTo(-20, 6);
  });

  it('squares up a drawer that was turned', () => {
    const { out } = setup({}, [500, 0, 0], qFromAxisAngle([0, 1, 0], 25));
    expect(out.status.w).toBe('ok');
    const q = out.components[2].quat;
    const x = qRotate(q, [1, 0, 0]);
    expect(Math.abs(x[0])).toBeCloseTo(1, 6);
  });

  it('Dimension and Percent place it off centre', () => {
    // 1/8" (3.175 mm) from the first panel to the drawer's near side.
    expect(setup({ constraint: 'dimension', value: 3.175 }).out.components[2].pos[0]).toBeCloseTo(18 + 3.175, 6);
    // The middle of the drawer a quarter of the way across: 18 + 100 - 150.
    expect(setup({ constraint: 'percent', value: 25 }).out.components[2].pos[0]).toBeCloseTo(-32, 6);
  });

  it('Free only keeps the drawer inside the opening', () => {
    expect(setup({ constraint: 'free' }, [700, 0, 0]).out.components[2].pos[0]).toBeCloseTo(118, 6);
    expect(setup({ constraint: 'free' }, [-90, 0, 0]).out.components[2].pos[0]).toBeCloseTo(18, 6);
    const inside = setup({ constraint: 'free' }, [40, 0, 0]);
    expect(inside.out.components[2].pos[0]).toBeCloseTo(40, 6);
    expect(inside.out.status.w).toBe('ok');
  });

  it('works with a Coincident mate for the front and reports all components in the tree label', () => {
    const { project, asm } = setup();
    const panel = project.docs[0] as PartDoc;
    const drawer = project.docs[1] as PartDoc;
    const flush: Mate = { id: 'c', name: 'Coincident1', type: 'coincident', a: onFace('d', face(drawer, [0, 0, 1])), b: onFace('p1', face(panel, [0, 0, 1])), aligned: true };
    const both = { ...asm, mates: [...asm.mates, flush] };
    const out = solveAssembly(project, both, getBuilt);
    expect(out.status).toEqual({ w: 'ok', c: 'ok' });
    expect(out.components[2].pos[0]).toBeCloseTo(68, 6);
    expect(out.components[2].pos[2]).toBeCloseTo(20, 6);
    expect(mateLabel(project, both, both.mates[0])).toBe('Width1 (panel<1>, panel<2>, drawer<1>)');
  });

  it('moves the opening instead when the tab is the fixed one', () => {
    const project = newProject();
    // One U-shaped carcass stands in for the opening: use a single wide block with two inner faces faked by its outer faces.
    const frame = block(project, 'frame', 400, 100, 100);
    const rail = block(project, 'rail', 100, 20, 20);
    const m: Mate = {
      id: 'w',
      name: 'Width1',
      type: 'width',
      a: onFace('f', face(frame, [-1, 0, 0])),
      a2: onFace('f', face(frame, [1, 0, 0])),
      b: onFace('r', face(rail, [-1, 0, 0])),
      b2: onFace('r', face(rail, [1, 0, 0])),
    };
    const out = solveAssembly(project, asmOf(project, [comp('r', rail, [0, 0, 0], true), comp('f', frame, [900, 7, 9])], [m]), getBuilt);
    expect(out.status.w).toBe('ok');
    expect(out.components[1].pos).toEqual([-150, 7, 9]);
  });
});

describe('Width mate picks', () => {
  it('finds the other side of a panel, and which of two same-way faces is the outside one', () => {
    const project = newProject();
    const panel = block(project, 'panel', 18, 500, 400);
    const other = oppositeFace(getBuilt(panel), { t: 'face', sig: face(panel, [1, 0, 0]) });
    expect(other?.t === 'face' && other.sig.n[0]).toBe(-1);
    expect(oppositeFace(getBuilt(panel), { t: 'origin' })).toBeNull();
    // Left panel's right face (inside) and right panel's right face (outside): the second one looks away.
    expect(widthFaceLookingAway({ t: 'plane', p: [18, 0, 0], n: [1, 0, 0] }, { t: 'plane', p: [436, 0, 0], n: [1, 0, 0] })).toBe(1);
    expect(widthFaceLookingAway({ t: 'plane', p: [0, 0, 0], n: [-1, 0, 0] }, { t: 'plane', p: [418, 0, 0], n: [-1, 0, 0] })).toBe(0);
    // Faces that look at each other are left alone.
    expect(widthFaceLookingAway({ t: 'plane', p: [18, 0, 0], n: [1, 0, 0] }, { t: 'plane', p: [418, 0, 0], n: [-1, 0, 0] })).toBeNull();
  });
});

describe('Width mate centering one part on another', () => {
  it('puts a sink in the middle of a countertop', () => {
    const project = newProject();
    const top = block(project, 'top', 1200, 30, 500);
    const sink = block(project, 'sink', 400, 150, 300);
    const m: Mate = { id: 'w', name: 'Width1', type: 'width', a: onFace('t', face(top, [-1, 0, 0])), a2: onFace('t', face(top, [1, 0, 0])), b: onFace('s', face(sink, [-1, 0, 0])), b2: onFace('s', face(sink, [1, 0, 0])) };
    const out = solveAssembly(project, asmOf(project, [comp('t', top, [0, 0, 0], true), comp('s', sink, [-900, 200, 40])], [m]), getBuilt);
    expect(out.status.w).toBe('ok');
    expect(out.components[1].pos).toEqual([400, 200, 40]);
    // Front to back as well, with a second Width mate.
    const m2: Mate = { ...m, id: 'w2', name: 'Width2', a: onFace('t', face(top, [0, 0, -1])), a2: onFace('t', face(top, [0, 0, 1])), b: onFace('s', face(sink, [0, 0, -1])), b2: onFace('s', face(sink, [0, 0, 1])) };
    const both = solveAssembly(project, asmOf(project, [comp('t', top, [0, 0, 0], true), comp('s', sink, [-900, 200, 40])], [m, m2]), getBuilt);
    expect(both.status).toEqual({ w: 'ok', w2: 'ok' });
    expect(both.components[1].pos).toEqual([400, 200, 100]);
  });
});

describe('Width mate in any picking order', () => {
  const pl = (comp: string, x: number, nx: number) => ({ comp, geo: { t: 'plane' as const, p: [x, 0, 0] as Vec3, n: [nx, 0, 0] as Vec3 } });
  // A drawer sitting out in front (x 600..962), and panels with inside faces at x = 418 and 782.
  const dL = pl('d', 600, -1);
  const dR = pl('d', 962, 1);
  const p1 = pl('p1', 418, 1);
  const p2 = pl('p2', 782, -1);

  it('drawer faces first, then the panels', () => {
    expect(arrangeWidthPicks([dL, dR])).toMatchObject({ ok: false, more: expect.stringMatching(/each side of the opening/) });
    expect(arrangeWidthPicks([dL, dR, p2])).toMatchObject({ ok: false, more: expect.stringMatching(/other side/) });
    expect(arrangeWidthPicks([dL, dR, p2, p1])).toEqual({ ok: true, width: [2, 3], tab: [0, 1] });
  });

  it('panels first, or all mixed up', () => {
    expect(arrangeWidthPicks([p1, p2, dL, dR])).toEqual({ ok: true, width: [0, 1], tab: [2, 3] });
    expect(arrangeWidthPicks([p1, dR, p2, dL])).toEqual({ ok: true, width: [0, 2], tab: [1, 3] });
  });

  it('one face on each of three parts: the last one clicked is the tab', () => {
    expect(arrangeWidthPicks([p1, p2])).toMatchObject({ ok: false, more: expect.stringMatching(/goes in the middle/) });
    expect(arrangeWidthPicks([p1, p2, dR])).toEqual({ ok: true, width: [0, 1], tab: [2] });
  });

  it('an opening cut in one part, and a round tab', () => {
    const n1 = pl('f', 0, 1);
    const n2 = pl('f', 400, -1);
    expect(arrangeWidthPicks([n1, n2])).toMatchObject({ ok: false, more: expect.stringMatching(/goes in the opening/) });
    expect(arrangeWidthPicks([dR, n1, n2])).toEqual({ ok: true, width: [1, 2], tab: [0] });
    const peg = { comp: 'g', geo: { t: 'line' as const, p: [900, 0, 0] as Vec3, d: [0, 1, 0] as Vec3, r: 5 } };
    expect(arrangeWidthPicks([peg, p1, p2])).toEqual({ ok: true, width: [1, 2], tab: [0] });
  });

  it('the outside faces of two parts center the narrower one on the wider one', () => {
    // A sink 400 wide and a countertop 1200 wide, either one first.
    const s1 = pl('sink', 2000, -1);
    const s2 = pl('sink', 2400, 1);
    const t1 = pl('top', 0, -1);
    const t2 = pl('top', 1200, 1);
    expect(arrangeWidthPicks([s1, s2, t1])).toMatchObject({ ok: false, more: expect.stringMatching(/same face again/) });
    expect(arrangeWidthPicks([s1, s2, t1, t2])).toEqual({ ok: true, width: [2, 3], tab: [0, 1], on: true });
    expect(arrangeWidthPicks([t1, t2, s2, s1])).toEqual({ ok: true, width: [0, 1], tab: [2, 3], on: true });
  });

  it('turns down picks that cannot make a Width mate', () => {
    expect(arrangeWidthPicks([p1, { comp: 'p2', geo: { t: 'plane', p: [0, 0, 0], n: [0, 1, 0] } }])).toMatchObject({ ok: false, bad: expect.stringMatching(/parallel/) });
    // A part turned a few degrees is still fine: the mate squares it up.
    const c = Math.cos((8 * Math.PI) / 180);
    const sn = Math.sin((8 * Math.PI) / 180);
    const tilt = (comp: string, x: number, sign: number) => ({ comp, geo: { t: 'plane' as const, p: [x, 0, 0] as Vec3, n: [sign * c, 0, sign * sn] as Vec3 } });
    expect(arrangeWidthPicks([tilt('d', 600, -1), tilt('d', 962, 1), p1, p2])).toEqual({ ok: true, width: [2, 3], tab: [0, 1] });
    expect(arrangeWidthPicks([p1, p2, dL, dR, pl('x', 0, 1)])).toMatchObject({ ok: false, bad: expect.any(String) });
  });
});

describe('Symmetric mate', () => {
  it('mirrors one block across the Right Plane of a fixed part', () => {
    const project = newProject();
    const base = block(project, 'base', 10, 10, 10);
    const b = block(project, 'b', 30, 30, 30);
    const plane: GeoRef = { t: 'plane', plane: { kind: 'std', which: 'right' } };
    const m: Mate = { id: 's', name: 'Symmetric1', type: 'symmetric', a2: on('base', plane), a: onFace('l', face(b, [-1, 0, 0])), b: onFace('r', face(b, [1, 0, 0])) };
    const asm = asmOf(project, [comp('base', base, [0, 0, 0], true), comp('r', b, [50, 0, 0], true), comp('l', b, [-300, 44, 0])], [m]);
    const out = solveAssembly(project, asm, getBuilt);
    expect(out.status.s).toBe('ok');
    // r's right face is at x = 80, so l's left face goes to x = -80.
    expect(out.components[2].pos[0]).toBeCloseTo(-80, 6);
    expect(out.components[2].pos[1]).toBeCloseTo(44, 6);
  });
});

describe('Lock mate', () => {
  it('keeps two components as they were to each other', () => {
    const project = newProject();
    const a = block(project, 'a', 50, 50, 50);
    const b = block(project, 'b', 20, 20, 20);
    const was = [comp('a', a, [0, 0, 0], true), comp('b', b, [70, 10, 5])];
    const m: Mate = { id: 'l', name: 'Lock1', type: 'lock', a: onFace('a', face(a, [1, 0, 0])), b: onFace('b', face(b, [1, 0, 0])), ref: { a: poseOf(was[0]), b: poseOf(was[1]) } };
    // The fixed one is moved and turned a quarter turn about Y: the locked one goes with it.
    const turned = qFromAxisAngle([0, 1, 0], 90);
    const asm = asmOf(project, [{ ...was[0], pos: [100, 0, 0], quat: turned }, was[1]], [m]);
    const out = solveAssembly(project, asm, getBuilt);
    expect(out.status.l).toBe('ok');
    const want = qRotate(turned, [70, 10, 5]);
    expect(out.components[1].pos[0]).toBeCloseTo(100 + want[0], 5);
    expect(out.components[1].pos[1]).toBeCloseTo(want[1], 5);
    expect(out.components[1].pos[2]).toBeCloseTo(want[2], 5);
  });
});

describe('Limit mates', () => {
  const setup = (y: number) => {
    const project = newProject();
    const a = block(project, 'a', 100, 20, 100);
    const b = block(project, 'b', 30, 30, 30);
    const m: Mate = { id: 'm', name: 'LimitDistance1', type: 'limitDistance', a: onFace('b', face(b, [0, -1, 0])), b: onFace('a', face(a, [0, 1, 0])), min: 10, max: 50 };
    return solveAssembly(project, asmOf(project, [comp('a', a, [0, 0, 0], true), comp('b', b, [40, y, 35])], [m]), getBuilt);
  };
  it('Limit Distance pulls a part back inside the range and otherwise leaves it alone', () => {
    expect(setup(220).components[1].pos[1]).toBeCloseTo(70, 6);
    expect(setup(22).components[1].pos[1]).toBeCloseTo(30, 6);
    const inside = setup(45);
    expect(inside.components[1].pos[1]).toBeCloseTo(45, 6);
    expect(inside.status.m).toBe('ok');
  });

  it('Limit Angle stops a door at its widest', () => {
    const project = newProject();
    const a = block(project, 'a', 100, 20, 100);
    const b = block(project, 'b', 30, 30, 30);
    const m: Mate = { id: 'm', name: 'LimitAngle1', type: 'limitAngle', a: onFace('b', face(b, [1, 0, 0])), b: onFace('a', face(a, [1, 0, 0])), min: 0, max: 90 };
    const at = (deg: number) => solveAssembly(project, asmOf(project, [comp('a', a, [0, 0, 0], true), comp('b', b, [200, 0, 0], false, qFromAxisAngle([0, 1, 0], deg))], [m]), getBuilt).components[1].quat;
    const angle = (q: Quat) => (Math.acos(qRotate(q, [1, 0, 0])[0]) * 180) / Math.PI;
    expect(angle(at(40))).toBeCloseTo(40, 3);
    expect(angle(at(130))).toBeCloseTo(90, 3);
  });
});

describe('Profile Center mate', () => {
  it('centres a small block on the top of a big one', () => {
    const project = newProject();
    const a = block(project, 'a', 100, 20, 60);
    const b = block(project, 'b', 30, 30, 30);
    const m: Mate = { id: 'm', name: 'ProfileCenter1', type: 'profileCenter', a: onFace('b', face(b, [0, -1, 0])), b: onFace('a', face(a, [0, 1, 0])) };
    const out = solveAssembly(project, asmOf(project, [comp('a', a, [0, 0, 0], true), comp('b', b, [300, 200, 100])], [m]), getBuilt);
    expect(out.status.m).toBe('ok');
    expect(out.components[1].pos).toEqual([35, 20, 15]);
    const off = solveAssembly(project, asmOf(project, [comp('a', a, [0, 0, 0], true), comp('b', b, [300, 200, 100])], [{ ...m, value: 5 }]), getBuilt);
    expect(off.components[1].pos).toEqual([35, 25, 15]);
  });
});

describe('Hinge and Slot mates', () => {
  const plateWithHoles = (project: Project) => {
    let holes = emptySketch('hs', 'Sketch2', { kind: 'std', which: 'front' });
    [holes] = addCircle(holes, { x: 30, y: 40 }, 6);
    [holes] = addCircle(holes, { x: 70, y: 40 }, 6);
    return block(project, 'plate', 100, 80, 15, [holes, { type: 'extrude', id: 'cut', name: 'Cut-Extrude1', op: 'cut', sketchId: 'hs', end: 'throughAll', depth: 1, flip: true }]);
  };

  it('Hinge is a concentric and a coincident mate in one', () => {
    const project = newProject();
    const plate = plateWithHoles(project);
    const pin = peg(project, 'pin', 6, 40);
    expect(getBuilt(plate).errors).toEqual({});
    const m: Mate = {
      id: 'h',
      name: 'Hinge1',
      type: 'hinge',
      a: onFace('g', round(pin)),
      b: onFace('p', round(plate, (p) => p[0] < 50)),
      a2: onFace('g', face(pin, [0, -1, 0])),
      b2: onFace('p', face(plate, [0, 0, -1])),
      aligned: true,
    };
    const asm = asmOf(project, [comp('p', plate, [0, 0, 0], true), comp('g', pin, [200, 50, 90])], [m]);
    const out = solveAssembly(project, asm, getBuilt);
    expect(out.status.h).toBe('ok');
    const axis = mateEndGeo(project, { ...asm, components: out.components }, m.a, getBuilt)!;
    expect(axis.t === 'line' && Math.abs(axis.d[2])).toBeCloseTo(1, 6);
    expect(axis.p[0]).toBeCloseTo(30, 5);
    expect(axis.p[1]).toBeCloseTo(40, 3);
  });

  it('Slot keeps a pin between the two rounded ends', () => {
    const project = newProject();
    const plate = plateWithHoles(project);
    const pin = peg(project, 'pin', 4, 40);
    const m: Mate = { id: 's', name: 'Slot1', type: 'slot', a: onFace('g', round(pin)), b: onFace('p', round(plate, (p) => p[0] < 50)), b2: onFace('p', round(plate, (p) => p[0] > 50)) };
    const where = (extra: Partial<Mate>, x: number) => {
      const asm = asmOf(project, [comp('p', plate, [0, 0, 0], true), comp('g', pin, [x, 300, 90])], [{ ...m, ...extra }]);
      const out = solveAssembly(project, asm, getBuilt);
      expect(out.status.s).toBe('ok');
      const axis = mateEndGeo(project, { ...asm, components: out.components }, m.a, getBuilt)!;
      expect(axis.p[1]).toBeCloseTo(40, 3);
      return axis.p[0];
    };
    expect(where({}, 200)).toBeCloseTo(70, 5);
    expect(where({}, 55)).toBeCloseTo(55, 5);
    expect(where({}, -40)).toBeCloseTo(30, 5);
    expect(where({ constraint: 'centered' }, 200)).toBeCloseTo(50, 5);
    expect(where({ constraint: 'dimension', value: 10 }, 200)).toBeCloseTo(40, 3);
    expect(where({ constraint: 'percent', value: 75 }, 200)).toBeCloseTo(60, 5);
  });
});

describe('motion mates', () => {
  const spin = (c: Component, deg: number): Component => ({ ...c, quat: qMul(qFromAxisAngle([0, 1, 0], deg), c.quat) });
  const turnOf = (q: Quat) => {
    const x = qRotate(q, [1, 0, 0]);
    return (Math.atan2(-x[2], x[0]) * 180) / Math.PI;
  };

  it('Gear: the second gear turns the other way by the ratio, and follows the one being dragged', () => {
    const project = newProject();
    const big = peg(project, 'big', 40, 10);
    const small = peg(project, 'small', 20, 10);
    const was = [comp('a', big, [0, 0, 0]), comp('b', small, [60, 0, 0])];
    const m: Mate = { id: 'g', name: 'GearMate1', type: 'gear', a: onFace('a', round(big)), b: onFace('b', round(small)), ratio: [80, 40], ref: { a: poseOf(was[0]), b: poseOf(was[1]) } };
    const asm = asmOf(project, [spin(was[0], 20), was[1]], [m]);
    const out = solveAssembly(project, asm, getBuilt, 'a');
    expect(out.status.g).toBe('ok');
    expect(turnOf(out.components[0].quat)).toBeCloseTo(20, 3);
    expect(turnOf(out.components[1].quat)).toBeCloseTo(-40, 3);
    expect(out.components[1].pos).toEqual([60, 0, 0]);
    // Reverse: both turn the same way (a belt).
    const belt = solveAssembly(project, { ...asm, mates: [{ ...m, reverse: true }] }, getBuilt, 'a');
    expect(turnOf(belt.components[1].quat)).toBeCloseTo(40, 3);
    // Dragging the small one drives the big one.
    const back = solveAssembly(project, asmOf(project, [was[0], spin(was[1], 30)], [m]), getBuilt, 'b');
    expect(turnOf(back.components[0].quat)).toBeCloseTo(-15, 3);
  });

  it('Rack Pinion: the rack travels the pinion rim', () => {
    const project = newProject();
    const pinion = peg(project, 'pinion', 10, 10);
    const rack = block(project, 'rack', 200, 10, 10);
    const was = [comp('r', rack, [0, 0, 10]), comp('p', pinion, [50, 0, 0])];
    const m: Mate = { id: 'rp', name: 'RackPinionMate1', type: 'rackPinion', a: on('r', { t: 'edge', sig: edgeAlong(rack, [1, 0, 0]) }), b: onFace('p', round(pinion)), value: 20, ref: { a: poseOf(was[0]), b: poseOf(was[1]) } };
    const out = solveAssembly(project, asmOf(project, [was[0], spin(was[1], 90)], [m]), getBuilt, 'p');
    expect(out.status.rp).toBe('ok');
    expect(Math.abs(out.components[0].pos[0])).toBeCloseTo((Math.PI / 2) * 10, 5);
    // And the other way round: slide the rack, the pinion turns.
    const other = solveAssembly(project, asmOf(project, [{ ...was[0], pos: [31.4159265, 0, 10] }, was[1]], [m]), getBuilt, 'r');
    expect(Math.abs(turnOf(other.components[1].quat))).toBeCloseTo(180, 3);
  });

  it('Screw: turning the nut moves it along the bolt', () => {
    const project = newProject();
    const bolt = peg(project, 'bolt', 5, 100);
    const nut = peg(project, 'nut', 9, 8);
    const was = [comp('b', bolt, [0, 0, 0], true), comp('n', nut, [0, 20, 0])];
    const m: Mate = { id: 's', name: 'Screw1', type: 'screw', a: onFace('n', round(nut)), b: onFace('b', round(bolt)), value: 2, ref: { a: poseOf(was[1]), b: poseOf(was[0]) } };
    const out = solveAssembly(project, asmOf(project, [was[0], spin(was[1], 90)], [m]), getBuilt, 'n');
    expect(out.status.s).toBe('ok');
    expect(Math.abs(out.components[1].pos[1] - 20)).toBeCloseTo(0.5, 5);
    expect(out.components[1].pos[0]).toBeCloseTo(0, 6);
    // The nut is also pulled onto the bolt's axis.
    const off = solveAssembly(project, asmOf(project, [was[0], { ...was[1], pos: [30, 20, 4] }], [m]), getBuilt);
    expect(off.components[1].pos[0]).toBeCloseTo(0, 6);
    expect(off.components[1].pos[2]).toBeCloseTo(0, 6);
  });

  it('Linear/Linear Coupler: one slides twice as far as the other', () => {
    const project = newProject();
    const a = block(project, 'a', 100, 10, 10);
    const b = block(project, 'b', 10, 100, 10);
    const was = [comp('a', a, [0, 0, 0]), comp('b', b, [0, 0, 50])];
    const m: Mate = {
      id: 'l',
      name: 'LinearCoupler1',
      type: 'linearCoupler',
      a: on('a', { t: 'edge', sig: edgeAlong(a, [1, 0, 0]) }),
      b: on('b', { t: 'edge', sig: edgeAlong(b, [0, 1, 0]) }),
      ratio: [1, 2],
      ref: { a: poseOf(was[0]), b: poseOf(was[1]) },
    };
    const out = solveAssembly(project, asmOf(project, [{ ...was[0], pos: [15, 0, 0] }, was[1]], [m]), getBuilt, 'a');
    expect(out.status.l).toBe('ok');
    expect(Math.abs(out.components[1].pos[1])).toBeCloseTo(30, 5);
  });
});

describe('mate catalogue', () => {
  it('lists every mate once, in SolidWorks groups', () => {
    const listed = MATE_GROUPS.flatMap((g) => g.types);
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.sort()).toEqual(Object.keys(MATE_SPECS).sort());
    for (const g of MATE_GROUPS) for (const t of g.types) expect(MATE_SPECS[t].group).toBe(g.id);
  });

  it('checks the picks of a Width mate and maps them onto the mate', () => {
    const end = (c: string): MateEnd => ({ path: [c], ref: { t: 'origin' } });
    expect(checkPick('width', [end('p1')], end('p2'))).toBeNull();
    expect(checkPick('width', [end('p1'), end('p2')], end('p2'))).toMatch(/different component/);
    expect(checkPick('width', [end('p1'), end('p2'), end('d')], end('x'))).toMatch(/same component/);
    expect(checkPick(null, [end('a')], end('a'))).toMatch(/different component/);
    expect(endsFromPicks('width', [end('p1'), end('p2')])).toBeNull();
    const ends = endsFromPicks('width', [end('p1'), end('p2'), end('d'), end('d')])!;
    expect([ends.a.path[0], ends.a2!.path[0], ends.b.path[0], ends.b2!.path[0]]).toEqual(['p1', 'p2', 'd', 'd']);
    const sym = endsFromPicks('symmetric', [end('plane'), end('l'), end('r')])!;
    expect(sym.a2!.path[0]).toBe('plane');
    expect(picksOf({ id: 'm', name: 'm', type: 'symmetric', ...sym }).map((e) => e.path[0])).toEqual(['plane', 'l', 'r']);
  });

  it('names mates the SolidWorks way', () => {
    const asm = newAssembly(newProject());
    expect(mateName(asm, 'width')).toBe('Width1');
    expect(mateName(asm, 'limitDistance')).toBe('LimitDistance1');
    expect(mateName(asm, 'coincident')).toBe('Coincident1');
  });
});

describe('settling long chains and loops', () => {
  it('a row of twelve blocks listed back to front settles in one solve', () => {
    const project = newProject();
    const b = block(project, 'Block', 50, 30, 20);
    const n = 12;
    const comps: Component[] = [];
    const mates: Mate[] = [];
    for (let i = 0; i < n; i++) comps.push(comp(`c${i}`, b, [i === 0 ? 0 : 500 + i * 37, i * 11, i * 7], i === 0));
    for (let i = 1; i < n; i++) mates.push({ id: `m${i}`, name: `Coincident${i}`, type: 'coincident', a: onFace(`c${i}`, face(b, [-1, 0, 0])), b: onFace(`c${i - 1}`, face(b, [1, 0, 0])) });
    // The last block in the row comes first in the tree: each one waits on the one after it.
    const asm = asmOf(project, [...comps].reverse(), mates);
    const out = solveAssembly(project, asm, getBuilt);
    expect(Object.values(out.status).every((s) => s === 'ok')).toBe(true);
    const x = (id: string) => out.components.find((c) => c.id === id)!.pos[0];
    for (let i = 1; i < n; i++) expect(x(`c${i}`)).toBeCloseTo(50 * i, 5);
  });

  it('lists what an assembly depends on, through sub-assemblies', () => {
    const project = newProject();
    const a = block(project, 'A', 50, 30, 20);
    const b = block(project, 'B', 50, 30, 20);
    const other = block(project, 'Other', 10, 10, 10);
    const sub = asmOf(project, [comp('s1', b)], []);
    project.docs.push(sub);
    const top = asmOf(project, [comp('t1', a), { ...comp('t2', a), ref: sub.id }], []);
    project.docs.push(top);
    const deps = assemblyDeps(project, top);
    expect(deps).toContain(top);
    expect(deps).toContain(sub);
    expect(deps).toContain(a);
    expect(deps).toContain(b);
    expect(deps).not.toContain(other);
  });
});
