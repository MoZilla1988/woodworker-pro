// Remembered faces and edges know which feature made them, so a lost one is reported instead of jumping.
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPart } from './build';
import { featureName, newPart, newProject, type EdgeSig, type FaceSig, type Feature, type PartDoc, type PlaneRef } from './doc';
import { matchEdge, matchFace, sameCurve, sameSurface, stampMakers } from './frames';
import { dot } from './quat';
import { addRectangle, emptySketch } from './sketch/edit';
import { loadTestKernel } from './testKernel';

beforeAll(loadTestKernel, 60_000);

const plane = (p: [number, number, number], n: [number, number, number], by?: string): FaceSig => ({ kind: 'plane', p, n, by });
const line = (a: [number, number, number], b: [number, number, number], by?: string): EdgeSig => ({ kind: 'line', a, b, m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], by });

describe('who made a face (pure)', () => {
  it('a face on the same plane keeps its maker, a new plane belongs to the new feature', () => {
    const before = { faces: [plane([0, 0, 19], [0, 0, 1], 'boss1')], edges: [line([0, 0, 19], [100, 0, 19], 'boss1')] };
    const now = { faces: [plane([10, 5, 19], [0, 0, 1]), plane([20, 20, 10], [0, 0, 1])], edges: [line([0, 0, 19], [40, 0, 19]), line([0, 0, 10], [40, 0, 10])] };
    stampMakers(before, now, 'cut1');
    expect(now.faces.map((f) => f.by)).toEqual(['boss1', 'cut1']);
    expect(now.edges.map((e) => e.by)).toEqual(['boss1', 'cut1']);
  });
  it('same surface and same curve', () => {
    expect(sameSurface(plane([0, 0, 5], [0, 0, 1]), plane([50, 9, 5], [0, 0, 1]))).toBe(true);
    expect(sameSurface(plane([0, 0, 5], [0, 0, 1]), plane([0, 0, 5], [0, 0, -1]))).toBe(false);
    expect(sameCurve(line([0, 0, 0], [10, 0, 0]), line([5, 0, 0], [30, 0, 0]))).toBe(true);
    expect(sameCurve(line([0, 0, 0], [10, 0, 0]), line([50, 0, 0], [60, 0, 0]))).toBe(false);
  });
  it('a face whose maker is gone is not replaced by the nearest one left', () => {
    const faces = [{ sig: plane([0, 0, 19], [0, 0, 1], 'base') }];
    const lost = plane([0, 0, 40], [0, 0, 1], 'boss2');
    expect(matchFace(faces, lost, new Set(['base']))).toBe(-1);
    // Its maker still there but the face changed: the nearest one is used, as before.
    expect(matchFace(faces, lost, new Set(['base', 'boss2']))).toBe(0);
    // Old projects have no maker written down: nearest, as before.
    expect(matchFace(faces, plane([0, 0, 40], [0, 0, 1]), new Set(['base']))).toBe(0);
    // The maker's own face wins over a nearer face made by something else.
    const two = [{ sig: plane([0, 0, 41], [0, 0, 1], 'other') }, { sig: plane([0, 0, 60], [0, 0, 1], 'boss2') }];
    expect(matchFace(two, lost, new Set(['other', 'boss2']))).toBe(1);
    expect(matchEdge([{ sig: line([0, 0, 0], [1, 0, 0], 'base') }], line([0, 0, 9], [1, 0, 9], 'boss2'), new Set(['base']))).toBe(-1);
  });
});

describe('who made a face (built parts)', () => {
  const project = newProject();
  const push = (p: PartDoc, f: Feature): PartDoc => ({ ...p, features: [...p.features, f] });
  const box = (p: PartDoc, plane: PlaneRef, x: number, y: number, w: number, h: number, depth: number): PartDoc => {
    let sk = emptySketch(`sk${p.features.length}`, featureName(p, 'sketch'), plane);
    [sk] = addRectangle(sk, { x, y }, { x: x + w, y: y + h });
    p = push(p, sk);
    return push(p, { type: 'extrude', id: `ex${p.features.length}`, name: featureName(p, 'extrude', 'boss'), op: 'boss', sketchId: sk.id, end: 'blind', depth });
  };
  const last = (p: PartDoc) => p.features[p.features.length - 1].id;
  /** The outermost face a feature made that looks along `n`. */
  const topOf = (p: PartDoc, by: string) => {
    const b = buildPart(p);
    const n = b.sketches[p.features.find((f) => f.type === 'sketch')!.id].frame.n;
    const own = b.faces.filter((f) => f.sig.by === by && f.sig.kind === 'plane' && Math.abs(dot(f.sig.n, n)) > 0.99);
    return own.sort((a, c) => Math.abs(dot(c.sig.p, n)) - Math.abs(dot(a.sig.p, n)))[0].sig;
  };

  it('writes the maker on every face and edge', () => {
    let p = box(newPart(project, 'Block'), { kind: 'std', which: 'top' }, 0, 0, 200, 100, 19);
    const base = last(p);
    p = box(p, { kind: 'face', sig: topOf(p, base) }, 20, 20, 50, 50, 30);
    const boss = last(p);
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.faces.every((f) => f.sig.by === base || f.sig.by === boss)).toBe(true);
    expect(b.faces.filter((f) => f.sig.by === boss)).toHaveLength(5);
    // The base's top face has a boss standing on it now and is still the base's.
    expect(b.faces.filter((f) => f.sig.by === base)).toHaveLength(6);
    expect(b.edges.every((e) => e.sig.by)).toBe(true);
  });

  it('a sketch on a face follows the face when a size changes, and reports it when the face is gone', () => {
    let p = box(newPart(project, 'Block'), { kind: 'std', which: 'top' }, 0, 0, 200, 100, 19);
    const base = last(p);
    p = box(p, { kind: 'face', sig: topOf(p, base) }, 20, 20, 50, 50, 30);
    const boss = last(p);
    const bossSketch = p.features[p.features.length - 2].id;
    p = box(p, { kind: 'face', sig: topOf(p, boss) }, 30, 30, 10, 10, 5);
    const sk3 = p.features[p.features.length - 2].id;
    const n = buildPart(p).sketches[sk3].frame.n;
    const height = (q: PartDoc) => Math.abs(dot(buildPart(q).sketches[sk3].frame.o, n));
    expect(buildPart(p).errors).toEqual({});
    expect(height(p)).toBeCloseTo(49, 6);

    // The boss gets taller: the sketch goes up with its top face.
    const taller: PartDoc = { ...p, features: p.features.map((f) => (f.id === boss ? { ...f, depth: 80 } : f)) as Feature[] };
    expect(buildPart(taller).errors).toEqual({});
    expect(height(taller)).toBeCloseTo(99, 6);

    // The boss is suppressed: the sketch does not drop onto the base, it says its face is gone.
    const gone: PartDoc = { ...p, features: p.features.map((f) => (f.id === boss || f.id === bossSketch ? { ...f, suppressed: true } : f)) };
    const b = buildPart(gone);
    expect(b.errors[sk3]).toMatch(/gone/);
    expect(b.alive?.has(boss)).toBe(false);
  });
});
