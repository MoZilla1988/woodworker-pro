// Assemblies: where every component sits, and the mate solver that moves
// components so their mates (coincident, concentric, distance ...) hold.

import type { BuiltPart } from './build';
import {
  findDoc,
  type AssemblyDoc,
  type Component,
  type GeoRef,
  type Id,
  type Mate,
  type MateEnd,
  type MateType,
  type PartDoc,
  type Project,
  type Doc,
} from './doc';
import { matchEdge, matchFace, STD_FRAMES } from './frames';
import { MATE_SPECS, mateComponents } from './mateSpecs';
import { add, cross, dot, len, normalize, qAboutAxisToward, qFromUnitVectors, qMul, qNormalize, qRotate, scale, sub, type Quat, type Vec3 } from './quat';

export interface Pose {
  pos: Vec3;
  quat: Quat;
}

export const IDENTITY_POSE: Pose = { pos: [0, 0, 0], quat: [0, 0, 0, 1] };

export const poseApply = (p: Pose, v: Vec3): Vec3 => add(qRotate(p.quat, v), p.pos);
export const poseDir = (p: Pose, v: Vec3): Vec3 => qRotate(p.quat, v);
/** The pose that does `b` first, then `a`. */
export const poseMul = (a: Pose, b: Pose): Pose => ({ pos: poseApply(a, b.pos), quat: qNormalize(qMul(a.quat, b.quat)) });
export const poseInverse = (p: Pose): Pose => {
  const q: Quat = [-p.quat[0], -p.quat[1], -p.quat[2], p.quat[3]];
  return { quat: q, pos: scale(qRotate(q, p.pos), -1) };
};

/** One part placed in an assembly (through any number of sub-assemblies). */
export interface Instance {
  /** Component ids from the top assembly down to this part. */
  path: Id[];
  part: PartDoc;
  configId?: Id;
  pose: Pose;
  hidden: boolean;
}

export type GetBuilt = (part: PartDoc, configId?: Id) => BuiltPart | null;

/** How far each top-level component is moved by the exploded view (t = 0..1). */
export function explodeOffsets(asm: AssemblyDoc, t: number): Map<Id, Vec3> {
  const out = new Map<Id, Vec3>();
  if (t <= 0) return out;
  // Steps play one after another, so t is spread across them.
  const n = asm.explode.length;
  asm.explode.forEach((step, i) => {
    const local = Math.max(0, Math.min(1, t * n - i));
    for (const id of step.components) out.set(id, add(out.get(id) ?? [0, 0, 0], scale(step.move, local)));
  });
  return out;
}

/** Every part in an assembly with where it is, sub-assemblies opened up. */
export function instances(project: Project, asm: AssemblyDoc, explode = 0, parent: Pose = IDENTITY_POSE, prefix: Id[] = [], hiddenAbove = false, depth = 0): Instance[] {
  const out: Instance[] = [];
  if (depth > 12) return out;
  const offs = explodeOffsets(asm, explode);
  for (const c of asm.components) {
    if (c.suppressed) continue;
    const doc = findDoc(project, c.ref);
    if (!doc || doc.kind === 'drawing') continue;
    const off = offs.get(c.id);
    const pose = poseMul(parent, { pos: off ? add(c.pos, off) : c.pos, quat: c.quat });
    const path = [...prefix, c.id];
    const hidden = hiddenAbove || !!c.hidden;
    if (doc.kind === 'part') out.push({ path, part: doc, configId: c.config, pose, hidden });
    else out.push(...instances(project, doc, doc.exploded ? 1 : 0, pose, path, hidden, depth + 1));
  }
  return out;
}

/** SolidWorks-style instance labels: "lid<1>", "lid<2>". */
export function instanceLabels(project: Project, asm: AssemblyDoc): Map<Id, string> {
  const counts = new Map<Id, number>();
  const out = new Map<Id, string>();
  for (const c of asm.components) {
    const n = (counts.get(c.ref) ?? 0) + 1;
    counts.set(c.ref, n);
    const doc = findDoc(project, c.ref);
    out.set(c.id, `${doc?.name ?? 'Missing'}<${n}>`);
  }
  return out;
}

/** Would putting `refId` inside `asm` make an assembly contain itself? */
export function wouldLoop(project: Project, asmId: Id, refId: Id, depth = 0): boolean {
  if (refId === asmId) return true;
  if (depth > 20) return true;
  const doc = findDoc(project, refId);
  if (doc?.kind !== 'assembly') return false;
  return doc.components.some((c) => wouldLoop(project, asmId, c.ref, depth + 1));
}

// ---------------------------------------------------------------- mate geometry

export type Geo = { t: 'plane'; p: Vec3; n: Vec3 } | { t: 'line'; p: Vec3; d: Vec3; r?: number } | { t: 'point'; p: Vec3 };

/** What a reference on a part is, in the part's own space. */
export function localGeo(built: BuiltPart | null, ref: GeoRef): Geo | null {
  if (ref.t === 'origin') return { t: 'point', p: [0, 0, 0] };
  if (ref.t === 'plane') {
    const f = ref.plane.kind === 'std' ? STD_FRAMES[ref.plane.which] : ref.plane.kind === 'plane' ? built?.planes[ref.plane.featureId] : null;
    if (f) return { t: 'plane', p: f.o, n: f.n };
    if (ref.plane.kind === 'face') return localGeo(built, { t: 'face', sig: ref.plane.sig });
    return null;
  }
  if (!built) return null;
  if (ref.t === 'face') {
    const i = matchFace(built.faces, ref.sig, built.alive);
    if (i < 0) return null;
    const f = built.faces[i];
    if (f.sig.kind === 'plane') return { t: 'plane', p: f.sig.p, n: f.sig.n };
    if (f.axis) return { t: 'line', p: f.axis.o, d: f.axis.d, r: f.sig.r };
    return { t: 'point', p: f.sig.p };
  }
  if (ref.t === 'edge') {
    const i = matchEdge(built.edges, ref.sig, built.alive);
    if (i < 0) return null;
    const e = built.edges[i];
    if (e.circle) return { t: 'line', p: e.circle.c, d: e.circle.n, r: e.circle.r };
    if (e.sig.kind === 'line') return { t: 'line', p: e.sig.a, d: normalize(sub(e.sig.b, e.sig.a)) };
    return { t: 'point', p: e.sig.m };
  }
  let best: Vec3 | null = null;
  for (const v of built.vertices) if (!best || len(sub(v, ref.p)) < len(sub(best, ref.p))) best = v;
  return best ? { t: 'point', p: best } : null;
}

