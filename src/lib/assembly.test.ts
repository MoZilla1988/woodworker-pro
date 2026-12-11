// Mates on real solids: the lesson's box and lid, a concentric peg, and distance.
import { beforeAll, describe, expect, it } from 'vitest';
import { instances, mateEndGeo, poseApply, solveAssembly, type GetBuilt } from './assembly';
import { buildPart, type BuiltPart } from './build';
import { newAssembly, newPart, newProject, type AssemblyDoc, type Component, type Feature, type FaceSig, type Mate, type PartDoc, type Project } from './doc';
import { qFromAxisAngle, type Vec3 } from './quat';
import { addCircle, addRectangle, emptySketch, ORIGIN } from './sketch/edit';
import { loadTestKernel } from './testKernel';

beforeAll(loadTestKernel, 60_000);

const cache = new Map<string, BuiltPart>();
const getBuiltMaybe: GetBuilt = (part, cfg) => {
  const k = `${part.id}:${cfg ?? ''}`;
  if (!cache.has(k)) cache.set(k, buildPart(part, { configId: cfg }));
  return cache.get(k)!;
};
const getBuilt = (part: PartDoc, cfg?: string) => getBuiltMaybe(part, cfg)!;

function block(project: Project, name: string, w: number, h: number, d: number, extra: Feature[] = []): PartDoc {
  const p = newPart(project, name);
  let sk = emptySketch('sk', 'Sketch1', { kind: 'std', which: 'front' });
  [sk] = addRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x: w, y: h });
  return { ...p, features: [sk, { type: 'extrude', id: 'ex', name: 'Boss-Extrude1', op: 'boss', sketchId: 'sk', end: 'blind', depth: d }, ...extra] };
}

const face = (part: PartDoc, n: Vec3, at?: (p: Vec3) => boolean): FaceSig => {
  const f = getBuilt(part).faces.find((x) => x.sig.kind === 'plane' && x.sig.n.every((c, i) => Math.abs(c - n[i]) < 1e-6) && (!at || at(x.sig.p)));
  if (!f) throw new Error(`no face ${n}`);
  return f.sig;
};

const comp = (id: string, ref: string, pos: Vec3 = [0, 0, 0], fixed = false): Component => ({ id, ref, pos, quat: [0, 0, 0, 1], fixed });
const mate = (id: string, type: Mate['type'], a: [string, FaceSig], b: [string, FaceSig], extra: Partial<Mate> = {}): Mate => ({
  id,
  name: id,
  type,
  a: { path: [a[0]], ref: { t: 'face', sig: a[1] } },
  b: { path: [b[0]], ref: { t: 'face', sig: b[1] } },
  ...extra,
});

