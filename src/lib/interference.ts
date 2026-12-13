// Interference Detection and collision checks: do two solids share any volume?

import { poseApply, type Pose } from './assembly';
import type { BuiltPart } from './build';
import { kernel } from './kernel';
import type { Vec3 } from './quat';

export interface Solid {
  id: string;
  built: BuiltPart;
  pose: Pose;
}

type Box = { min: Vec3; max: Vec3 };

export function worldBox(built: BuiltPart, pose: Pose): Box | null {
  const b = built.bbox;
  if (!b) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const x of [b.min[0], b.max[0]])
    for (const y of [b.min[1], b.max[1]])
      for (const z of [b.min[2], b.max[2]]) {
        const w = poseApply(pose, [x, y, z]);
        for (let i = 0; i < 3; i++) {
          min[i] = Math.min(min[i], w[i]);
          max[i] = Math.max(max[i], w[i]);
        }
      }
  return { min, max };
}

const boxesOverlap = (a: Box, b: Box, tol = 1e-6): boolean => [0, 1, 2].every((i) => a.min[i] < b.max[i] - tol && b.min[i] < a.max[i] - tol);

/** The solid moved to where its component sits. The caller owns (and should delete) the result. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function posedShape(built: BuiltPart, pose: Pose): any {
  if (!built.shape) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let s: any = built.shape.clone();
  const [x, y, z, w] = pose.quat;
  const sin = Math.hypot(x, y, z);
  if (sin > 1e-9) {
    const angle = (2 * Math.atan2(sin, w) * 180) / Math.PI;
    s = s.rotate(angle, [0, 0, 0], [x / sin, y / sin, z / sin]);
  }
  if (pose.pos[0] || pose.pos[1] || pose.pos[2]) s = s.translate(pose.pos);
  return s;
}

/** Volume two solids share (0 when they only touch). */
export function overlapVolume(a: Solid, b: Solid): number {
  const ba = worldBox(a.built, a.pose);
  const bb = worldBox(b.built, b.pose);
  if (!ba || !bb || !boxesOverlap(ba, bb)) return 0;
  const k = kernel();
  const sa = posedShape(a.built, a.pose);
  const sb = posedShape(b.built, b.pose);
  if (!sa || !sb) return 0;
  try {
    const common = sa.intersect(sb);
    const v = k.measureVolume(common);
    common.delete?.();
    return v > 1e-3 ? v : 0;
  } catch {
    return 0;
  } finally {
    sa.delete?.();
    sb.delete?.();
  }
}

/** Every pair of solids that overlap, with the shared volume in mm³. */
export function interferences(solids: Solid[]): { a: string; b: string; volume: number }[] {
  const out: { a: string; b: string; volume: number }[] = [];
  for (let i = 0; i < solids.length; i++)
    for (let j = i + 1; j < solids.length; j++) {
      const volume = overlapVolume(solids[i], solids[j]);
      if (volume > 0) out.push({ a: solids[i].id, b: solids[j].id, volume });
    }
  return out;
}

/** Does one solid run into any of the others? (Move Component with Collision Detection.) */
export function collides(moving: Solid[], others: Solid[]): boolean {
  for (const m of moving) for (const o of others) if (overlapVolume(m, o) > 0) return true;
  return false;
}