export function geoToWorld(g: Geo, pose: Pose): Geo {
  if (g.t === 'plane') return { t: 'plane', p: poseApply(pose, g.p), n: poseDir(pose, g.n) };
  if (g.t === 'line') return { t: 'line', p: poseApply(pose, g.p), d: poseDir(pose, g.d), r: g.r };
  return { t: 'point', p: poseApply(pose, g.p) };
}

/** Pose of the part at the end of a component path, and the part itself. */
export function resolvePath(project: Project, asm: AssemblyDoc, path: Id[], poses?: Map<Id, Pose>): { part: PartDoc; configId?: Id; pose: Pose } | null {
  let cur: AssemblyDoc = asm;
  let pose = IDENTITY_POSE;
  for (let i = 0; i < path.length; i++) {
    const c = cur.components.find((x) => x.id === path[i]);
    if (!c) return null;
    const own = i === 0 && poses?.get(c.id) ? poses.get(c.id)! : { pos: c.pos, quat: c.quat };
    pose = poseMul(pose, own);
    const doc = findDoc(project, c.ref);
    if (!doc || doc.kind === 'drawing') return null;
    if (doc.kind === 'part') return i === path.length - 1 ? { part: doc, configId: c.config, pose } : null;
    cur = doc;
  }
  return null;
}

export function mateEndGeo(project: Project, asm: AssemblyDoc, end: MateEnd, getBuilt: GetBuilt, poses?: Map<Id, Pose>): Geo | null {
  const r = resolvePath(project, asm, end.path, poses);
  if (!r) return null;
  const g = localGeo(getBuilt(r.part, r.configId), end.ref);
  return g ? geoToWorld(g, r.pose) : null;
}

// ---------------------------------------------------------------- small linear algebra

type M3 = [Vec3, Vec3, Vec3];

/** Eigenvectors of a symmetric 3x3 matrix (Jacobi rotations). */
function eigenSym(m: M3): { values: Vec3; vectors: M3 } {
  const a = m.map((r) => [...r]) as number[][];
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 30; sweep++) {
    let off = 0;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] * a[p][q];
    if (off < 1e-22) break;
    for (let p = 0; p < 3; p++)
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-15) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
  }
  return { values: [a[0][0], a[1][1], a[2][2]], vectors: [0, 1, 2].map((j) => [v[0][j], v[1][j], v[2][j]] as Vec3) as M3 };
}

const outer = (a: Vec3): M3 => [scale(a, a[0]), scale(a, a[1]), scale(a, a[2])];
const mAdd = (a: M3, b: M3): M3 => [add(a[0], b[0]), add(a[1], b[1]), add(a[2], b[2])];
const ZERO3: M3 = [
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
];
const projector = (basis: Vec3[]): M3 => basis.reduce((m, b) => mAdd(m, outer(b)), ZERO3);

/** Directions in `allowed` that are square to every direction in `blocked`. */
function remaining(allowed: Vec3[], blocked: Vec3[]): Vec3[] {
  if (!allowed.length) return [];
  if (!blocked.length) return allowed;
  const pS = projector(allowed);
  const pC = projector(blocked);
  // x is in the answer when (I - P_allowed) x = 0 and P_blocked x = 0.
  const m: M3 = [0, 1, 2].map((i) => [0, 1, 2].map((j) => (i === j ? 1 : 0) - pS[i][j] + pC[i][j]) as Vec3) as M3;
  const { values, vectors } = eigenSym(m);
  return vectors.filter((_, i) => Math.abs(values[i]) < 1e-7).map(normalize);
}

/** The move inside `allowed` that best gives `want` along each `blocked` direction. */
function bestMove(allowed: Vec3[], blocked: Vec3[], want: Vec3): Vec3 {
  // Greedy: handle each constrained direction with the allowed direction that serves it best.
  let move: Vec3 = [0, 0, 0];
  let free = allowed;
  for (const c of blocked) {
    const need = dot(sub(want, move), c);
    if (Math.abs(need) < 1e-12 || !free.length) continue;
    // Projection of c onto the free space is the shortest way to gain along c.
    const dir = free.reduce((s, b) => add(s, scale(b, dot(c, b))), [0, 0, 0] as Vec3);
    const gain = dot(dir, c);
    if (gain < 1e-9) continue;
    move = add(move, scale(dir, need / gain));
    free = remaining(free, [c]);
  }
  return move;
}

