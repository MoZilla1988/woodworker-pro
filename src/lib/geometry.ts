// Solid geometry for boards with cuts, built with the OpenCascade CAD kernel
// (through Replicad). The kernel is about 20 MB, so it loads only the first
// time a board has a cut. Boards without cuts are drawn as plain boxes.

import type { Board } from './model';
import { cutPrimitive } from './faces';
import { worldSize } from './model';

export interface BoardMeshData {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** Pairs of points for the board's real edges (including hole outlines). */
  edges: Float32Array;
}

type Replicad = typeof import('replicad');
let replicad: Replicad | null = null;
let loading: Promise<Replicad> | null = null;

export function loadCadKernel(): Promise<Replicad> {
  loading ??= (async () => {
    const [{ default: opencascade }, wasm, rep] = await Promise.all([
      import('replicad-opencascadejs'),
      import('replicad-opencascadejs/wasm?url'),
      import('replicad'),
    ]);
    const OC = await opencascade({ locateFile: () => wasm.default });
    rep.setOC(OC);
    replicad = rep;
    return rep;
  })();
  return loading;
}

/** For tests running in Node, which load the kernel from disk themselves. */
export function setCadKernelForTests(rep: Replicad): void {
  replicad = rep;
}

export function cadKernelReady(): boolean {
  return replicad !== null;
}

/** Cache key: everything that changes a board's shape, but not its position. */
export function shapeKey(b: Board): string {
  return JSON.stringify([b.length, b.width, b.thickness, b.orientation, b.cuts ?? []]);
}

const cache = new Map<string, BoardMeshData | null>();

/**
 * Mesh a board with its cuts, relative to its min corner. Needs the kernel to
 * be loaded. Returns null if the kernel fails on this shape.
 */
export function meshBoard(b: Board): BoardMeshData | null {
  if (!replicad) throw new Error('CAD kernel not loaded');
  const key = shapeKey(b);
  if (cache.has(key)) return cache.get(key)!;
  const rep = replicad;
  const made: { delete(): void }[] = [];
  let result: BoardMeshData | null = null;
  try {
    let solid: import('replicad').Shape3D = rep.makeBox([0, 0, 0], worldSize(b));
    made.push(solid);
    for (const cut of b.cuts ?? []) {
      const p = cutPrimitive(b, cut);
      const tool =
        p.kind === 'box'
          ? rep.makeBox(p.min, p.max)
          : rep.makeCylinder(p.radius, p.height, p.base, p.direction);
      made.push(tool);
      solid = solid.cut(tool);
      made.push(solid);
    }
    const opts = { tolerance: 0.05, angularTolerance: 0.2 };
    const m = solid.mesh(opts);
    const e = solid.meshEdges(opts);
    result = {
      positions: new Float32Array(m.vertices),
      normals: new Float32Array(m.normals),
      indices: new Uint32Array(m.triangles),
      edges: new Float32Array(e.lines),
    };
  } catch (err) {
    console.error('Could not build board geometry', err);
    result = null;
  } finally {
    for (const s of made) {
      try {
        s.delete();
      } catch {
        // Already freed by a boolean operation.
      }
    }
  }
  if (cache.size > 500) cache.clear();
  cache.set(key, result);
  return result;
}
