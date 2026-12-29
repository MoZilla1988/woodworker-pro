// A board drawn at an angle is listed at the size of the wood, not of the box it fills.
import { beforeAll, describe, expect, it } from 'vitest';
import { boardBox } from './boardSize';
import { bodyRows, bomRows, partSize } from './bom';
import { buildPart } from './build';
import { featureName, newPart, newProject, type Feature, type PartDoc } from './doc';
import { addLine, addRectangle, emptySketch } from './sketch/edit';
import { loadTestKernel } from './testKernel';

beforeAll(loadTestKernel, 60_000);

const project = newProject();
const push = (p: PartDoc, f: Feature): PartDoc => ({ ...p, features: [...p.features, f] });
const get = (p: PartDoc) => buildPart(p);

/** A 600 x 100 rectangle turned `deg` degrees on the Top plane, extruded 19. */
function angled(p: PartDoc, deg: number, merge?: boolean): PartDoc {
  const t = (deg * Math.PI) / 180;
  const at = (x: number, y: number) => ({ x: x * Math.cos(t) - y * Math.sin(t), y: x * Math.sin(t) + y * Math.cos(t) });
  const c = [at(0, 0), at(600, 0), at(600, 100), at(0, 100)];
  let sk = emptySketch(`sk${p.features.length}`, featureName(p, 'sketch'), { kind: 'std', which: 'top' });
  let first: string | undefined;
  let last: string | undefined;
  for (let i = 0; i < 4; i++) {
    const a = c[i];
    const b = c[(i + 1) % 4];
    const [next, id] = addLine(sk, last ? { ...a, id: last } : a, i === 3 ? { ...b, id: first } : b, { infer: false });
    const line = next.entities.find((e) => e.id === id) as { a: string; b: string };
    if (i === 0) first = line.a;
    last = line.b;
    sk = next;
  }
  p = push(p, sk);
  return push(p, { type: 'extrude', id: `ex${p.features.length}`, name: featureName(p, 'extrude', 'boss'), op: 'boss', sketchId: sk.id, end: 'blind', depth: 19, ...(merge === false ? { merge: false } : {}) });
}

describe('board size', () => {
  it('measures a board drawn at 30 degrees along the board', () => {
    const p = angled(newPart(project, 'Brace'), 30);
    const b = buildPart(p);
    expect(b.errors).toEqual({});
    // The plain box is far bigger than the board.
    expect(b.bbox!.max[0] - b.bbox!.min[0]).toBeGreaterThan(560);
    const s = partSize(p, get)!;
    expect(s.length).toBeCloseTo(600, 3);
    expect(s.width).toBeCloseTo(100, 3);
    expect(s.thickness).toBeCloseTo(19, 3);
    expect(bomRows(project, p, get)[0].length).toBeCloseTo(600, 3);
  });

  it('gives each board of a multibody part its own true size', () => {
    let p = newPart(project, 'Frame');
    let sk = emptySketch('skr', featureName(p, 'sketch'), { kind: 'std', which: 'top' });
    [sk] = addRectangle(sk, { x: 0, y: -300 }, { x: 400, y: -250 });
    p = push(p, sk);
    p = push(p, { type: 'extrude', id: 'rail', name: 'Rail', op: 'boss', sketchId: sk.id, end: 'blind', depth: 19 });
    p = angled(p, 45, false);
    const rows = bodyRows(p, get).sort((a, c) => a.length - c.length);
    expect(rows.map((r) => [Math.round(r.length), Math.round(r.width), Math.round(r.thickness)])).toEqual([
      [400, 50, 19],
      [600, 100, 19],
    ]);
  });

  it('leaves a square board to the plain box', () => {
    const p = angled(newPart(project, 'Shelf'), 0);
    const b = buildPart(p);
    expect(b.bodies![0].board).toBeUndefined();
    expect(partSize(p, get)).toEqual({ length: 600, width: 100, thickness: 19 });
  });

  it('has nothing to say about a shape with no flat faces', () => {
    expect(boardBox([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2], [{ sig: { kind: 'other', n: [0, 0, 1] }, start: 0, count: 3 }])).toBeNull();
  });
});
