// Push/pull a whole board face, like SketchUp's push/pull or SolidWorks'
// "up to surface": drag one end, edge or face of a part out or in and the part
// grows or shrinks that way. The opposite face stays exactly where it is,
// however the part is turned. Holes, pockets and sketches stay where they are
// on the wood, and the cut list follows the new size because the size is the
// board's own length, width or thickness.

import { faceAxes, faceNormalWorld, facePointWorld, localDirWorld, localPointWorld, localSize, type Vec3 } from './faces';
import type { Board, Cut, FaceRef, Sketch, Solid } from './model';
import { moveShape } from './pattern';

/** The smallest a board can be pushed down to, mm. */
export const MIN_SIZE = 1;

const SIZE_KEYS = ['length', 'width', 'thickness'] as const;

/** Plain words for what pushing a face changes: "length", "width" or "thickness". */
export function sizeName(face: FaceRef): (typeof SIZE_KEYS)[number] {
  return SIZE_KEYS[face.axis];
}

/**
 * Whether a face can be pushed. A shaped board keeps its outline, so it can
 * only get thicker or thinner through the outline (along its profile axis).
 */
export function canPushFace(b: Board, face: FaceRef): boolean {
  return !b.profile || b.profile.axis === face.axis;
}

/** The furthest a face can be pushed in (a negative amount) before the board gets too thin. */
export function pushLimit(b: Solid, face: FaceRef, minSize = MIN_SIZE): number {
  return -(localSize(b)[face.axis] - minSize);
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

/** Slide a sketch or cut along with the wood when the low side of `axis` moves by `delta`. */
function shiftOnFace<T extends Sketch | Cut>(item: T, axis: number, delta: number): T {
  if (!item.shape || item.face.axis === axis) return item;
  const [ua, va] = faceAxes(item.face);
  const du = ua === axis ? delta : 0;
  const dv = va === axis ? delta : 0;
  return { ...item, shape: moveShape(item.shape, du, dv) };
}

/**
 * Push one face of a board out (+ amount, mm) or in (-). The opposite face
 * stays put. The board can't go thinner than `minSize`. A part that was
 * extruded from a sketch keeps its new size from then on: it no longer
 * rebuilds from that sketch.
 */
export function pushFace(b: Board, face: FaceRef, amount: number, minSize = MIN_SIZE): Board {
  const a = Math.max(amount, pushLimit(b, face, minSize));
  if (Math.abs(a) < 1e-9 || !canPushFace(b, face)) return b;
  const key = SIZE_KEYS[face.axis];
  const old = localSize(b)[face.axis];
  // The middle of the face that stays put, before and after.
  const anchorBefore: Vec3 = [0, 0, 0];
  const anchorAfter: Vec3 = [0, 0, 0];
  for (const i of [0, 1, 2] as const) {
    if (i === face.axis) continue;
    anchorBefore[i] = anchorAfter[i] = localSize(b)[i] / 2;
  }
  if (face.side === 0) {
    anchorBefore[face.axis] = old;
    anchorAfter[face.axis] = old + a;
  }
  const grown: Board = { ...b, [key]: round(old + a) };
  const w0 = localPointWorld(b, anchorBefore);
  const w1 = localPointWorld(grown, anchorAfter);
  grown.position = [0, 1, 2].map((i) => round(b.position[i] + w0[i] - w1[i])) as Vec3;
  // Growing the low side moves where (0, 0) is on the faces that run along it.
  if (face.side === 0) {
    if (b.cuts) grown.cuts = b.cuts.map((c) => shiftOnFace(c, face.axis, a));
    if (b.sketches) grown.sketches = b.sketches.map((s) => shiftOnFace(s, face.axis, a));
  }
  delete grown.source;
  return grown;
}

const round = (v: number) => Math.round(v * 1e4) / 1e4;

/** Somewhere a pushed face can stop: level with a face of another part, a wall, or the floor. */
export interface PushStop {
  /** How far to push to get there, mm (+ out, - in). */
  amount: number;
  /** The part or wall it lines up with, or 'floor'. */
  id: string;
  name: string;
  /** The part or wall is right in front of (or behind) the face, not off to one side. */
  inLine: boolean;
}

/**
 * Where a pushed face could stop: level with the near and far faces of every
 * other part or wall, and the floor. Like SketchUp, a part does not have to
 * be right in front of the face: a vanity top sitting on a side panel can be
 * pulled out level with the far side panel. Parts right in front of the face
 * (`inLine`) win a tie. Sorted nearest first; stops that would make the
 * board too thin are left out.
 */
export function pushStops(b: Solid, face: FaceRef, others: Solid[], minSize = MIN_SIZE): PushStop[] {
  const n = faceNormalWorld(b, face);
  const origin = facePointWorld(b, face, 0, 0);
  const [ua, va] = faceAxes(face);
  const u = localDirWorld(b, ua);
  const v = localDirWorld(b, va);
  const [fu, fv] = [localSize(b)[ua], localSize(b)[va]];
  const limit = pushLimit(b, face, minSize);
  const stops: PushStop[] = [];
  const add = (amount: number, id: string, name: string, inLine: boolean) => {
    const a = round(amount);
    if (a < limit - 1e-6 || Math.abs(a) < 1e-6) return;
    if (!stops.some((s) => s.id === id && Math.abs(s.amount - a) < 1e-6)) stops.push({ amount: a, id, name, inLine });
  };
  const TOL = 0.5;
  for (const o of others) {
    if (o.id === b.id) continue;
    const s = localSize(o);
    const corners: Vec3[] = [];
    for (let i = 0; i < 8; i++) corners.push(localPointWorld(o, [i & 1 ? s[0] : 0, i & 2 ? s[1] : 0, i & 4 ? s[2] : 0]));
    const rel = corners.map((c) => sub(c, origin));
    const us = rel.map((r) => dot(r, u));
    const vs = rel.map((r) => dot(r, v));
    const inLine = Math.min(...us) < fu - TOL && Math.max(...us) > TOL && Math.min(...vs) < fv - TOL && Math.max(...vs) > TOL;
    const ns = rel.map((r) => dot(r, n));
    add(Math.min(...ns), o.id, o.name, inLine);
    add(Math.max(...ns), o.id, o.name, inLine);
  }
  // The floor, when the face looks straight down or up.
  if (Math.abs(n[1]) > 0.999) add(-origin[1] / n[1], 'floor', 'the floor', true);
  return stops.sort((p, q) => Math.abs(p.amount) - Math.abs(q.amount));
}

/** The stop nearest to a dragged amount, if it is within `tolerance` mm. */
export function nearestStop(stops: PushStop[], amount: number, tolerance: number): PushStop | null {
  let best: PushStop | null = null;
  for (const s of stops) {
    const d = Math.abs(s.amount - amount);
    if (d > tolerance) continue;
    const bd = best ? Math.abs(best.amount - amount) : Infinity;
    if (d < bd - 0.01 || (Math.abs(d - bd) <= 0.01 && s.inLine && !best!.inLine)) best = s;
  }
  return best;
}