const perpTo = (d: Vec3): [Vec3, Vec3] => {
  const other: Vec3 = Math.abs(d[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize(cross(d, other));
  return [u, normalize(cross(d, u))];
};

// ---------------------------------------------------------------- the solver

type RotState = { k: 'free' } | { k: 'axis'; d: Vec3; p: Vec3 | null } | { k: 'locked' };

interface Unit {
  pose: Pose;
  rot: RotState;
  /** Directions the unit can still slide in (orthonormal). */
  slide: Vec3[];
}

const ALL: Vec3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

function turn(u: Unit, q: Quat, pivot: Vec3): void {
  u.pose = { quat: qNormalize(qMul(q, u.pose.quat)), pos: add(pivot, qRotate(q, sub(u.pose.pos, pivot))) };
}

/** Turn the unit so direction `from` (on it) points along `to`, within what earlier mates allow. */
function alignDir(u: Unit, from: Vec3, to: Vec3, pivot: Vec3): void {
  if (len(sub(from, to)) < 1e-9) {
    if (u.rot.k === 'free') u.rot = { k: 'axis', d: to, p: null };
    else if (u.rot.k === 'axis' && Math.abs(dot(u.rot.d, to)) < 1 - 1e-9) u.rot = { k: 'locked' };
    return;
  }
  if (u.rot.k === 'free') {
    turn(u, qFromUnitVectors(from, to), pivot);
    u.rot = { k: 'axis', d: to, p: null };
  } else if (u.rot.k === 'axis') {
    const ax = u.rot;
    if (Math.abs(dot(ax.d, from)) > 1 - 1e-9) return; // already along the one axis it can spin about
    turn(u, qAboutAxisToward(ax.d, from, to), ax.p ?? pivot);
    u.rot = { k: 'locked' };
  }
}

function slideTo(u: Unit, want: Vec3, blocked: Vec3[]): void {
  const move = bestMove(u.slide, blocked, want);
  u.pose = { ...u.pose, pos: add(u.pose.pos, move) };
  u.slide = remaining(u.slide, blocked);
}

/** After a line-type mate the unit may only spin about that line. */
function spinAbout(u: Unit, d: Vec3, p: Vec3): void {
  if (u.rot.k === 'axis' && u.rot.p === null && Math.abs(dot(u.rot.d, d)) > 1 - 1e-9) u.rot = { k: 'axis', d, p };
}

/** Flip a direction to whichever sense is closer to `like`. */
const nearer = (d: Vec3, like: Vec3): Vec3 => (dot(d, like) < 0 ? scale(d, -1) : d);

/**
 * Move unit `u` so geometry `a` (on it, in world space at its current pose)
 * meets geometry `b` (held still) the way the mate says. `get` re-reads `a`
 * after the unit has turned.
 */
function applyMate(u: Unit, type: MateType, get: () => Geo | null, b: Geo, value: number, aligned: boolean): void {
  let a = get();
  if (!a) return;
  const dirOf = (g: Geo): Vec3 | null => (g.t === 'plane' ? g.n : g.t === 'line' ? g.d : null);
  const da = dirOf(a);
  const db = dirOf(b);
  // 1. Turn.
  if (da && db) {
    const bothPlanes = a.t === 'plane' && b.t === 'plane';
    let target: Vec3 | null = null;
    switch (type) {
      case 'coincident':
      case 'distance':
      case 'parallel':
      case 'concentric':
        if (a.t === b.t) target = bothPlanes ? scale(db, aligned ? 1 : -1) : nearer(db, da);
        else if (type !== 'concentric') {
          // A line and a plane: the line lies in (or along) the plane, so it is square to the normal.
          const flat = sub(da, scale(db, dot(da, db)));
          target = len(flat) > 1e-9 ? normalize(flat) : perpTo(db)[0];
          if (a.t === 'plane') {
            // The plane's normal must be square to the line instead.
            const f2 = sub(da, scale(db, dot(da, db)));
            target = len(f2) > 1e-9 ? normalize(f2) : perpTo(db)[0];
          }
        }
        break;
      case 'tangent':
        if (a.t !== b.t) {
          const flat = sub(da, scale(db, dot(da, db)));
          target = len(flat) > 1e-9 ? normalize(flat) : perpTo(db)[0];
        } else target = nearer(db, da);
        break;
      case 'perpendicular': {
        const flat = sub(da, scale(db, dot(da, db)));
        target = len(flat) > 1e-9 ? normalize(flat) : perpTo(db)[0];
        break;
      }
      case 'angle': {
        // Keep da in the plane it already makes with db, at the asked angle from it.
        let side = sub(da, scale(db, dot(da, db)));
        side = len(side) > 1e-9 ? normalize(side) : perpTo(db)[0];
        const t = (value * Math.PI) / 180;
        target = normalize(add(scale(db, Math.cos(t)), scale(side, Math.sin(t))));
        break;
      }
    }
    if (target) {
      alignDir(u, da, target, a.p);
      a = get() ?? a;
    }
  }
  // 2. Slide.
  const want = sub(b.p, a.p);
  const n = dirOf(b);
  switch (type) {
    case 'parallel':
    case 'perpendicular':
    case 'angle':
      return;
    case 'concentric':
      if (a.t === 'line' && b.t === 'line') {
        slideTo(u, want, perpTo(b.d));
        spinAbout(u, b.d, b.p);
      } else if (b.t === 'line') slideTo(u, want, perpTo(b.d));
      else slideTo(u, want, ALL);
      return;
    case 'coincident':
    case 'distance':
    case 'tangent': {
      const gap = type === 'distance' ? value : 0;
      if (a.t === 'point' && b.t === 'point') {
        if (!gap) slideTo(u, want, ALL);
        else {
          const dir = len(want) > 1e-9 ? normalize(want) : ([1, 0, 0] as Vec3);
          slideTo(u, scale(dir, len(want) - gap), [dir]);
        }
        return;
      }
      if (a.t === 'plane' && b.t === 'plane') {
        // Anti-aligned faces sit `gap` apart along b's normal; aligned ones are offset the same way.
        slideTo(u, add(want, scale(b.n, gap)), [b.n]);
        return;
      }
      if (a.t === 'line' && b.t === 'line') {
        const radii = type === 'tangent' ? (a.r ?? 0) + (b.r ?? 0) : gap;
        if (!radii) {
          slideTo(u, want, perpTo(b.d));
          spinAbout(u, b.d, b.p);
        } else {
          // Parallel axes held a set distance apart.
          let side = sub(scale(want, -1), scale(b.d, dot(scale(want, -1), b.d)));
          side = len(side) > 1e-9 ? normalize(side) : perpTo(b.d)[0];
          slideTo(u, add(want, scale(side, radii)), [side]);
        }
        return;
      }
      // Mixed kinds: a point or a line against a plane, or a point against a line.
      const plane = a.t === 'plane' ? a : b.t === 'plane' ? b : null;
      const other = plane === a ? b : a;
      if (plane) {
        const extra = type === 'tangent' && other.t === 'line' ? (other.r ?? 0) : gap;
        // Signed distance wanted between the other thing and the plane, on the side it is on now.
        const cur = dot(sub(other.p, plane.p), plane.n);
        const side = cur < 0 && type !== 'coincident' ? -1 : 1;
        const moveAlong = extra * side - cur; // how far `other` must move along plane.n
        // If the plane is on the moving unit, the unit moves the opposite way.
        const sign = plane === a ? -1 : 1;
        slideTo(u, scale(plane.n, sign * moveAlong), [plane.n]);
        return;
      }
      const line = a.t === 'line' ? a : b.t === 'line' ? b : null;
      if (line && n !== undefined) {
        const w = sub(want, scale(line.d, dot(want, line.d)));
        if (!gap) slideTo(u, w, perpTo(line.d));
        else {
          const dir = len(w) > 1e-9 ? normalize(w) : perpTo(line.d)[0];
          slideTo(u, scale(dir, len(w) - gap), [dir]);
        }
      }
      return;
    }
  }
}

/** How far a mate is from holding (mm, with turning scaled to about the same size). */
export function mateError(type: MateType, a: Geo, b: Geo, value: number, aligned: boolean): number {
  const dirOf = (g: Geo): Vec3 | null => (g.t === 'plane' ? g.n : g.t === 'line' ? g.d : null);
  const da = dirOf(a);
  const db = dirOf(b);
  let turnErr = 0;
  const cosang = da && db ? dot(da, db) : 0;
  if (da && db) {
    if (type === 'perpendicular' || (a.t !== b.t && type !== 'concentric' && type !== 'angle')) turnErr = Math.abs(cosang);
    else if (type === 'angle') turnErr = Math.abs(Math.acos(Math.max(-1, Math.min(1, cosang))) - (value * Math.PI) / 180);
    else if (a.t === 'plane' && b.t === 'plane') turnErr = len(sub(da, scale(db, aligned ? 1 : -1)));
    else turnErr = len(cross(da, db));
  }
  let slideErr = 0;
  const want = sub(b.p, a.p);
  const gap = type === 'distance' ? value : 0;
  if (type === 'coincident' || type === 'distance' || type === 'concentric' || type === 'tangent') {
    // Two faces `gap` apart: which side counts as positive depends on which component the solver moved,
    // so a mate holds when the faces are that far apart either way.
    if (a.t === 'plane' && b.t === 'plane') slideErr = Math.abs(Math.abs(dot(want, b.n)) - gap);
    else if (a.t === 'point' && b.t === 'point') slideErr = Math.abs(len(want) - gap);
    else if (a.t === 'line' && b.t === 'line') {
      const radii = type === 'tangent' ? (a.r ?? 0) + (b.r ?? 0) : gap;
      slideErr = Math.abs(len(sub(want, scale(b.d, dot(want, b.d)))) - radii);
    } else {
      const plane = a.t === 'plane' ? a : b.t === 'plane' ? b : null;
      const other = plane === a ? b : a;
      if (plane) {
        const extra = type === 'tangent' && other.t === 'line' ? (other.r ?? 0) : gap;
        slideErr = Math.abs(Math.abs(dot(sub(other.p, plane.p), plane.n)) - extra);
      } else {
        const line = (a.t === 'line' ? a : b) as Extract<Geo, { t: 'line' }>;
        slideErr = Math.abs(len(sub(want, scale(line.d, dot(want, line.d)))) - gap);
      }
    }
  }
  return slideErr + turnErr * 100;
}

// ---------------------------------------------------------------- mates with more than two selections

const clamp = (x: number, lo: number, hi: number) => Math.max(Math.min(lo, hi), Math.min(Math.max(lo, hi), x));
const dirOfGeo = (g: Geo): Vec3 | null => (g.t === 'plane' ? g.n : g.t === 'line' ? g.d : null);

/** The mirror image of a face, edge or point in a plane. */
export function mirrorGeo(g: Geo, plane: Extract<Geo, { t: 'plane' }>): Geo {
  const pt = (p: Vec3): Vec3 => sub(p, scale(plane.n, 2 * dot(sub(p, plane.p), plane.n)));
  const dir = (d: Vec3): Vec3 => sub(d, scale(plane.n, 2 * dot(d, plane.n)));
  if (g.t === 'plane') return { t: 'plane', p: pt(g.p), n: dir(g.n) };
  if (g.t === 'line') return { t: 'line', p: pt(g.p), d: dir(g.d), r: g.r };
  return { t: 'point', p: pt(g.p) };
}

/** The thing halfway between two faces, two edges or two points, and how far apart they are. */
function middleOf(g1: Geo, g2: Geo | null): { mid: Geo; span: number } {
  if (!g2 || g1.t !== g2.t) return { mid: g1, span: g1.t === 'line' && g1.r ? g1.r * 2 : 0 };
  const p = scale(add(g1.p, g2.p), 0.5);
  const delta = sub(g2.p, g1.p);
  if (g1.t === 'plane' && g2.t === 'plane') {
    // Faces that look at each other (or away from each other) share one line of sight; use the first face's.
    const n = normalize(dot(g1.n, g2.n) < 0 ? sub(g1.n, g2.n) : add(g1.n, g2.n));
    return { mid: { t: 'plane', p, n }, span: Math.abs(dot(delta, n)) };
  }
  if (g1.t === 'line') return { mid: { t: 'line', p, d: g1.d }, span: len(sub(delta, scale(g1.d, dot(delta, g1.d)))) };
  return { mid: { t: 'point', p }, span: len(delta) };
}

/**
 * The flat face on the far side of a part from `ref`: parallel to it and looking the other way.
 * (A panel's other side.) Null when `ref` is not a flat face or the part has no such face.
 */
export function oppositeFace(built: BuiltPart | null, ref: GeoRef): GeoRef | null {
  if (!built || ref.t !== 'face') return null;
  const i = matchFace(built.faces, ref.sig, built.alive);
  const from = i < 0 ? null : built.faces[i].sig;
  if (from?.kind !== 'plane') return null;
  let best: (typeof built.faces)[number]['sig'] | null = null;
  for (const f of built.faces) {
    if (f.sig.kind !== 'plane' || dot(f.sig.n, from.n) > -1 + 1e-6) continue;
    // The outermost one, if the part steps in and out.
    if (!best || dot(f.sig.p, from.n) < dot(best.p, from.n)) best = f.sig;
  }
  return best ? { t: 'face', sig: best } : null;
}

/**
 * Width mate helper: two faces on different components that look the same way cannot be the two sides of an
 * opening, so one of them is the back of its panel (the inside face was hidden). Returns which pick (0 or 1)
 * looks away from the other component, or null when the two already look at each other.
 */
export function widthFaceLookingAway(a: Geo, b: Geo): 0 | 1 | null {
  if (a.t !== 'plane' || b.t !== 'plane' || dot(a.n, b.n) < 0.999) return null;
  const toB = dot(sub(b.p, a.p), a.n);
  if (Math.abs(toB) < 1e-6) return null;
  return toB > 0 ? 1 : 0;
}

export type WidthPlan =
  /** Indexes into the picks: the two sides of the opening, and the tab's face or two faces. */
  | { ok: true; width: [number, number]; tab: [number] | [number, number]; /** The width is the outside of a part (a slab the tab is centred on), not an opening. */ on?: boolean }
  /** Not enough yet (`more` says what to click next) or picks that cannot make a Width mate (`bad`). */
  | { ok: false; more?: string; bad?: string };

/**
 * Width mate: work out which picked faces are the opening and which are the tab, whatever order they were
 * clicked in. Two faces of one part that look away from each other are a tab (a drawer's two outside faces);
 * two that look at each other are an opening cut in one part; single faces on two parts are the two sides of
 * an opening between them. With one face on each of three parts, the last one clicked is the tab. The outside
 * faces of two parts centre the narrower one on the wider one.
 */
export function arrangeWidthPicks(picks: { comp: Id; geo: Geo }[]): WidthPlan {
  const flat = picks.map((p, i) => ({ ...p, i })).filter((p) => p.geo.t === 'plane') as { comp: Id; geo: Extract<Geo, { t: 'plane' }>; i: number }[];
  const round = picks.map((p, i) => ({ ...p, i })).filter((p) => p.geo.t !== 'plane');
  if (round.some((p) => p.geo.t !== 'line' || p.geo.r === undefined)) return { ok: false, bad: 'Pick flat faces (or one round face for a round tab), not edges or corners.' };
  if (round.length > 1) return { ok: false, bad: 'Only one round face can be the tab.' };
  // A part that sits a little crooked is fine (the mate squares it up); a face that looks a quite different way is a wrong pick.
  const crooked = (a: Vec3, b: Vec3) => Math.abs(dot(a, b)) < 0.94;
  if (flat.some((p) => crooked(p.geo.n, flat[0].geo.n))) return { ok: false, bad: 'That face does not look the same way as the first one. A Width mate needs faces that are parallel: for example the left and right ends of both parts.' };
  const byComp = new Map<Id, typeof flat>();
  for (const p of flat) byComp.set(p.comp, [...(byComp.get(p.comp) ?? []), p]);
  const tabs: [number, number][] = [];
  const openings: [number, number][] = [];
  const singles: typeof flat = [];
  for (const group of byComp.values()) {
    if (group.length > 2) return { ok: false, bad: 'That part already has two faces picked.' };
    if (group.length === 1) singles.push(group[0]);
    else {
      const [f, g] = group;
      if (dot(f.geo.n, g.geo.n) > 0) return { ok: false, bad: 'Those two faces of the same part look the same way. Pick its two opposite sides.' };
      // Faces that look away from each other are the outside of a tab; faces that look at each other are an opening.
      (dot(sub(g.geo.p, f.geo.p), f.geo.n) < 0 ? tabs : openings).push([f.i, g.i]);
    }
  }
  singles.sort((a, b) => a.i - b.i);
  if (tabs.length === 2 && !round.length && !openings.length && !singles.length) {
    // The outside faces of two parts: centre the narrower part on the wider one (a sink on a countertop).
    const span = ([i, j]: [number, number]) => Math.abs(dot(sub(picks[j].geo.p, picks[i].geo.p), flat[0].geo.n));
    const [wide, narrow] = span(tabs[0]) >= span(tabs[1]) ? [tabs[0], tabs[1]] : [tabs[1], tabs[0]];
    return { ok: true, width: wide, tab: narrow, on: true };
  }
  if (tabs.length + round.length > 1) return { ok: false, bad: 'Only one part can go in the middle. Pick the two outside faces of one part, and one face on each side of the opening.' };
  if (openings.length > 1) return { ok: false, bad: 'Only one opening can be picked.' };
  const tab: [number] | [number, number] | null = round.length ? [round[0].i] : (tabs[0] ?? null);
  if (openings.length) {
    if (tab) return singles.length ? { ok: false, bad: 'That is one face too many for a Width mate.' } : { ok: true, width: openings[0], tab };
    if (singles.length === 1) return { ok: true, width: openings[0], tab: [singles[0].i] };
    return singles.length ? { ok: false, bad: 'That is one face too many for a Width mate.' } : { ok: false, more: 'Now click a side face of the part that goes in the opening.' };
  }
  if (tab) {
    if (singles.length === 2) return { ok: true, width: [singles[0].i, singles[1].i], tab };
    if (singles.length > 2) return { ok: false, bad: 'That is one face too many for a Width mate.' };
    return { ok: false, more: singles.length ? 'Now click the face on the other side of the opening. To center on this part instead, click the same face again (or its far side).' : 'Now click a face on each side of the opening, or the two ends of the part to center it on.' };
  }
  if (singles.length > 3) return { ok: false, bad: 'That is one face too many for a Width mate.' };
  if (singles.length < 3) return { ok: false, more: singles.length === 2 ? 'Now click a side face of the part that goes in the middle.' : 'Click the faces of the opening and of the part that goes in it, in any order.' };
  // One face on each of three parts: the first two are the sides of the opening and the last one is the tab.
  // (Where the parts sit now says nothing: the tab is usually still lying somewhere else.)
  return { ok: true, width: [singles[0].i, singles[1].i], tab: [singles[2].i] };
}

/** The ends on each side of a mate. A side is one rigid thing the solver can move. */
export function mateSides(m: Mate): { A: MateEnd[]; B: MateEnd[] } {
  if (m.type === 'width' || m.type === 'hinge') return { A: m.a2 ? [m.a, m.a2] : [m.a], B: m.b2 ? [m.b, m.b2] : [m.b] };
  if (m.type === 'slot') return { A: [m.a], B: m.b2 ? [m.b, m.b2] : [m.b] };
  return { A: [m.a], B: [m.b] };
}

/** Which side of the mate component `id` carries whole (so the solver may move it), if any. */
function sideOf(m: Mate, id: Id): 'A' | 'B' | null {
  const { A, B } = mateSides(m);
  const all = (ends: MateEnd[]) => ends.every((e) => e.path[0] === id);
  const none = (ends: MateEnd[]) => ends.every((e) => e.path[0] !== id);
  if (all(A) && none(B)) return 'A';
  if (all(B) && none(A)) return 'B';
  return null;
}

interface Pair {
  a: Geo;
  b: Geo;
  type: MateType;
  aligned: boolean;
}

/**
 * Width, Symmetric and Slot come down to "this must sit on that". `a` belongs to side A and `b` to side B.
 * `mover` is the side being moved: what is worked out from several selections must ride along with it.
 */
function derivedPair(m: Mate, g: (e: MateEnd) => Geo | null, mover: 'A' | 'B' | null): Pair | null {
  const a = g(m.a);
  const b = g(m.b);
  if (!a || !b) return null;
  if (m.type === 'symmetric') {
    const plane = m.a2 ? g(m.a2) : null;
    if (plane?.t !== 'plane' || !m.a2) return null;
    const planeOn = m.a2.path[0];
    // Mirror the side that moves only when the plane moves with it; otherwise mirror the side that stays.
    const mirrorA = mover === 'A' ? planeOn === m.a.path[0] : mover === 'B' ? planeOn !== m.b.path[0] : false;
    return mirrorA ? { a: mirrorGeo(a, plane), b, type: 'coincident', aligned: true } : { a, b: mirrorGeo(b, plane), type: 'coincident', aligned: true };
  }
  if (m.type === 'width') {
    const w2 = m.a2 ? g(m.a2) : null;
    if (a.t !== 'plane' || w2?.t !== 'plane') return null;
    const t2 = m.b2 ? g(m.b2) : null;
    if (m.b2 && !t2) return null;
    const across = middleOf(a, w2).mid as Extract<Geo, { t: 'plane' }>;
    let e = across.n;
    let width = dot(sub(w2.p, a.p), e);
    if (width < 0) {
      e = scale(e, -1);
      width = -width;
    }
    const { mid: tab, span } = middleOf(b, t2);
    const cur = dot(sub(tab.p, a.p), e);
    const how = m.constraint ?? 'centered';
    const room = width >= span ? clamp(cur, span / 2, width - span / 2) : width / 2;
    const at = how === 'percent' ? (width * (m.value ?? 50)) / 100 : how === 'dimension' ? (m.value ?? 0) + span / 2 : how === 'free' ? room : width / 2;
    const slack = how === 'free' && Math.abs(room - cur) < 1e-9;
    return { a: { t: 'plane', p: add(a.p, scale(e, at)), n: e }, b: tab, type: slack ? 'parallel' : 'coincident', aligned: tab.t === 'plane' ? dot(tab.n, e) > 0 : false };
  }
  if (m.type === 'slot') {
    const s2 = m.b2 ? g(m.b2) : null;
    if (b.t !== 'line' || s2?.t !== 'line' || a.t === 'plane') return null;
    const delta = sub(s2.p, b.p);
    const along = sub(delta, scale(b.d, dot(delta, b.d)));
    const length = len(along);
    const e = length > 1e-9 ? normalize(along) : perpTo(b.d)[0];
    const cur = dot(sub(a.p, b.p), e);
    const how = m.constraint ?? 'free';
    const at = how === 'percent' ? (length * (m.value ?? 50)) / 100 : how === 'dimension' ? (m.value ?? 0) : how === 'centered' ? length / 2 : clamp(cur, 0, length);
    return { a, b: { t: 'line', p: add(b.p, scale(e, at)), d: b.d }, type: 'concentric', aligned: false };
  }
  return null;
}

/** The gap between two things the way a Distance mate counts it (faces: signed along the second face's normal). */
function gapBetween(a: Geo, b: Geo): number {
  const want = sub(a.p, b.p);
  if (a.t === 'plane' && b.t === 'plane') return dot(want, b.n);
  if (a.t === 'point' && b.t === 'point') return len(want);
  const plane = a.t === 'plane' ? a : b.t === 'plane' ? b : null;
  if (plane) return Math.abs(dot(want, plane.n));
  const line = (a.t === 'line' ? a : b) as Extract<Geo, { t: 'line' }>;
  return len(sub(want, scale(line.d, dot(want, line.d))));
}

const angleBetween = (a: Geo, b: Geo): number | null => {
  const da = dirOfGeo(a);
  const db = dirOfGeo(b);
  return da && db ? (Math.acos(Math.max(-1, Math.min(1, dot(da, db)))) * 180) / Math.PI : null;
};

/** The distance a Limit Distance mate settles on: where it is now, pulled back inside the range. */
function limitedGap(m: Mate, a: Geo, b: Geo): { cur: number; want: number } {
  const cur = gapBetween(a, b);
  const lo = m.min ?? 0;
  const hi = m.max ?? lo;
  // Faces that look the same way can sit on either side of each other: stay on the side they are on.
  if (a.t === 'plane' && b.t === 'plane' && m.aligned) return { cur, want: Math.sign(cur || 1) * clamp(Math.abs(cur), lo, hi) };
  return { cur, want: clamp(cur, lo, hi) };
}

// ---------------------------------------------------------------- motion mates (gear, rack pinion, screw, coupler)

type Line = Extract<Geo, { t: 'line' }>;
const TAU = Math.PI * 2;
const wrap = (x: number) => x - TAU * Math.round(x / TAU);

/** How far a component has turned about a line (radians) since `ref`. */
function turned(g: Line, cur: Pose, ref: Pose): number {
  const dq = qMul(cur.quat, [-ref.quat[0], -ref.quat[1], -ref.quat[2], ref.quat[3]]);
  return wrap(2 * Math.atan2(dot([dq[0], dq[1], dq[2]], g.d), dq[3]));
}

/** How far a component has slid along a line (mm) since `ref`. */
function slid(g: Line, cur: Pose, ref: Pose): number {
  const local = poseApply(poseInverse(cur), g.p);
  return dot(sub(g.p, poseApply(ref, local)), g.d);
}

type Motion = 'rot' | 'lin';

/** The motion mates as "ka x motion of a = kb x motion of b". */
function coupling(m: Mate, b: Line): { A: Motion; B: Motion; ka: number; kb: number } | null {
  const sign = m.reverse ? -1 : 1;
  const [ra, rb] = m.ratio ?? [1, 1];
  if (m.type === 'gear') return { A: 'rot', B: 'rot', ka: ra || 1, kb: -sign * (rb || 1) };
  if (m.type === 'rackPinion') return { A: 'lin', B: 'rot', ka: 1, kb: (sign * (m.value ?? (b.r ?? 10) * 2)) / 2 };
  if (m.type === 'linearCoupler') return { A: 'lin', B: 'lin', ka: 1 / (ra || 1), kb: sign / (rb || 1) };
  return null;
}

/**
 * How far the `own` side must still turn (radians) or slide (mm) for a motion mate to hold, given where the
 * other side is. A full turn of a gear looks the same as none, so the nearest fitting position is taken.
 */
function couplingStep(m: Mate, own: 'A' | 'B', ga: Line, gb: Line, pa: Pose, pb: Pose): { kind: Motion; delta: number; g: Line } | null {
  if (!m.ref) return null;
  if (m.type === 'screw') {
    const d = ga.d;
    const gb2: Line = { ...gb, d: nearer(gb.d, d) };
    const turn = turned(ga, pa, m.ref.a) - turned(gb2, pb, m.ref.b);
    const xa = slid(ga, pa, m.ref.a);
    const xb = slid(gb2, pb, m.ref.b);
    const pitch = (m.reverse ? -1 : 1) * (m.value ?? 1);
    // Travel = pitch for every full turn; pick the whole number of turns nearest to where it is now.
    const k = pitch ? Math.round(((xa - xb) / pitch) - turn / TAU) : 0;
    const travel = pitch * (turn / TAU + k);
    return own === 'A' ? { kind: 'lin', delta: xb + travel - xa, g: ga } : { kind: 'lin', delta: xa - travel - xb, g: gb2 };
  }
  const c = coupling(m, gb);
  if (!c) return null;
  const measure = (kind: Motion, g: Line, p: Pose, ref: Pose) => (kind === 'rot' ? turned(g, p, ref) : slid(g, p, ref));
  const ma = measure(c.A, ga, pa, m.ref.a);
  const mb = measure(c.B, gb, pb, m.ref.b);
  const [kind, cur, other, otherKind, kOwn, kOther, g] = own === 'A' ? ([c.A, ma, mb, c.B, c.ka, c.kb, ga] as const) : ([c.B, mb, ma, c.A, c.kb, c.ka, gb] as const);
  const want = (turns: number) => (kOther * (other + (otherKind === 'rot' ? TAU * turns : 0))) / kOwn;
  if (kind === 'lin') {
    const turns = otherKind === 'rot' ? Math.round(((cur * kOwn) / kOther - other) / TAU) : 0;
    return { kind, delta: want(turns) - cur, g };
  }
  let best = wrap(want(0) - cur);
  if (otherKind === 'rot') for (let t = -12; t <= 12; t++) if (Math.abs(wrap(want(t) - cur)) < Math.abs(best)) best = wrap(want(t) - cur);
  return { kind, delta: best, g };
}

const isCoupling = (t: MateType) => t === 'gear' || t === 'rackPinion' || t === 'screw' || t === 'linearCoupler';
/** Mates that leave room to move are solved after the ones that pin things down. */
const solveRank = (m: Mate) => (isCoupling(m.type) ? 2 : m.type === 'limitDistance' || m.type === 'limitAngle' || (m.constraint === 'free' && (m.type === 'width' || m.type === 'slot')) ? 1 : 0);

const poseGap = (a: Pose, b: Pose) => len(sub(a.pos, b.pos)) + (1 - Math.abs(a.quat[0] * b.quat[0] + a.quat[1] * b.quat[1] + a.quat[2] * b.quat[2] + a.quat[3] * b.quat[3])) * 1000;

/** How far any mate is from holding, or null when something it was attached to is gone. */
export function mateResidual(m: Mate, g: (e: MateEnd) => Geo | null, poseOf: (id: Id) => Pose | undefined): number | null {
  const a = g(m.a);
  const b = g(m.b);
  if (!a || !b) return null;
  const aligned = !!m.aligned;
  switch (m.type) {
    case 'width':
    case 'symmetric':
    case 'slot': {
      const p = derivedPair(m, g, null);
      return p ? mateError(p.type, p.a, p.b, 0, p.aligned) : null;
    }
    case 'hinge': {
      const a2 = m.a2 ? g(m.a2) : null;
      const b2 = m.b2 ? g(m.b2) : null;
      return a2 && b2 ? mateError('concentric', a, b, 0, false) + mateError('coincident', a2, b2, 0, aligned) : null;
    }
    case 'profileCenter': {
      const n = dirOfGeo(b);
      const off = sub(a.p, b.p);
      const sideways = n ? len(sub(off, scale(n, dot(off, n)))) : len(off);
      return (a.t === 'plane' && b.t === 'plane' ? mateError('distance', a, b, m.value ?? 0, aligned) : mateError('concentric', a, b, 0, false)) + sideways;
    }
    case 'limitDistance':
      return mateError('distance', a, b, Math.abs(limitedGap(m, a, b).want), aligned);
    case 'limitAngle': {
      const cur = angleBetween(a, b);
      return cur === null ? 0 : Math.abs(clamp(cur, m.min ?? 0, m.max ?? m.min ?? 0) - cur) * (Math.PI / 180) * 100;
    }
    case 'lock': {
      const pa = poseOf(m.a.path[0]);
      const pb = poseOf(m.b.path[0]);
      if (!pa || !pb || !m.ref) return 0;
      return poseGap(pa, poseMul(pb, poseMul(poseInverse(m.ref.b), m.ref.a)));
    }
    case 'gear':
    case 'rackPinion':
    case 'screw':
    case 'linearCoupler': {
      const pa = poseOf(m.a.path[0]);
      const pb = poseOf(m.b.path[0]);
      if (a.t !== 'line' || b.t !== 'line' || !pa || !pb) return null;
      const step = couplingStep(m, 'A', a, b, pa, pb);
      const base = m.type === 'screw' ? mateError('concentric', a, b, 0, false) : 0;
      return base + (step ? Math.abs(step.delta) * (step.kind === 'rot' ? 100 : 1) : 0);
    }
    default:
      return mateError(m.type, a, b, m.value ?? 0, aligned);
  }
}

export type MateStatus = 'ok' | 'conflict' | 'missing';

export interface SolveOutcome {
  components: Component[];
  status: Record<Id, MateStatus>;
}

/**
 * Solve an assembly's mates. Fixed components never move. Every other
 * component starts from where it is and is moved the least needed, mate by
 * mate, so a component with few mates keeps its remaining freedom.
 * `driver` is the component being dragged: it is solved last, so the ones mated to it follow it.
 */
const MAX_PASSES = 60;

/**
 * The order to place components in: outward from the fixed ones along the mates, so each component is
 * placed after the one it is mated to. A dragged component goes last, so what is mated to it follows.
 */
function solveOrder(asm: AssemblyDoc, live: Mate[], fixed: Set<Id>, driver?: Id): Component[] {
  const next = new Map<Id, Id[]>();
  for (const m of live) {
    const ids = mateComponents(m);
    for (const a of ids) for (const b of ids) if (a !== b) next.set(a, [...(next.get(a) ?? []), b]);
  }
  const seen = new Set<Id>();
  const out: Id[] = [];
  const spread = (from: Id[]) => {
    const queue = [...from];
    for (const id of from) seen.add(id);
    while (queue.length) {
      const id = queue.shift()!;
      out.push(id);
      for (const o of next.get(id) ?? [])
        if (!seen.has(o)) {
          seen.add(o);
          queue.push(o);
        }
    }
  };
  spread(asm.components.filter((c) => fixed.has(c.id)).map((c) => c.id));
  // Groups with nothing fixed in them: in tree order.
  for (const c of asm.components) if (!seen.has(c.id)) spread([c.id]);
  const byId = new Map(asm.components.map((c) => [c.id, c]));
  const order = out.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  return driver ? [...order.filter((c) => c.id !== driver), ...order.filter((c) => c.id === driver)] : order;
}

/** Every document an assembly's mates and joints are worked out from: itself, its parts and its sub-assemblies, all the way down. */
export function assemblyDeps(project: Project, asm: AssemblyDoc): Doc[] {
  const out: Doc[] = [];
  const seen = new Set<Id>();
  const visit = (d: Doc | undefined) => {
    if (!d || seen.has(d.id)) return;
    seen.add(d.id);
    out.push(d);
    if (d.kind === 'assembly') for (const c of d.components) visit(findDoc(project, c.ref));
  };
  visit(asm);
  return out;
}

export function solveAssembly(project: Project, asm: AssemblyDoc, getBuilt: GetBuilt, driver?: Id): SolveOutcome {
  const poses = new Map<Id, Pose>(asm.components.map((c) => [c.id, { pos: c.pos, quat: c.quat }]));
  const live = asm.mates.filter((m) => !m.suppressed);
  const fixed = new Set(asm.components.filter((c) => c.fixed).map((c) => c.id));
  const geo = (end: MateEnd) => mateEndGeo(project, asm, end, getBuilt, poses);
  const order = solveOrder(asm, live, fixed, driver);
  // Each pass puts every component where its own mates want it, given where the others are now. Chains
  // settle in a pass or two in this order; closed loops (a frame, a drawer between two sides) need more,
  // so it goes on until nothing moves. Mates that fight each other never settle: that is given up on
  // once the passes stop getting anywhere.
  let last = Infinity;
  let stuck = 0;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let moved = 0;
    for (const c of order) {
      if (fixed.has(c.id) || c.suppressed) continue;
      const mine = live
        .map((m) => ({ m, side: sideOf(m, c.id) }))
        .filter((x): x is { m: Mate; side: 'A' | 'B' } => !!x.side)
        .sort((x, y) => solveRank(x.m) - solveRank(y.m));
      if (!mine.length) continue;
      const before = poses.get(c.id)!;
      const u: Unit = { pose: before, rot: { k: 'free' }, slide: ALL };
      /** Read something on this component where the unit is right now. */
      const read = (end: MateEnd) => {
        poses.set(c.id, u.pose);
        return geo(end);
      };
      for (const { m, side } of mine) {
        const [own, other] = side === 'A' ? [m.a, m.b] : [m.b, m.a];
        const [own2, other2] = side === 'A' ? [m.a2, m.b2] : [m.b2, m.a2];
        const aligned = !!m.aligned;
        const b = geo(other);
        switch (m.type) {
          case 'width':
          case 'symmetric':
          case 'slot': {
            const now = () => {
              poses.set(c.id, u.pose);
              return derivedPair(m, geo, side);
            };
            const first = now();
            if (!first) break;
            const mineOf = (p: Pair | null) => (p ? (side === 'A' ? p.a : p.b) : null);
            applyMate(u, first.type, () => mineOf(now()), side === 'A' ? first.b : first.a, 0, first.aligned);
            break;
          }
          case 'hinge': {
            if (!b) break;
            applyMate(u, 'concentric', () => read(own), b, 0, false);
            const flat = other2 ? geo(other2) : null;
            if (flat && own2) applyMate(u, 'coincident', () => read(own2), flat, 0, aligned);
            break;
          }
          case 'profileCenter': {
            if (!b) break;
            const flat = b.t === 'plane' && read(own)?.t === 'plane';
            applyMate(u, flat ? 'distance' : 'concentric', () => read(own), b, m.value ?? 0, aligned);
            const a = read(own);
            const n = dirOfGeo(b);
            if (!a || !n) break;
            // Slide sideways (in the face) until the two middles line up.
            const off = sub(b.p, a.p);
            if (flat) slideTo(u, sub(off, scale(n, dot(off, n))), perpTo(n));
            else slideTo(u, scale(n, dot(off, n)), [n]);
            break;
          }
          case 'limitDistance': {
            if (!b) break;
            applyMate(u, 'parallel', () => read(own), b, 0, aligned);
            const a = read(own);
            if (!a) break;
            const { cur, want } = limitedGap(m, a, b);
            if (Math.abs(want - cur) > 1e-9) applyMate(u, 'distance', () => read(own), b, a.t === 'plane' && b.t === 'plane' ? want : Math.abs(want), aligned);
            break;
          }
          case 'limitAngle': {
            const a = read(own);
            if (!a || !b) break;
            const cur = angleBetween(a, b);
            if (cur === null) break;
            const want = clamp(cur, m.min ?? 0, m.max ?? m.min ?? 0);
            if (Math.abs(want - cur) > 1e-9) applyMate(u, 'angle', () => read(own), b, want, aligned);
            break;
          }
          case 'lock': {
            const there = poses.get(other.path[0]);
            if (!there || !m.ref) break;
            const [refOwn, refOther] = side === 'A' ? [m.ref.a, m.ref.b] : [m.ref.b, m.ref.a];
            u.pose = poseMul(there, poseMul(poseInverse(refOther), refOwn));
            u.rot = { k: 'locked' };
            u.slide = [];
            break;
          }
          case 'gear':
          case 'rackPinion':
          case 'screw':
          case 'linearCoupler': {
            if (!b) break;
            if (m.type === 'screw') applyMate(u, 'concentric', () => read(own), b, 0, false);
            const a = read(own);
            const there = poses.get(other.path[0]);
            if (a?.t !== 'line' || b.t !== 'line' || !there) break;
            const step = side === 'A' ? couplingStep(m, 'A', a, b, u.pose, there) : couplingStep(m, 'B', b, a, there, u.pose);
            if (!step || Math.abs(step.delta) < 1e-12) break;
            if (step.kind === 'rot') {
              const h = step.delta / 2;
              turn(u, [step.g.d[0] * Math.sin(h), step.g.d[1] * Math.sin(h), step.g.d[2] * Math.sin(h), Math.cos(h)], step.g.p);
            } else u.pose = { ...u.pose, pos: add(u.pose.pos, scale(step.g.d, step.delta)) };
            break;
          }
          default:
            if (b) applyMate(u, m.type, () => read(own), b, m.value ?? 0, aligned);
        }
        poses.set(c.id, u.pose);
      }
      moved += len(sub(u.pose.pos, before.pos)) + len(sub(u.pose.quat.slice(0, 3) as Vec3, before.quat.slice(0, 3) as Vec3)) * 100;
    }
    if (moved < 1e-7) break;
    stuck = moved > last * 0.98 ? stuck + 1 : 0;
    if (stuck >= 4) break;
    last = moved;
  }
  const status: Record<Id, MateStatus> = {};
  for (const m of asm.mates) {
    if (m.suppressed) continue;
    const err = mateResidual(m, geo, (id) => poses.get(id));
    status[m.id] = err === null ? 'missing' : err < 1e-3 ? 'ok' : 'conflict';
  }
  const tidy = (x: number) => (Math.abs(x) < 1e-9 ? 0 : Math.round(x * 1e7) / 1e7);
  const components = asm.components.map((c) => {
    const p = poses.get(c.id)!;
    const pos = p.pos.map(tidy) as Vec3;
    const quat = p.quat.map(tidy) as Quat;
    const same = pos.every((x, i) => x === c.pos[i]) && quat.every((x, i) => x === c.quat[i]);
    return same ? c : { ...c, pos, quat };
  });
  return { components, status };
}

/** The mate SolidWorks would pick first for two selections. */
export function suggestMate(a: Geo, b: Geo): MateType {
  if (a.t === 'line' && b.t === 'line' && a.r !== undefined && b.r !== undefined) return 'concentric';
  return 'coincident';
}

/** Default names: Coincident1, Concentric1, Distance1 ... */
export function mateName(asm: AssemblyDoc, type: MateType): string {
  const base = MATE_SPECS[type].name;
  for (let n = 1; ; n++) if (!asm.mates.some((m) => m.name === `${base}${n}`)) return `${base}${n}`;
}

export function mateLabel(project: Project, asm: AssemblyDoc, m: Mate): string {
  const labels = instanceLabels(project, asm);
  return `${m.name} (${mateComponents(m)
    .map((id) => labels.get(id) ?? '?')
    .join(', ')})`;
}
