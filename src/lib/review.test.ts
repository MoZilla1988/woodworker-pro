// Fixes from the full code review: renaming keeps what points at a feature by
// name, a minus sign in an equation binds like SolidWorks, and a part-way
// rebuild no longer throws the rest of the part's cached work away.

import { beforeAll, describe, expect, it } from 'vitest';
import { buildPart, clearBuildCache } from './build';
import { featureName, featureNameProblem, newDrawing, newPart, newProject, renameFeature, renameGlobal, resolveFeatures, type DrawingView, type ExtrudeFeature, type PartDoc, type Project } from './doc';
import { evaluate } from './equations';
import { addCenterRectangle, emptySketch, ORIGIN } from './sketch/edit';
import { loadTestKernel } from './testKernel';

beforeAll(loadTestKernel, 60_000);

function shelf(): PartDoc {
  const p = newPart(newProject(), 'shelf');
  let sk = emptySketch('sk', 'Sketch1', { kind: 'std', which: 'front' });
  [sk] = addCenterRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x: 50, y: 10 });
  const ex: ExtrudeFeature = { type: 'extrude', id: 'ex', name: featureName({ ...p, features: [sk] }, 'extrude', 'boss'), op: 'boss', sketchId: 'sk', end: 'blind', depth: 10 };
  return { ...p, features: [sk, ex] };
}

describe('renaming a feature', () => {
  it('takes configuration values, equations and hidden drawing dimensions along', () => {
    let part = shelf();
    const long = { id: 'c2', name: 'Long', dims: { 'D1@Boss-Extrude1': 500, 'D1@Sketch1': 80 }, suppressed: {} };
    part = {
      ...part,
      configs: [...part.configs, long],
      activeConfig: 'c2',
      globals: [{ name: 'Depth', expr: '300' }, { name: 'Twice', expr: '"D1@Boss-Extrude1" * 2' }],
      equations: [{ name: 'D1@Boss-Extrude1', expr: '"Depth" + 20' }],
    };
    const drawing = newDrawing(newProject(), 'A3', 'Draw1');
    const view: DrawingView = { id: 'v', name: 'Front', model: part.id, orient: 'front', x: 100, y: 100, display: 'hlr', dims: [], hiddenDims: ['D1@Boss-Extrude1', 'D1@Sketch1'] };
    const project: Project = { ...newProject(), docs: [part, { ...drawing, sheets: [{ ...drawing.sheets[0], views: [view] }] }] };

    const next = renameFeature(project, part.id, 'ex', 'Board');
    const p2 = next.docs[0] as PartDoc;
    expect(p2.features[1].name).toBe('Board');
    expect(p2.configs[1].dims).toEqual({ 'D1@Board': 500, 'D1@Sketch1': 80 });
    expect(p2.equations).toEqual([{ name: 'D1@Board', expr: '"Depth" + 20' }]);
    expect(p2.globals![1].expr).toBe('"D1@Board" * 2');
    const d2 = next.docs[1];
    expect(d2.kind === 'drawing' && d2.sheets[0].views[0].hiddenDims).toEqual(['D1@Board', 'D1@Sketch1']);
    // The configuration's own value still reaches the renamed feature, and so does the equation in Default.
    expect((resolveFeatures(p2)[1] as ExtrudeFeature).depth).toBe(500);
    expect((resolveFeatures(p2, p2.configs[0].id)[1] as ExtrudeFeature).depth).toBe(320);
  });

  it('refuses names that are taken or would break dimension names', () => {
    const part = shelf();
    expect(featureNameProblem(part, 'ex', 'Sketch1')).toMatch(/already called/);
    expect(featureNameProblem(part, 'ex', 'Top@Left')).toMatch(/@/);
    expect(featureNameProblem(part, 'ex', 'Say "hi"')).toMatch(/quote/);
    expect(featureNameProblem(part, 'ex', '  ')).toMatch(/needs a name/);
    expect(featureNameProblem(part, 'ex', 'Board')).toBeNull();
    const project: Project = { ...newProject(), docs: [part] };
    expect(renameFeature(project, part.id, 'ex', 'Sketch1')).toBe(project);
  });
});

describe('renaming a global variable', () => {
  it('renames it in the equations that use it', () => {
    const part: PartDoc = { ...shelf(), globals: [{ name: 'Width', expr: '600' }, { name: 'Half', expr: '"Width" / 2' }], equations: [{ name: 'D1@Boss-Extrude1', expr: '"Width" - "Half"' }] };
    const next = renameGlobal(part, 0, 'W');
    expect(next.globals).toEqual([{ name: 'W', expr: '600' }, { name: 'Half', expr: '"W" / 2' }]);
    expect(next.equations![0].expr).toBe('"W" - "Half"');
  });

  it('leaves the equations alone when the new name is already taken', () => {
    const part: PartDoc = { ...shelf(), globals: [{ name: 'Width', expr: '600' }, { name: 'Half', expr: '"Width" / 2' }] };
    const next = renameGlobal(part, 0, 'Half');
    expect(next.globals![0].name).toBe('Half');
    expect(next.globals![1].expr).toBe('"Width" / 2');
  });
});

describe('equations', () => {
  it('reads a minus sign in front of a power the way SolidWorks does', () => {
    const none = () => NaN;
    expect(evaluate('-2 ^ 2', none)).toBe(-4);
    expect(evaluate('(-2) ^ 2', none)).toBe(4);
    expect(evaluate('2 ^ -1', none)).toBe(0.5);
    expect(evaluate('2 ^ 3 ^ 2', none)).toBe(512);
    expect(evaluate('10 - -2 * 3', none)).toBe(16);
  });
});

describe('rebuild cache', () => {
  it('keeps the later features when only the first ones are rebuilt (editing a sketch)', () => {
    clearBuildCache();
    const part = shelf();
    const full = buildPart(part);
    // What editing the sketch does: build up to and including the sketch only.
    buildPart(part, { upTo: 1 });
    const again = buildPart(part);
    // The extrude was not built a second time: the very same stage came back.
    expect(again.sketches).toBe(full.sketches);
    expect(again.volume).toBeCloseTo(full.volume, 6);
  });

  it('still rebuilds what changed after a part-way build', () => {
    clearBuildCache();
    const part = shelf();
    buildPart(part);
    buildPart(part, { upTo: 1 });
    const deeper: PartDoc = { ...part, features: part.features.map((f) => (f.id === 'ex' ? { ...f, depth: 25 } : f)) as PartDoc['features'] };
    const b = buildPart(deeper);
    expect(b.bbox!.max[2] - b.bbox!.min[2]).toBeCloseTo(25, 6);
  });
});
