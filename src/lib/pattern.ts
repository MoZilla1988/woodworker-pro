// Repeating a sketch shape on the same face: copies in a row along the face's
// u direction, and rows of those along v. Spacing is from one copy to the next
// (the same point on each copy), in mm.

import type { SketchShape } from './model';
import { profileBounds, shapeToProfile } from './profile';

export interface Repeat {
  /** Copies along u (1 = just the shape). */
  countU: number;
  /** Distance from one copy to the next along u. */
  stepU: number;
  /** Rows along v (1 = one row). */
  countV: number;
  /** Distance from one row to the next along v. */
  stepV: number;
}

export const MAX_COPIES = 200;

/** The shape moved by (du, dv). */
export function moveShape(s: SketchShape, du: number, dv: number): SketchShape {
  if (s.kind === 'profile') {
    return { kind: 'profile', points: s.points.map((p) => ({ ...p, u: p.u + du, v: p.v + dv })) };
  }
  return { ...s, u: s.u + du, v: s.v + dv };
}

/** Bounding box of a shape on the face: [minU, minV, maxU, maxV]. */
export function shapeBounds(s: SketchShape): [number, number, number, number] {
  const { min, max } = profileBounds(shapeToProfile(s));
  return [min[0], min[1], max[0], max[1]];
}

/** Clean up counts so they are whole numbers from 1 up, within MAX_COPIES in total. */
export function clampRepeat(r: Repeat): Repeat {
  const cu = Math.max(1, Math.min(MAX_COPIES, Math.round(r.countU) || 1));
  const cv = Math.max(1, Math.min(Math.floor(MAX_COPIES / cu), Math.round(r.countV) || 1));
  return { ...r, countU: cu, countV: cv };
}

/** Every copy of the shape, row by row. The first one is the shape itself. */
export function repeatShape(s: SketchShape, repeat: Repeat | undefined): SketchShape[] {
  if (!repeat) return [s];
  const r = clampRepeat(repeat);
  const out: SketchShape[] = [];
  for (let j = 0; j < r.countV; j++) {
    for (let i = 0; i < r.countU; i++) {
      out.push(i === 0 && j === 0 ? s : moveShape(s, i * r.stepU, j * r.stepV));
    }
  }
  return out;
}

/** A sensible starting spacing: the shape's size plus a 1/2" (12.7 mm) gap. */
export function defaultRepeat(s: SketchShape): Repeat {
  const [u0, v0, u1, v1] = shapeBounds(s);
  return { countU: 1, stepU: u1 - u0 + 12.7, countV: 1, stepV: v1 - v0 + 12.7 };
}

/** True if every copy stays on a face of size (fu, fv). */
export function repeatFits(s: SketchShape, repeat: Repeat | undefined, fu: number, fv: number): boolean {
  const tol = 1e-6;
  return repeatShape(s, repeat).every((c) => {
    const [u0, v0, u1, v1] = shapeBounds(c);
    return u0 >= -tol && v0 >= -tol && u1 <= fu + tol && v1 <= fv + tol;
  });
}

/** True if any two copies overlap (their boxes touch or cross). */
export function copiesOverlap(s: SketchShape, repeat: Repeat | undefined): boolean {
  if (!repeat) return false;
  const r = clampRepeat(repeat);
  const [u0, v0, u1, v1] = shapeBounds(s);
  const overlapU = r.countU > 1 && Math.abs(r.stepU) < u1 - u0;
  const overlapV = r.countV > 1 && Math.abs(r.stepV) < v1 - v0;
  return overlapU || overlapV;
}

/**
 * Spacing that spreads `count` copies evenly along one direction of a face
 * `faceSize` long, leaving the same margin at the far end as the shape has at
 * the near end (`start`). `size` is the shape's size in that direction.
 */
export function evenStep(start: number, size: number, faceSize: number, count: number): number {
  if (count <= 1) return 0;
  return (faceSize - 2 * start - size) / (count - 1);
}
