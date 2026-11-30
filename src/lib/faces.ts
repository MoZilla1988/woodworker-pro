// Board faces, sketch coordinates, and the cut and extrude math.
//
// A board has its own local axes: 0 = length (with the grain), 1 = width,
// 2 = thickness, each running from 0 to that dimension. Its orientation maps
// each local axis onto a world axis with no flips, so local (0,0,0) is the
// board's min corner in its box frame (where it sits before any free
// rotation; see pose.ts). Functions named "...World" give real world places,
// turned with the board. A face is one side of one local axis. A sketch on a
// face uses (u, v): distances along the face's two other local axes, measured
// from the face's low corner.

import { newId, type Axis, type Board, type Cut, type FaceRef, type ProfilePoint, type Repeat, type SketchShape, type Solid } from './model';
import { clampRepeat, repeatShape } from './pattern';
import { dirFromWorld, dirToWorld, fromWorld, rotateSolid, solidCentre, toWorld } from './pose';
import { isCurvedOrShaped, profileBounds, shapeToProfile, transformProfile } from './profile';

export type Vec3 = [number, number, number];

const WORLD_INDEX: Record<Axis, number> = { x: 0, y: 1, z: 2 };
const WORLD_AXIS: Axis[] = ['x', 'y', 'z'];

/** Board dimension along each local axis. */
export function localSize(b: Solid): Vec3 {
  return [b.length, b.width, b.thickness];
}

/** World axis index (0 = x, 1 = y, 2 = z) that a local axis runs along. */
export function worldIndexOf(b: Solid, localAxis: number): number {
  const o = b.orientation;
  return WORLD_INDEX[[o.length, o.width, o.thickness][localAxis]];
}

/** Local axis that runs along a world axis index. */
export function localIndexOf(b: Solid, worldIndex: number): number {
  for (let a = 0; a < 3; a++) if (worldIndexOf(b, a) === worldIndex) return a;
  throw new Error('bad orientation');
}

/** A point in board-local coordinates -> world offset from the board's min corner. */
export function localToWorld(b: Solid, p: Vec3): Vec3 {
  const out: Vec3 = [0, 0, 0];
  for (let a = 0; a < 3; a++) out[worldIndexOf(b, a)] = p[a];
  return out;
}

/** A world offset from the board's min corner -> board-local coordinates. */
export function worldToLocal(b: Solid, w: Vec3): Vec3 {
  const out: Vec3 = [0, 0, 0];
  for (let a = 0; a < 3; a++) out[a] = w[worldIndexOf(b, a)];
  return out;
}

/** The two local axes that span a face, in increasing order: [u, v]. */
export function faceAxes(face: FaceRef): [number, number] {
  return face.axis === 0 ? [1, 2] : face.axis === 1 ? [0, 2] : [0, 1];
}

/** Size of a face along u and v. */
export function faceSize(b: Solid, face: FaceRef): [number, number] {
  const s = localSize(b);
  const [ua, va] = faceAxes(face);
  return [s[ua], s[va]];
}

/** Plain-language face names for woodworkers. */
export function faceLabel(face: FaceRef): string {
  const names = [
    ['Left end', 'Right end'],
    ['Back edge', 'Front edge'],
    ['Bottom face', 'Top face'],
  ];
  return names[face.axis][face.side];
}

/** Plain-language names for measuring along each local axis. */
export const AXIS_MEASURE = ['From end', 'From edge', 'From face'];

/** Unit outward normal of a face in world space, turned with the board. */
export function faceNormalWorld(b: Solid, face: FaceRef): Vec3 {
  const n: Vec3 = [0, 0, 0];
  n[worldIndexOf(b, face.axis)] = face.side === 1 ? 1 : -1;
  return dirToWorld(b, n);
}

/** A board-local direction (one unit along a local axis) in world space. */
export function localDirWorld(b: Solid, localAxis: number): Vec3 {
  const d: Vec3 = [0, 0, 0];
  d[localAxis] = 1;
  return dirToWorld(b, localToWorld(b, d));
}

/** A point in board-local coordinates -> its real world place. */
export function localPointWorld(b: Solid, p: Vec3): Vec3 {
  const w = localToWorld(b, p);
  return toWorld(b, [w[0] + b.position[0], w[1] + b.position[1], w[2] + b.position[2]]);
}

/** A real world point -> board-local coordinates. */
export function worldPointLocal(b: Solid, p: Vec3): Vec3 {
  const q = fromWorld(b, p);
  return worldToLocal(b, [q[0] - b.position[0], q[1] - b.position[1], q[2] - b.position[2]]);
}

/**
 * World position (absolute) of a sketch point (u, v) on a face, lifted `lift` mm
 * out of the face so overlays draw on top of it.
 */
