// The tape measure: pick two points in the 3D view and read the distance
// between them. Points snap to the corners, edges, midpoints and centre of the
// face under the cursor. A measurement can be kept on screen as a dimension.
// Everything is in world mm.

import { facePointWorld, faceSize, localPointWorld, localSize, worldToFaceUV, type Vec3 } from './faces';
import type { Board, FaceRef, Project, Solid } from './model';
import { snapScene, snapSketchPoint, type SnapKind } from './sketchSnap';
import { formatLength, type UnitSystem } from './units';

/** What a measuring point landed on. */
export type MeasureSnap = Exclude<SnapKind, 'grid' | 'line' | 'align'> | 'face';

export interface MeasurePoint {
  p: Vec3;
  kind: MeasureSnap;
  boardId: string;
}

/** A measurement kept on screen, between two world points. */
export interface Dimension {
  id: string;
  a: Vec3;
  b: Vec3;
}

export const MEASURE_LABELS: Record<MeasureSnap, string> = {
  corner: 'Corner',
  midpoint: 'Midpoint',
  center: 'Center',
  endpoint: 'Point',
  intersection: 'Intersection',
  edge: 'On edge',
  face: 'On face',
};

/**
 * Snap a point hit on a board's face to the face's corners, midpoints, centre
 * or edges when one is within `tol` mm; otherwise the point stays where it is.
 */
export function snapOnFace(board: Solid, face: FaceRef, hit: Vec3, tol: number): MeasurePoint {
  const uv = worldToFaceUV(board, face, hit);
  const [fu, fv] = faceSize(board, face);
  const scene = snapScene([fu, fv], []);
  scene.points.push({ p: [fu / 2, fv / 2], kind: 'center' });
  const r = snapSketchPoint(uv, scene, tol, 0);
  // Only the face's own corners, midpoints and edges count; "in line" guides and
  // the grid are for sketching.
  const kind: MeasureSnap = r.kind === 'grid' || r.kind === 'align' || r.kind === 'line' ? 'face' : r.kind;
  const p = kind === 'face' ? [clamp(uv[0], 0, fu), clamp(uv[1], 0, fv)] : r.p;
  return { p: facePointWorld(board, face, p[0], p[1]), kind, boardId: board.id };
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** The 8 corners and 12 edge midpoints of a board's box, in world mm (turned with the board). */
export function boxPoints(board: Solid): { p: Vec3; kind: 'corner' | 'midpoint' }[] {
  const size = localSize(board);
  const out: { p: Vec3; kind: 'corner' | 'midpoint' }[] = [];
  const at = (i: number, axis: number) => (i === 0 ? 0 : i === 1 ? size[axis] : size[axis] / 2);
  const tidy = (v: number) => Math.round(v * 1e6) / 1e6;
  for (const i of [0, 1, 2])
    for (const j of [0, 1, 2])
      for (const k of [0, 1, 2]) {
        const mids = Number(i === 2) + Number(j === 2) + Number(k === 2);
        if (mids > 1) continue;
        const p = localPointWorld(board, [at(i, 0), at(j, 1), at(k, 2)]).map(tidy) as Vec3;
        out.push({ p, kind: mids ? 'midpoint' : 'corner' });
      }
  return out;
}

/**
 * Where the tape measure lands for a hit on a board's face. A corner or edge
 * midpoint of any board within `tol` mm wins, so the corner where two boards
 * meet grabs the cursor whichever face was hit; otherwise the point snaps
 * within the face it hit.
 */
export function snapMeasure(boards: Solid[], hitBoard: Solid, face: FaceRef, hit: Vec3, tol: number): MeasurePoint {
  let best: MeasurePoint | null = null;
  let bestD = tol;
  for (const b of boards as Board[]) {
    for (const pt of boxPoints(b)) {
      const d = distance(hit, pt.p);
      const better = d < bestD - 1e-6 || (Math.abs(d - bestD) <= 1e-6 && best?.kind === 'midpoint' && pt.kind === 'corner');
      if (d <= tol && (!best || better)) {
        best = { p: pt.p, kind: pt.kind, boardId: b.id };
        bestD = d;
      }
    }
  }
  return best ?? snapOnFace(hitBoard, face, hit, tol);
}

export function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
}

/** How far apart two points are along each world axis (always positive). */
export function axisDeltas(a: Vec3, b: Vec3): Vec3 {
  return [Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), Math.abs(b[2] - a[2])];
}

/**
 * Text for a measurement: the straight-line distance, and when the two points
 * are not in line along one axis, how far apart they are along each axis
 * (X is left-right, Y up-down, Z front-back).
 */
export function measureText(a: Vec3, b: Vec3, unit: UnitSystem): { total: string; parts: string | null } {
  const d = axisDeltas(a, b);
  const total = formatLength(distance(a, b), unit);
  const nonZero = d.filter((x) => x > 0.05).length;
  if (nonZero <= 1) return { total, parts: null };
  const names = ['X', 'Y', 'Z'];
  const parts = d
    .map((x, i) => (x > 0.05 ? `${names[i]} ${formatLength(x, unit)}` : ''))
    .filter(Boolean)
    .join('  ');
  return { total, parts };
}

export function addDimension(project: Project, dim: Dimension): Project {
  if (distance(dim.a, dim.b) < 0.01) return project;
  return { ...project, dimensions: [...(project.dimensions ?? []), dim] };
}

export function removeDimension(project: Project, id: string): Project {
  const dims = (project.dimensions ?? []).filter((d) => d.id !== id);
  const next = { ...project };
  if (dims.length) next.dimensions = dims;
  else delete next.dimensions;
  return next;
}

export function clearDimensions(project: Project): Project {
  const next = { ...project };
  delete next.dimensions;
  return next;
}
