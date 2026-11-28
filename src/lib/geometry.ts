// Solid geometry for boards with cuts, built with the OpenCascade CAD kernel
// (through Replicad). The kernel is about 20 MB, so it loads only the first
// time a board has a cut. Boards without cuts are drawn as plain boxes.

import type { Board } from './model';
import { cutPrimitives, framePoints, prismFrame, type PrismFrame } from './faces';
import type { ProfilePoint } from './model';
import { arcMid } from './profile';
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
  return JSON.stringify([b.length, b.width, b.thickness, b.orientation, b.cuts?.map(({ id: _id, ...c }) => c) ?? [], b.profile ?? null]);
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
    let solid: import('replicad').Shape3D = b.profile
      ? prism(rep, prismFrame(b, b.profile.axis, 0), b.profile.points, [b.length, b.width, b.thickness][b.profile.axis])
      : rep.makeBox([0, 0, 0], worldSize(b));
    made.push(solid);
    for (const p of (b.cuts ?? []).flatMap((cut) => cutPrimitives(b, cut))) {
      const tool =
        p.kind === 'box'
          ? rep.makeBox(p.min, p.max)
          : p.kind === 'cylinder'
            ? rep.makeCylinder(p.radius, p.height, p.base, p.direction)
            : prism(rep, p.frame, p.points, p.height);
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

/** Extrude a closed outline of lines and arcs along a frame's normal. */
function prism(rep: Replicad, frame: PrismFrame, outline: ProfilePoint[], height: number) {
  const pts = framePoints(frame, outline);
  let pen = rep.draw([pts[0].u, pts[0].v]);
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const last = i === pts.length - 1;
    if (a.bulge) {
      const mid = arcMid([a.u, a.v], [b.u, b.v], a.bulge);
      pen = pen.threePointsArcTo([b.u, b.v], mid);
    } else if (!last) {
      pen = pen.lineTo([b.u, b.v]);
    }
  }
  const drawing = pen.close();
  const plane = new rep.Plane(frame.origin, frame.xDir, frame.normal);
  const sketch = drawing.sketchOnPlane(plane) as import('replicad').Sketch;
  return sketch.extrude(height) as import('replicad').Shape3D;
}
