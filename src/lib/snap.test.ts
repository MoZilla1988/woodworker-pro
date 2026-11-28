import { describe, expect, it } from 'vitest';
import { snapPosition } from './snap';
import type { Box } from './model';

const box = (min: [number, number, number], size: [number, number, number]): Box => ({
  min,
  max: [min[0] + size[0], min[1] + size[1], min[2] + size[2]],
});

describe('snapPosition', () => {
  const side = box([0, 0, 0], [19, 700, 500]);

  it('butts a shelf against a side panel', () => {
    const shelf = box([25, 300, 3], [600, 19, 500]);
    expect(snapPosition(shelf, [side], 12)).toEqual([19, 300, 0]);
  });

  it('drops onto the floor', () => {
    const b = box([1000, 8, 0], [100, 19, 100]);
    expect(snapPosition(b, [], 12)[1]).toBe(0);
  });

  it('leaves far-away boards alone', () => {
    const b = box([5000, 300, 5000], [100, 19, 100]);
    expect(snapPosition(b, [side], 12)).toEqual([5000, 300, 5000]);
  });
});
