// Runs the real OpenCascade kernel in Node to check that cuts produce solids.
import { beforeAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import opencascade from 'replicad-opencascadejs';
import * as replicad from 'replicad';
import { meshBoard, setCadKernelForTests } from './geometry';
import { extrudeToBoard, newCut } from './faces';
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

  it('cuts every copy of a repeated hole', () => {
    const one = meshBoard(shelf([newCut(top, { kind: 'circle', u: 50, v: 50, d: 6 }, null)]))!;
    const four = meshBoard(
      shelf([newCut(top, { kind: 'circle', u: 50, v: 50, d: 6 }, null, { countU: 2, stepU: 100, countV: 2, stepV: 100 })]),
    )!;
    // Each extra hole adds a ring of edges at the top and bottom.
    expect(four.edges.length).toBeGreaterThan(one.edges.length * 2);
  });
});

function bounds(pos: Float32Array) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], pos[i + k]);
      max[k] = Math.max(max[k], pos[i + k]);
    }
  }
  return { min, max };
}

describe('meshBoard with lines and arcs', () => {
  it('cuts a rounded-corner pocket', () => {
    const m = meshBoard(shelf([newCut(top, { kind: 'rect', u: 100, v: 50, w: 200, h: 100, r: 20 }, 6)]))!;
    expect(m).not.toBeNull();
    const b = bounds(m.positions);
    expect(b.max[0]).toBeCloseTo(600, 3);
    expect(b.max[1]).toBeCloseTo(19, 3);
  });

  it('cuts a closed line-and-arc outline through the board', () => {
    const profile = {
      kind: 'profile' as const,
      points: [
        { u: 50, v: 50 },
        { u: 150, v: 50, bulge: -1 },
        { u: 150, v: 150 },
        { u: 50, v: 150 },
      ],
    };
    const m = meshBoard(shelf([newCut(top, profile, null)]))!;
    expect(m).not.toBeNull();
    expect(m.indices.length / 3).toBeGreaterThan(40);
  });

  it('builds a shaped board (a dowel) inside its rough-stock box', () => {
    const dowel = extrudeToBoard(shelf([]), top, { kind: 'circle', u: 100, v: 100, d: 25 }, 300, 'Dowel');
    expect(dowel.profile).toBeDefined();
    const m = meshBoard(dowel)!;
    expect(m).not.toBeNull();
    const b = bounds(m.positions);
    const size = [dowel.position, b];
    expect(size).toBeDefined();
    // Box is 25 x 300 x 25 in world (x, y, z); the round mesh fills it.
    expect(b.min[0]).toBeCloseTo(0, 1);
    expect(b.max[0]).toBeCloseTo(25, 1);
    expect(b.max[1]).toBeCloseTo(300, 1);
    expect(b.max[2]).toBeCloseTo(25, 1);
  });

  it('builds an arched board that keeps its arch on the right side', () => {
    // A 600 x 100 apron on the top face with an arch bowing up into it (+v).
    const arch = {
      kind: 'profile' as const,
      points: [
        { u: 0, v: 0 },
        { u: 600, v: 0 },
        { u: 600, v: 100, bulge: 0.15 },
        { u: 0, v: 100 },
      ],
    };
    const nb = extrudeToBoard(shelf([]), top, arch, 19, 'Apron');
    const m = meshBoard(nb)!;
    expect(m).not.toBeNull();
    const b = bounds(m.positions);
    // The arch bows to the right of travel from (600,100) to (0,100), which is +v
    // (toward the world +z, where this board's width runs). Box must contain it.
    expect(b.max[2]).toBeCloseTo(nb.width, 1);
    expect(b.min[2]).toBeCloseTo(0, 1);
  });
});
