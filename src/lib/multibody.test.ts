// Multibody parts: several boards drawn in one part, each kept as its own solid body
// (Merge result off) and listed on its own line of the cut list, the SolidWorks way.
import { beforeAll, describe, expect, it } from 'vitest';
import { bodyRows, bomRows } from './bom';
import { buildPart } from './build';
import { featureName, newPart, newProject, type Feature, type PartDoc, type SketchFeature } from './doc';
import { addRectangle, emptySketch } from './sketch/edit';
import { loadTestKernel } from './testKernel';

beforeAll(loadTestKernel, 60_000);

const push = (p: PartDoc, f: Feature): PartDoc => ({ ...p, features: [...p.features, f] });

function rect(p: PartDoc, plane: SketchFeature['plane'], x: number, y: number, w: number, h: number): SketchFeature {
  const sk = emptySketch(`sk${p.features.length}`, featureName(p, 'sketch'), plane);
  return addRectangle(sk, { x, y }, { x: x + w, y: y + h })[0];
}

/** Sketch a rectangle on the Top plane and extrude it up. */
function board(p: PartDoc, x: number, y: number, w: number, h: number, depth: number, merge?: boolean): PartDoc {
  const sk = rect(p, { kind: 'std', which: 'top' }, x, y, w, h);
  p = push(p, sk);
  return push(p, { type: 'extrude', id: `ex${p.features.length}`, name: featureName(p, 'extrude', 'boss'), op: 'boss', sketchId: sk.id, end: 'blind', depth, ...(merge === false ? { merge: false } : {}) });
}

const project = newProject();
const fresh = (): PartDoc => newPart(project, 'Cabinet');
const get = (p: PartDoc) => buildPart(p);

/** A side panel standing on the end of a bottom panel: the two boards touch. */
function twoBoards(merge: boolean): PartDoc {
  let p = fresh();
  p = board(p, 0, 0, 600, 300, 19); // bottom, 600 x 300 x 19
  p = board(p, 0, 0, 19, 300, 400, merge); // side, overlapping the bottom's end... starts at the same level
  return p;
}

describe('multibody parts', () => {
  it('merges touching bosses into one body by default', () => {
    const b = buildPart(twoBoards(true));
    expect(b.bodies?.length).toBe(1);
    expect(bodyRows(twoBoards(true), get)).toEqual([]);
  });

  it('keeps a boss as its own body with Merge result off', () => {
    let p = fresh();
    p = board(p, 0, 0, 600, 300, 19);
    const sk = rect(p, { kind: 'std', which: 'top' }, 0, 0, 19, 300);
    p = push(p, sk);
    // The side stands on top of the bottom: sketched on the Top plane, the other way from the bottom's thickness.
    p = push(p, { type: 'extrude', id: 'side', name: 'Side', op: 'boss', sketchId: sk.id, end: 'blind', depth: 400, flip: true, merge: false });
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.bodies?.length).toBe(2);
    expect(b.bodies!.map((x) => x.name)).toEqual(['Boss-Extrude1', 'Side']);
    expect(b.bodies!.reduce((n, x) => n + x.faces, 0)).toBe(b.faces.length);
    expect(b.volume).toBeCloseTo(600 * 300 * 19 + 19 * 300 * 400, 3);

    const rows = bomRows(project, p, get);
    expect(rows.length).toBe(2);
    expect(rows.map((r) => [Math.round(r.length!), Math.round(r.width!), Math.round(r.thickness!), r.qty])).toEqual([
      [600, 300, 19, 1],
      [400, 300, 19, 1],
    ]);
    expect(rows.every((r) => r.body)).toBe(true);
    expect(rows[1].description).toBe('Side');
  });

  it('names two crossing boards after their own features', () => {
    let p = fresh();
    p = board(p, 0, 0, 600, 19, 300);
    p = board(p, 200, -150, 19, 400, 300, false); // crosses the first board
    const b = buildPart(p);
    expect(b.bodies!.map((x) => x.name)).toEqual(['Boss-Extrude1', 'Boss-Extrude2']);
  });

  it('counts bodies of the same size on one line, and bodies that do not touch stay apart anyway', () => {
    let p = fresh();
    p = board(p, 0, 0, 19, 300, 400);
    p = board(p, 581, 0, 19, 300, 400); // merge on, but it touches nothing
    p = board(p, 19, 0, 562, 300, 19, false); // bottom between them
    const b = buildPart(p);
    expect(b.bodies?.length).toBe(3);
    const rows = bodyRows(p, get);
    expect(rows.map((r) => [Math.round(r.length), r.qty])).toEqual([
      [400, 2],
      [562, 1],
    ]);
  });

  it('a merged boss joins only the bodies it touches', () => {
    let p = fresh();
    p = board(p, 0, 0, 100, 100, 19);
    p = board(p, 300, 0, 100, 100, 19);
    p = board(p, 100, 0, 50, 100, 19); // touches the first board only
    const b = buildPart(p);
    expect(b.bodies?.length).toBe(2);
    expect(b.bodies!.map((x) => Math.round(x.bbox.max[0] - x.bbox.min[0])).sort((a, c) => a - c)).toEqual([100, 150]);
  });

  it('cuts go through every body and keep them separate', () => {
    let p = fresh();
    p = board(p, 0, 0, 100, 100, 19);
    p = board(p, 100, 0, 100, 100, 19, false);
    const sk = rect(p, { kind: 'std', which: 'top' }, 80, 40, 40, 20);
    p = push(p, sk);
    p = push(p, { type: 'extrude', id: 'cut', name: 'Cut-Extrude1', op: 'cut', sketchId: sk.id, end: 'throughAll', depth: 10, flip: true });
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    expect(b.bodies?.length).toBe(2);
    expect(b.volume).toBeCloseTo((200 * 100 - 40 * 20) * 19, 3);
  });

  it('counts a multibody part used twice in an assembly', () => {
    let p = fresh();
    p = board(p, 0, 0, 100, 100, 19);
    p = board(p, 100, 0, 200, 100, 19, false);
    const proj = { ...project, docs: [p] };
    const asm = { kind: 'assembly' as const, id: 'a', name: 'A', components: [1, 2].map((i) => ({ id: `c${i}`, ref: p.id, fixed: true, pos: [0, 0, i * 100] as [number, number, number], quat: [0, 0, 0, 1] as [number, number, number, number] })), mates: [] };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rows = bomRows(proj, asm as any, get);
    expect(rows.map((r) => r.qty)).toEqual([2, 2]);
  });
});
