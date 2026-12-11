// A closed outline inside another is a hole: the solid's volume must leave it out.
import { beforeAll, describe, expect, it } from 'vitest';
import { buildPart } from './build';
import { newPart, newProject } from './doc';
import { addPolygon } from './sketch/corner';
import { addCircle, addRectangle, emptySketch, ORIGIN } from './sketch/edit';
import { loadTestKernel } from './testKernel';

beforeAll(loadTestKernel, 60_000);

describe('outlines with holes', () => {
  const plate = (kind: 'rect' | 'poly' | 'circle') => {
    let sk = emptySketch('s', 'Sketch1', { kind: 'std', which: 'front' });
    [sk] = addRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x: 120, y: 80 });
    if (kind === 'rect') [sk] = addRectangle(sk, { x: 40, y: 20 }, { x: 80, y: 60 });
    else if (kind === 'circle') [sk] = addCircle(sk, { x: 60, y: 40 }, 25);
    else [sk] = addPolygon(sk, { x: 60, y: 40 }, { x: 85, y: 40 }, 6)!;
    return buildPart({ ...newPart(newProject(), 'p'), features: [sk, { type: 'extrude', id: 'e', name: 'Boss-Extrude1', op: 'boss', sketchId: 's', end: 'blind', depth: 10 }] });
  };
  it('leaves a rectangular, round or six-sided hole out of the volume', () => {
    expect(plate('rect').volume).toBeCloseTo((9600 - 1600) * 10, 0);
    expect(plate('circle').volume).toBeCloseTo((9600 - Math.PI * 625) * 10, 0);
    expect(plate('poly').volume).toBeCloseTo((9600 - ((3 * Math.sqrt(3)) / 2) * 625) * 10, 0);
  });
});
