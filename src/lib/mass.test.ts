import { describe, expect, it } from 'vitest';
import { meshMass } from './measure';

describe('meshMass', () => {
  it('finds volume and centre of a box', () => {
    // Box 0..2 x 0..4 x 0..6, outward-facing triangles.
    const P = [
      [0, 0, 0], [2, 0, 0], [2, 4, 0], [0, 4, 0],
      [0, 0, 6], [2, 0, 6], [2, 4, 6], [0, 4, 6],
    ].flat();
    const I = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
    const m = meshMass(P, I);
    expect(m.volume).toBeCloseTo(48);
    expect(m.centre[0]).toBeCloseTo(1);
    expect(m.centre[1]).toBeCloseTo(2);
    expect(m.centre[2]).toBeCloseTo(3);
  });
});
