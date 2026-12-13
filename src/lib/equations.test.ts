import { beforeAll, describe, expect, it } from 'vitest';
import { evaluate, solveEquations } from './equations';
import { buildPart } from './build';
import { featureName, newPart, newProject, resolveFeatures, type ExtrudeFeature } from './doc';
import { addCenterRectangle, emptySketch, ORIGIN } from './sketch/edit';
import { loadTestKernel } from './testKernel';

beforeAll(loadTestKernel, 60_000);

describe('equations', () => {
  it('works out expressions with names, brackets, powers and functions', () => {
    const look = (n: string) => ({ Width: 600, 'D1@Sketch1': 18 })[n] ?? NaN;
    expect(evaluate('"Width" / 2 - "D1@Sketch1"', look)).toBe(282);
    expect(evaluate('2 ^ 3 * (1 + 1)', look)).toBe(16);
    expect(evaluate('-3 + abs(-5)', look)).toBe(2);
    expect(evaluate('sin(90) + sqr(16)', look)).toBeCloseTo(5, 9);
    expect(() => evaluate('1 +', look)).toThrow();
    expect(() => evaluate('(1 + 2', look)).toThrow();
  });

  it('solves global variables and dimension equations, in inches too', () => {
    const r = solveEquations(
      [
        { name: 'Width', expr: '24' },
        { name: 'Half', expr: '"Width" / 2' },
      ],
      [
        { name: 'D1@Sketch1', expr: '"Half" - 0.75' },
        { name: 'D2@LPattern1', expr: '"Width" / 6' },
      ],
      [
        { key: 'D1@Sketch1', value: 100 },
        { key: 'D2@LPattern1', value: 2, plain: true },
      ],
      'in',
    );
    expect(r.errors).toEqual({});
    expect(r.globals.Half).toBe(12);
    expect(r.dims['D1@Sketch1']).toBeCloseTo(11.25 * 25.4, 9);
    expect(r.dims['D2@LPattern1']).toBe(4);
  });

  it('reports loops and unknown names', () => {
    const r = solveEquations([{ name: 'A', expr: '"B"' }, { name: 'B', expr: '"A"' }], [{ name: 'D9@Nope', expr: '1' }], [], 'mm');
    expect(r.errors.A).toMatch(/itself/);
    expect(r.errors['D9@Nope']).toMatch(/no dimension/);
  });

  it('drives a part: the extrude depth follows a global variable', () => {
    let p = newPart(newProject(), 'shelf');
    let sk = emptySketch('sk', 'Sketch1', { kind: 'std', which: 'front' });
    [sk] = addCenterRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x: 50, y: 10 });
    const ex: ExtrudeFeature = { type: 'extrude', id: 'ex', name: featureName({ ...p, features: [sk] }, 'extrude', 'boss'), op: 'boss', sketchId: 'sk', end: 'blind', depth: 10 };
    p = { ...p, features: [sk, ex], globals: [{ name: 'Depth', expr: '300' }], equations: [{ name: 'D1@Boss-Extrude1', expr: '"Depth" + 20' }] };
    expect((resolveFeatures(p)[1] as ExtrudeFeature).depth).toBe(320);
    const b = buildPart(p);
    expect(b.bbox!.max[2] - b.bbox!.min[2]).toBeCloseTo(320, 6);
  });
});