describe('solveAssembly', () => {
  it('puts the lid on the box with three coincident mates', () => {
    const project = newProject();
    const box = block(project, 'box', 100, 100, 100);
    const lid = block(project, 'lid', 100, 100, 10);
    project.docs.push(box, lid);
    let asm: AssemblyDoc = newAssembly(project, 'box_with_lid');
    asm = {
      ...asm,
      components: [comp('b', box.id, [0, 0, 0], true), { ...comp('l', lid.id, [180, 40, 30]), quat: qFromAxisAngle([0, 1, 0], 70) }],
      mates: [
        // lid's back face onto the box's front face
        mate('m1', 'coincident', ['l', face(lid, [0, 0, -1])], ['b', face(box, [0, 0, 1])]),
        // sides flush
        mate('m2', 'coincident', ['l', face(lid, [-1, 0, 0])], ['b', face(box, [-1, 0, 0])], { aligned: true }),
        mate('m3', 'coincident', ['l', face(lid, [0, 1, 0])], ['b', face(box, [0, 1, 0])], { aligned: true }),
      ],
    };
    const out = solveAssembly(project, asm, getBuilt);
    expect(Object.values(out.status)).toEqual(['ok', 'ok', 'ok']);
    const l = out.components[1];
    expect(l.pos[0]).toBeCloseTo(0, 5);
    expect(l.pos[1]).toBeCloseTo(0, 5);
    expect(l.pos[2]).toBeCloseTo(100, 5);
    expect(Math.abs(l.quat[3])).toBeCloseTo(1, 6);
    // The fixed box never moves.
    expect(out.components[0]).toBe(asm.components[0]);
    const solved = { ...asm, components: out.components };
    const inst = instances(project, solved);
    expect(inst).toHaveLength(2);
    expect(poseApply(inst[1].pose, [100, 100, 10])).toEqual([100, 100, 110]);
  });

  it('one coincident mate leaves the part free to slide, and a distance mate holds a gap', () => {
    const project = newProject();
    const a = block(project, 'a', 100, 20, 100);
    const b = block(project, 'b', 30, 30, 30);
    project.docs.push(a, b);
    const asm: AssemblyDoc = {
      ...newAssembly(project),
      components: [comp('a', a.id, [0, 0, 0], true), comp('b', b.id, [40, 200, 35])],
      mates: [mate('m1', 'distance', ['b', face(b, [0, -1, 0])], ['a', face(a, [0, 1, 0])], { value: 12 })],
    };
    const out = solveAssembly(project, asm, getBuilt);
    expect(out.status.m1).toBe('ok');
    expect(out.components[1].pos).toEqual([40, 32, 35]);
  });

  it('a distance mate between faces that look the same way holds, whichever part was clicked first', () => {
    const project = newProject();
    const a = block(project, 'a', 120, 18, 80);
    const b = block(project, 'b', 80, 18, 80);
    project.docs.push(a, b);
    for (const fixedFirst of [true, false]) {
      const ends: [[string, FaceSig], [string, FaceSig]] = [
        ['a', face(a, [1, 0, 0])],
        ['b', face(b, [1, 0, 0])],
      ];
      const asm: AssemblyDoc = {
        ...newAssembly(project),
        components: [comp('a', a.id, [0, 0, 0], true), comp('b', b.id, [160, 5, 3])],
        mates: [mate('m1', 'distance', fixedFirst ? ends[0] : ends[1], fixedFirst ? ends[1] : ends[0], { value: 50, aligned: true })],
      };
      const out = solveAssembly(project, asm, getBuilt);
      expect(out.status.m1).toBe('ok');
      // b's right face ends 50 mm beyond a's right face (x = 120).
      expect(out.components[1].pos[0] + 80).toBeCloseTo(170, 6);
    }
  });

  it('concentric and coincident seat a peg in a hole', () => {
    const project = newProject();
    let hole = emptySketch('hs', 'Sketch2', { kind: 'std', which: 'front' });
    [hole] = addCircle(hole, { x: 30, y: 40 }, 6);
    const plate = block(project, 'plate', 100, 80, 15, [hole, { type: 'extrude', id: 'cut', name: 'Cut-Extrude1', op: 'cut', sketchId: 'hs', end: 'throughAll', depth: 1, flip: true }]);
    const peg = newPart(project, 'peg');
    let ps = emptySketch('ps', 'Sketch1', { kind: 'std', which: 'top' });
    [ps] = addCircle(ps, { x: 0, y: 0, id: ORIGIN }, 6);
    const pegPart: PartDoc = { ...peg, features: [ps, { type: 'extrude', id: 'ex', name: 'Boss-Extrude1', op: 'boss', sketchId: 'ps', end: 'blind', depth: 40 }] };
    project.docs.push(plate, pegPart);
    const pb = getBuilt(plate);
    expect(pb.errors).toEqual({});
    const holeFace = pb.faces.find((f) => f.sig.kind === 'cylinder')!.sig;
    const pegSide = getBuilt(pegPart).faces.find((f) => f.sig.kind === 'cylinder')!.sig;
    const pegBottom = getBuilt(pegPart).faces.find((f) => f.sig.kind === 'plane' && f.sig.n[1] < -0.99)!.sig;
    const asm: AssemblyDoc = {
      ...newAssembly(project),
      components: [comp('p', plate.id, [0, 0, 0], true), comp('g', pegPart.id, [200, 50, 90])],
      mates: [
        mate('m1', 'concentric', ['g', pegSide], ['p', holeFace]),
        mate('m2', 'coincident', ['g', pegBottom], ['p', face(plate, [0, 0, -1])], { aligned: true }),
      ],
    };
    const out = solveAssembly(project, asm, getBuilt);
    expect(out.status).toEqual({ m1: 'ok', m2: 'ok' });
    const g = { ...asm, components: out.components };
    const axis = mateEndGeo(project, g, asm.mates[0].a, getBuilt)!;
    expect(axis.t).toBe('line');
    if (axis.t === 'line') {
      expect(Math.abs(axis.d[2])).toBeCloseTo(1, 6);
      expect(axis.p[0]).toBeCloseTo(30, 5);
      expect(axis.p[1]).toBeCloseTo(40, 5);
    }
  });

  it('flags mates that fight each other', () => {
    const project = newProject();
    const a = block(project, 'a', 100, 20, 100);
    const b = block(project, 'b', 30, 30, 30);
    project.docs.push(a, b);
    const asm: AssemblyDoc = {
      ...newAssembly(project),
      components: [comp('a', a.id, [0, 0, 0], true), comp('b', b.id, [40, 200, 35])],
      mates: [
        mate('m1', 'coincident', ['b', face(b, [0, -1, 0])], ['a', face(a, [0, 1, 0])]),
        mate('m2', 'distance', ['b', face(b, [0, -1, 0])], ['a', face(a, [0, 1, 0])], { value: 25 }),
      ],
    };
    const out = solveAssembly(project, asm, getBuilt);
    expect(Object.values(out.status)).toContain('conflict');
  });
});