export function facePointWorld(b: Solid, face: FaceRef, u: number, v: number, lift = 0): Vec3 {
  const [ua, va] = faceAxes(face);
  const local: Vec3 = [0, 0, 0];
  local[ua] = u;
  local[va] = v;
  local[face.axis] = face.side === 1 ? localSize(b)[face.axis] + lift : -lift;
  return localPointWorld(b, local);
}

/** Sketch (u, v) of an absolute world point, projected onto a face's plane. */
export function worldToFaceUV(b: Solid, face: FaceRef, p: Vec3): [number, number] {
  const local = worldPointLocal(b, p);
  const [ua, va] = faceAxes(face);
  return [local[ua], local[va]];
}

/** Which face of a board a ray hit, from the hit's world normal. */
export function faceFromNormal(b: Solid, worldNormal: Vec3): FaceRef {
  const normal = dirFromWorld(b, worldNormal);
  let wi = 0;
  for (let i = 1; i < 3; i++) if (Math.abs(normal[i]) > Math.abs(normal[wi])) wi = i;
  return { axis: localIndexOf(b, wi) as 0 | 1 | 2, side: normal[wi] > 0 ? 1 : 0 };
}

/** Range along the face's axis that a cut removes, in local coordinates. */
function cutRange(b: Board, cut: Cut): [number, number] {
  const size = localSize(b)[cut.face.axis];
  const depth = cut.depth === null ? size : Math.min(cut.depth, size);
  return cut.face.side === 1 ? [size - depth, size] : [0, depth];
}

export type CutPrimitive =
  | { kind: 'box'; min: Vec3; max: Vec3 }
  | { kind: 'cylinder'; radius: number; height: number; base: Vec3; direction: Vec3 }
  | { kind: 'prism'; frame: PrismFrame; points: ProfilePoint[]; height: number };

/**
 * Where to draw an outline so that extruding it along +normal sweeps the
 * board's local `axis`. The kernel's sketch plane has y = normal x xDir; when
 * that is not the face's v direction we feed it (v, u) instead (`swap`).
 */
export interface PrismFrame {
  origin: Vec3;
  xDir: Vec3;
  normal: Vec3;
  swap: boolean;
}

const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

function unit(b: Solid, localAxis: number): Vec3 {
  const d: Vec3 = [0, 0, 0];
  d[localAxis] = 1;
  return localToWorld(b, d);
}

/** Sketch plane for an outline on local `axis`, at local coordinate `start`. */
export function prismFrame(b: Board, axis: 0 | 1 | 2, start: number): PrismFrame {
  const [ua, va] = faceAxes({ axis, side: 1 });
  const U = unit(b, ua);
  const V = unit(b, va);
  const N = unit(b, axis);
  const y = cross(N, U);
  const swap = !(y[0] === V[0] && y[1] === V[1] && y[2] === V[2]);
  const o: Vec3 = [0, 0, 0];
  o[axis] = start;
  return { origin: localToWorld(b, o), xDir: swap ? V : U, normal: N, swap };
}

/** Outline points as the kernel should receive them for a frame. */
export function framePoints(frame: PrismFrame, points: ProfilePoint[]): ProfilePoint[] {
  return frame.swap ? transformProfile(points, 0, 0, true) : points;
}

/**
 * The solid a cut removes, in world-aligned coordinates relative to the
 * board's min corner. Cut tools extend slightly past the face so the boolean
 * leaves clean openings.
 */
export function cutPrimitive(b: Board, cut: Cut): CutPrimitive {
  const EPS = 0.01;
  const [lo, hi] = cutRange(b, cut);
  const size = localSize(b)[cut.face.axis];
  const start = lo <= 0 ? -EPS : lo;
  const end = hi >= size ? size + EPS : hi;
  const [ua, va] = faceAxes(cut.face);
  const s = cut.shape;
  if (s.kind === 'profile' || (s.kind === 'rect' && (s.r ?? 0) > 0)) {
    return {
      kind: 'prism',
      frame: prismFrame(b, cut.face.axis, start),
      points: shapeToProfile(s),
      height: end - start,
    };
  }
  if (s.kind === 'rect') {
    const lmin: Vec3 = [0, 0, 0];
    const lmax: Vec3 = [0, 0, 0];
    lmin[ua] = s.u;
    lmax[ua] = s.u + s.w;
    lmin[va] = s.v;
    lmax[va] = s.v + s.h;
    lmin[cut.face.axis] = start;
    lmax[cut.face.axis] = end;
    return { kind: 'box', min: localToWorld(b, lmin), max: localToWorld(b, lmax) };
  }
  const base: Vec3 = [0, 0, 0];
  base[ua] = s.u;
  base[va] = s.v;
  base[cut.face.axis] = start;
  const dir: Vec3 = [0, 0, 0];
  dir[cut.face.axis] = 1;
  return {
    kind: 'cylinder',
    radius: s.d / 2,
    height: end - start,
    base: localToWorld(b, base),
    direction: localToWorld(b, dir),
  };
}

