// Runs the real OpenCascade kernel in Node to check that cuts produce solids.
import { beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import opencascade from 'replicad-opencascadejs';
import * as replicad from 'replicad';
import { meshBoard, setCadKernelForTests } from './geometry';
import { newCut } from './faces';
import { ORIENTATIONS, type Board } from './model';

const require = createRequire(import.meta.url);

beforeAll(async () => {
  const wasmPath = require.resolve('replicad-opencascadejs/wasm');
  const OC = await opencascade({ locateFile: () => wasmPath });
  replicad.setOC(OC);
  setCadKernelForTests(replicad);
}, 60_000);

const top = { axis: 2 as const, side: 1 as const };
const shelf = (cuts: Board['cuts']): Board => ({
  id: 'b',
  name: 'Shelf',
  material: '3/4" Plywood',
  length: 600,
  width: 300,
  thickness: 19,
  position: [0, 0, 0],
  orientation: ORIENTATIONS.flat,
  cuts,
});

describe('meshBoard', () => {
  it('meshes a plain board as a box', () => {
    const m = meshBoard(shelf([]))!;
    expect(m.indices.length / 3).toBe(12);
  });

  it('adds faces for a hole and a pocket', () => {
    const m = meshBoard(
      shelf([
        newCut(top, { kind: 'circle', u: 100, v: 100, d: 20 }, null),
        newCut(top, { kind: 'rect', u: 200, v: 50, w: 200, h: 100 }, 9),
      ]),
    )!;
    expect(m).not.toBeNull();
    expect(m.indices.length / 3).toBeGreaterThan(40);
    expect(m.edges.length).toBeGreaterThan(0);
    // The pocket floor sits 9 mm below the top (y = 10).
    let foundFloor = false;
    for (let i = 1; i < m.positions.length; i += 3) {
      if (Math.abs(m.positions[i] - 10) < 1e-3) foundFloor = true;
    }
    expect(foundFloor).toBe(true);
  });
});
