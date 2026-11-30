// Push/pull: drag a sketch along its face's normal. Out of the face extrudes a
// new part; into the face cuts. Amounts are signed mm: + out, - in.

import { faceAxes, faceNormalWorld, facePointWorld, localDirWorld, localSize, type Vec3 } from './faces';
import type { Board, FaceRef } from './model';
import { parseLength, type UnitSystem } from './units';

/** The face's sketch frame in world space: (0, 0) corner, u and v directions, outward normal. */
export function faceFrame(b: Board, face: FaceRef): { origin: Vec3; u: Vec3; v: Vec3; n: Vec3 } {
  const [ua, va] = faceAxes(face);
  return { origin: facePointWorld(b, face, 0, 0), u: localDirWorld(b, ua), v: localDirWorld(b, va), n: faceNormalWorld(b, face) };
}

/**
 * Turn mouse movement into a push/pull change, in mm. `axis` is how far (in
 * screen pixels, y down) the face normal's tip moves on screen for `axisMm` of
 * travel. When the normal points almost straight at the viewer it barely shows
 * on screen, so moving the mouse up means "out" at `fallbackMmPerPx`.
 */
export function screenPull(dx: number, dy: number, axis: [number, number], axisMm: number, fallbackMmPerPx: number): number {
  const len = Math.hypot(axis[0], axis[1]);
  if (len < 15) return -dy * fallbackMmPerPx;
  return ((dx * axis[0] + dy * axis[1]) / len) * (axisMm / len);
}

/** How deep the board is behind a face (the most a cut can go). */
export function depthBehind(b: Board, face: FaceRef): number {
  return localSize(b)[face.axis];
}

export type PullResult =
  | { kind: 'extrude'; distance: number }
  | { kind: 'cut'; depth: number | null }
  | null;

/**
 * What a push/pull amount means: out = extrude, in = cut (all the way through
 * once it reaches the far side). Tiny amounts mean nothing. With `twoWay` (a
 * sketch on a plane) both directions extrude.
 */
export function pullResult(amount: number, maxDepth: number, twoWay = false): PullResult {
  if (Math.abs(amount) < 0.5) return null;
  // On a plane there is nothing to cut: both ways pull out a new part (negative = out of the back).
  if (twoWay) return { kind: 'extrude', distance: amount };
  if (amount > 0) return { kind: 'extrude', distance: amount };
  return { kind: 'cut', depth: -amount >= maxDepth - 1e-6 ? null : -amount };
}

/** Keep a drag within what the current job allows (a cut only goes in, an extrude only out). */
export function clampPull(amount: number, maxDepth: number, only?: 'cut' | 'extrude', twoWay = false): number {
  if (twoWay) return amount;
  let a = Math.max(amount, -maxDepth);
  if (only === 'cut') a = Math.min(a, 0);
  if (only === 'extrude') a = Math.max(a, 0);
  return a;
}

/**
 * A typed length for push/pull. A plain length keeps the current direction;
 * a leading "-" flips it. Returns null if it can't be read.
 */
export function parsePull(text: string, unit: UnitSystem, current: number): number | null {
  const t = text.trim();
  const flip = t.startsWith('-');
  const mm = parseLength(flip ? t.slice(1) : t, unit);
  if (mm === null || mm <= 0) return null;
  const sign = current < 0 ? -1 : 1;
  return (flip ? -sign : sign) * mm;
}