/** One cutting solid per copy of the cut's shape. */
export function cutPrimitives(b: Board, cut: Cut): CutPrimitive[] {
  return repeatShape(cut.shape, cut.repeat).map((shape) => cutPrimitive(b, { ...cut, shape }));
}

/** How many copies a cut makes. */
export function cutCopies(cut: Cut): number {
  return cut.repeat ? repeatShape(cut.shape, cut.repeat).length : 1;
}

/** What kind of cut this is, in woodworking words. */
export function cutKind(b: Board, c: Cut): 'hole' | 'pocket' | 'cutout' {
  if (c.shape.kind === 'circle') return 'hole';
  return c.depth === null || c.depth >= localSize(b)[c.face.axis] ? 'cutout' : 'pocket';
}

/**
 * Extrude a sketch outward from a face into a new board. The new board's
 * longest side becomes its length (with the grain) and its shortest its
 * thickness, so the cut list stays correct. Anything but a plain rectangle
 * becomes a shaped board whose box is the rough stock.
 */
export function extrudeToBoard(
  b: Board,
  face: FaceRef,
  shape: SketchShape,
  distance: number,
  name: string,
): Board {
  const [ua, va] = faceAxes(face);
  const ui = worldIndexOf(b, ua);
  const vi = worldIndexOf(b, va);
  const ni = worldIndexOf(b, face.axis);
  const outline = shapeToProfile(shape);
  const { min, max } = profileBounds(outline);
  const position: Vec3 = [0, 0, 0];
  position[ui] = b.position[ui] + min[0];
  position[vi] = b.position[vi] + min[1];
  position[ni] =
    face.side === 1 ? b.position[ni] + localSize(b)[face.axis] : b.position[ni] - distance;
  const dims = [
    { size: max[0] - min[0], axis: WORLD_AXIS[ui] },
    { size: max[1] - min[1], axis: WORLD_AXIS[vi] },
    { size: distance, axis: WORLD_AXIS[ni] },
  ].sort((p, q) => q.size - p.size);
  const nb: Board = {
    id: newId(),
    name,
    material: b.material,
    length: dims[0].size,
    width: dims[1].size,
    thickness: dims[2].size,
    position,
    orientation: { length: dims[0].axis, width: dims[1].axis, thickness: dims[2].axis },
    cuts: [],
  };
  if (isCurvedOrShaped(shape)) {
    const axis = dims.findIndex((d) => d.axis === WORLD_AXIS[ni]) as 0 | 1 | 2;
    const [na] = faceAxes({ axis, side: 1 });
    const swap = dims[na].axis !== WORLD_AXIS[ui];
    nb.profile = { axis, points: transformProfile(outline, -min[0], -min[1], swap) };
  }
  // Made in the parent's box frame; a turned parent turns the new part with it.
  return b.rotation ? rotateSolid(nb, b.rotation, solidCentre(b)) : nb;
}

/** Normalise a rectangle so w and h are positive. */
export function normalizeShape(s: SketchShape): SketchShape {
  if (s.kind === 'circle') return { ...s, d: Math.abs(s.d) };
  if (s.kind === 'profile') return s;
  const out: SketchShape = {
    kind: 'rect',
    u: Math.min(s.u, s.u + s.w),
    v: Math.min(s.v, s.v + s.h),
    w: Math.abs(s.w),
    h: Math.abs(s.h),
  };
  if (s.r) out.r = Math.min(Math.abs(s.r), out.w / 2, out.h / 2);
  return out;
}

/** Short description of a board's cuts for the cut list, e.g. "2 holes, 1 pocket". */
export function cutSummary(b: Board): string {
  const counts = { hole: 0, pocket: 0, cutout: 0 };
  for (const c of b.cuts ?? []) counts[cutKind(b, c)] += cutCopies(c);
  const parts = Object.entries(counts)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${k}${n > 1 ? 's' : ''}`);
  if (b.profile) parts.unshift('shaped, size is rough stock');
  return parts.join(', ');
}

export function newCut(face: FaceRef, shape: SketchShape, depth: number | null, repeat?: Repeat): Cut {
  const cut: Cut = { id: newId(), face, shape: normalizeShape(shape), depth };
  if (repeat && repeatShape(shape, repeat).length > 1) cut.repeat = clampRepeat(repeat);
  return cut;
}
