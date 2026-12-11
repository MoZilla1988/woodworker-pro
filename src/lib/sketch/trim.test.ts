import { describe, expect, it } from 'vitest';
import type { SkEntity, SketchFeature } from '../doc';
import { addCircle, addLine, addRectangle, emptySketch, ORIGIN } from './edit';
import { sketchProfiles } from './profiles';
import { solveSketch } from './solver';
import { trimEntity } from './trim';

const P = (sk: SketchFeature, id: string): [number, number] => {
  const p = sk.points.find((q) => q.id === id)!;
  return [Math.round(p.x * 1000) / 1000, Math.round(p.y * 1000) / 1000];
};
const lines = (sk: SketchFeature) => sk.entities.filter((e): e is Extract<SkEntity, { type: 'line' }> => e.type === 'line').map((l) => [P(sk, l.a), P(sk, l.b)]);

function rectWithLine(): [SketchFeature, string[], string] {
  let sk = emptySketch('s', 'Sketch1', { kind: 'std', which: 'front' });
  let ids: string[];
  let line: string;
  [sk, ids] = addRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x: 100, y: 60 });
  [sk, line] = addLine(sk, { x: 50, y: -20 }, { x: 50, y: 80 });
  return [sk, ids, line];
}

describe('trimEntity', () => {
  it('removes only the end that sticks out past a crossing', () => {
    const [sk, , line] = rectWithLine();
    const out = trimEntity(sk, line, [50, 70]);
    expect(out.entities).toHaveLength(5);
    expect(lines(out)).toContainEqual([[50, -20], [50, 60]]);
    expect(solveSketch(out).ok).toBe(true);
  });

  it('takes a piece out of the middle and keeps both ends', () => {
    const [sk, , line] = rectWithLine();
    const out = trimEntity(sk, line, [50, 30]);
    expect(out.entities).toHaveLength(6);
    expect(lines(out)).toContainEqual([[50, -20], [50, 0]]);
    expect(lines(out)).toContainEqual([[50, 60], [50, 80]]);
    expect(solveSketch(out).ok).toBe(true);
  });

  it('trims a side of the rectangle back to the crossing line, leaving the corner where it was', () => {
    const [sk, ids, line] = rectWithLine();
    const out = trimEntity(sk, ids[0], [20, 0]);
    expect(lines(out)).toContainEqual([[50, 0], [100, 0]]);
    // The left side still starts at the origin corner.
    expect(lines(out)).toContainEqual([[0, 60], [0, 0]]);
    expect(out.entities.find((e) => e.id === line)).toBeTruthy();
  });

  it('deletes a line that crosses nothing', () => {
    let sk = emptySketch('s', 'Sketch1', { kind: 'std', which: 'front' });
    let id: string;
    [sk, id] = addLine(sk, { x: 0, y: 0 }, { x: 10, y: 5 });
    expect(trimEntity(sk, id, [5, 2.5]).entities).toHaveLength(0);
  });

  it('turns a circle into the arc that is left, so a slot-like outline closes', () => {
    let sk = emptySketch('s', 'Sketch1', { kind: 'std', which: 'front' });
    let ids: string[];
    let circle: string;
    [sk, ids] = addRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x: 100, y: 60 });
    [sk, circle] = addCircle(sk, { x: 100, y: 30 }, 20);
    // Remove the half of the circle inside the rectangle, then the piece of the side inside the circle.
    let out = trimEntity(sk, circle, [80, 30]);
    const arc = out.entities.find((e) => e.id === circle)!;
    expect(arc.type).toBe('arc');
    if (arc.type === 'arc') {
      expect(P(out, arc.a)).toEqual([100, 10]);
      expect(P(out, arc.b)).toEqual([100, 50]);
    }
    out = trimEntity(out, ids[1], [100, 30]);
    expect(out.entities).toHaveLength(6);
    expect(solveSketch(out).ok).toBe(true);
    // One closed outline: the rectangle with a round bump on its right side.
    const profs = sketchProfiles(out.points, out.entities);
    expect(profs.regions).toHaveLength(1);
    expect(profs.open).toHaveLength(0);
  });

  it('drops a length dimension on the trimmed line so it cannot spring back', () => {
    const [sk0, , line] = rectWithLine();
    const sk = { ...sk0, dims: [{ id: 'd1', name: 'D1', type: 'distance' as const, items: [line], value: 100 }] };
    expect(trimEntity(sk, line, [50, 70]).dims).toHaveLength(0);
  });
});
