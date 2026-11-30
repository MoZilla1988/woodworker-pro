// Where a board or wall really is once it has been turned, and turning parts
// and whole assemblies. A block's "box frame" is where it would sit without
// its free `rotation`: square to the world, min corner at `position`. Its
// real place is that box turned about its centre.

import { boardBox, worldSize, type Board, type Box, type Project, type Solid } from './model';
import { IDENTITY, add, axisVec, isIdentity, qClean, qConj, qFromAxisAngle, qMul, qRotate, sub, type Quat, type Vec3 } from './quat';

export function solidRotation(s: Solid): Quat {
  return s.rotation ?? IDENTITY;
}

/** The centre of a block; turning never moves it. */
export function solidCentre(s: Solid): Vec3 {
  const z = worldSize(s);
  return [s.position[0] + z[0] / 2, s.position[1] + z[1] / 2, s.position[2] + z[2] / 2];
}

/** A point in the box frame (absolute, mm) -> where it really is. */
export function toWorld(s: Solid, p: Vec3): Vec3 {
  if (!s.rotation) return p;
  const c = solidCentre(s);
  return add(c, qRotate(s.rotation, sub(p, c)));
}

/** A real world point -> the box frame. */
export function fromWorld(s: Solid, p: Vec3): Vec3 {
  if (!s.rotation) return p;
  const c = solidCentre(s);
  return add(c, qRotate(qConj(s.rotation), sub(p, c)));
}

/** A direction in the box frame -> its real direction. */
export function dirToWorld(s: Solid, d: Vec3): Vec3 {
  return s.rotation ? qRotate(s.rotation, d) : d;
}

/** A real direction -> the box frame. */
export function dirFromWorld(s: Solid, d: Vec3): Vec3 {
  return s.rotation ? qRotate(qConj(s.rotation), d) : d;
}

const tidy = (v: number) => Math.round(v * 1000) / 1000;

/** Store a rotation, or drop it when it turns nothing. */
function withRotation<T extends Solid>(s: T, q: Quat): T {
  const out = { ...s };
  const clean = qClean(q);
  if (isIdentity(clean)) delete out.rotation;
  else out.rotation = clean;
  return out;
}

/**
 * Turn a block by `q` about a world point. Its centre swings round the pivot
 * and its own rotation gains `q`; its sizes never change.
 */
export function rotateSolid<T extends Solid>(s: T, q: Quat, pivot: Vec3): T {
  const c = solidCentre(s);
  const nc = add(pivot, qRotate(q, sub(c, pivot)));
  const z = worldSize(s);
  const out = withRotation(s, qMul(q, solidRotation(s)));
  out.position = [tidy(nc[0] - z[0] / 2), tidy(nc[1] - z[1] / 2), tidy(nc[2] - z[2] / 2)];
  return out;
}

/** The box square to the world around several blocks. */
export function boxAround(solids: Solid[]): Box | null {
  if (solids.length === 0) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const s of solids) {
    const b = boardBox(s);
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], b.min[i]);
      max[i] = Math.max(max[i], b.max[i]);
    }
  }
  return { min, max };
}

export function boxCentre(b: Box): Vec3 {
  return [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
}

/** Every part of an assembly and of the sub-assemblies inside it. */
function partsInTree(project: Project, id: string): Board[] {
  const ids = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const a of project.assemblies ?? []) if (a.parentId && ids.has(a.parentId) && !ids.has(a.id)) (ids.add(a.id), (grew = true));
  }
  return project.boards.filter((b) => !!b.assemblyId && ids.has(b.assemblyId));
}

/**
 * The parts a rotate acts on: one part, or every part of an assembly.
 * Empty when the id is neither.
 */
export function rotateTargets(project: Project, id: string): Board[] {
  const asm = project.assemblies?.some((a) => a.id === id);
  return asm ? partsInTree(project, id) : project.boards.filter((b) => b.id === id);
}

/** The point a part or an assembly turns about: the middle of its box. */
export function rotatePivot(project: Project, id: string): Vec3 | null {
  const box = boxAround(rotateTargets(project, id));
  return box ? boxCentre(box) : null;
}

/** Turn a set of boards together by `q` about `pivot`. */
export function rotateBoards(project: Project, ids: Set<string>, q: Quat, pivot: Vec3): Project {
  if (isIdentity(q)) return project;
  return { ...project, boards: project.boards.map((b) => (ids.has(b.id) ? rotateSolid(b, q, pivot) : b)) };
}

/**
 * Turn a part, or a whole assembly as one, by `q`. It turns about `pivot`, or
 * about the middle of its box when no pivot is given.
 */
export function rotateTarget(project: Project, id: string, q: Quat, pivot?: Vec3): Project {
  const parts = rotateTargets(project, id);
  const at = pivot ?? rotatePivot(project, id);
  if (!at || parts.length === 0) return project;
  return rotateBoards(project, new Set(parts.map((b) => b.id)), q, at);
}

/** Turn a part or an assembly by some degrees about a world axis (0 = X, 1 = Y, 2 = Z). */
export function rotateByAngle(project: Project, id: string, worldAxis: number, degrees: number): Project {
  if (!degrees) return project;
  return rotateTarget(project, id, qFromAxisAngle(axisVec(worldAxis), degrees));
}

/**
 * Square a part back up: drop its free rotation and keep its centre where it
 * is. For an assembly, the whole assembly is turned back so its first part
 * is square again, keeping the parts together.
 */
export function straighten(project: Project, id: string): Project {
  const parts = rotateTargets(project, id);
  const lead = parts.find((b) => b.rotation) ?? null;
  if (!lead) return project;
  return rotateTarget(project, id, qConj(lead.rotation!));
}

/** Whether a part, or any part of an assembly, is turned off square. */
export function isTurned(project: Project, id: string): boolean {
  return rotateTargets(project, id).some((b) => !!b.rotation);
}
