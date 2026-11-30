// Assemblies, mates and walls.
//
// An assembly is a named group of parts. Mates hold a face of one part at a
// set distance from a face of another part or of a wall, and are solved after
// every change so the parts stay put when something they depend on moves.
// Everything here is pure: it takes a project and returns a new one.

import { faceLabel, faceNormalWorld, localIndexOf, worldIndexOf } from './faces';
import { boardBox, newId, worldSize, type Assembly, type Board, type Box, type FaceOn, type FaceRef, type Mate, type Project, type Solid, type Wall } from './model';

export type Vec3 = [number, number, number];

// ---------------------------------------------------------------------------
// Looking things up

export function findAssembly(project: Project, id: string): Assembly | undefined {
  return project.assemblies?.find((a) => a.id === id);
}

export function findWall(project: Project, id: string): Wall | undefined {
  return project.walls?.find((w) => w.id === id);
}

/** A board or a wall by id. */
export function findSolid(project: Project, id: string): Board | Wall | undefined {
  return project.boards.find((b) => b.id === id) ?? findWall(project, id);
}

export function isWall(s: Solid): s is Wall {
  return (s as Wall).kind === 'wall';
}

/** The parts of an assembly, in model order. */
export function assemblyParts(project: Project, assemblyId: string): Board[] {
  return project.boards.filter((b) => b.assemblyId === assemblyId);
}

/** The box around all of an assembly's parts, or null when it has none. */
export function assemblyBox(project: Project, assemblyId: string): Box | null {
  const parts = assemblyParts(project, assemblyId);
  if (parts.length === 0) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const p of parts) {
    const box = boardBox(p);
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], box.min[i]);
      max[i] = Math.max(max[i], box.max[i]);
    }
  }
  return { min, max };
}

/** "Assembly 1", "Assembly 2", ... numbered across the project. */
export function nextAssemblyName(project: Project): string {
  let max = 0;
  for (const a of project.assemblies ?? []) {
    const m = /^Assembly (\d+)$/.exec(a.name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `Assembly ${max + 1}`;
}

// ---------------------------------------------------------------------------
// Changing assemblies

/** Make a new assembly holding the given parts (parts leave any assembly they were in). */
export function createAssembly(project: Project, boardIds: string[], name?: string): { project: Project; assembly: Assembly } {
  const assembly: Assembly = { id: newId(), name: name ?? nextAssemblyName(project), mates: [] };
  const ids = new Set(boardIds);
  let next: Project = { ...project, assemblies: [...(project.assemblies ?? []), assembly] };
  next = { ...next, boards: next.boards.map((b) => (ids.has(b.id) ? { ...b, assemblyId: assembly.id } : b)) };
  return { project: dropStaleMates(next), assembly };
}

/** Put a part in an assembly, or take it out of all assemblies (null). Mates that no longer make sense go. */
export function setPartAssembly(project: Project, boardId: string, assemblyId: string | null): Project {
  const boards = project.boards.map((b) => {
    if (b.id !== boardId) return b;
    const nb = { ...b };
    if (assemblyId) nb.assemblyId = assemblyId;
    else delete nb.assemblyId;
    return nb;
  });
  return dropStaleMates({ ...project, boards });
}

export function renameAssembly(project: Project, id: string, name: string): Project {
  return { ...project, assemblies: (project.assemblies ?? []).map((a) => (a.id === id ? { ...a, name } : a)) };
}

/**
 * Remove an assembly. With `keepParts` the parts stay in the model on their
 * own; otherwise they are deleted too.
 */
export function deleteAssembly(project: Project, id: string, keepParts: boolean): Project {
  const boards = keepParts
    ? project.boards.map((b) => {
        if (b.assemblyId !== id) return b;
        const nb = { ...b };
        delete nb.assemblyId;
        return nb;
      })
    : project.boards.filter((b) => b.assemblyId !== id);
  const assemblies = (project.assemblies ?? []).filter((a) => a.id !== id);
  const next: Project = { ...project, boards };
  if (assemblies.length) next.assemblies = assemblies;
  else delete next.assemblies;
  return dropStaleMates(next);
}

/** Move every part of an assembly by the same amount. */
export function moveAssembly(project: Project, id: string, delta: Vec3): Project {
  if (delta.every((d) => d === 0)) return project;
  return {
    ...project,
    boards: project.boards.map((b) =>
      b.assemblyId === id ? { ...b, position: [b.position[0] + delta[0], b.position[1] + delta[1], b.position[2] + delta[2]] } : b,
    ),
  };
}

// ---------------------------------------------------------------------------
// Walls

/** A default back wall: 8 ft wide, 8 ft tall, 4 in thick, standing just behind everything in the model. */
export function newWall(project: Project): Wall {
  const n = (project.walls?.length ?? 0) + 1;
  const boxes = project.boards.map(boardBox);
  const back = boxes.length ? Math.min(...boxes.map((b) => b.min[2])) : 0;
  const left = boxes.length ? Math.min(...boxes.map((b) => b.min[0])) : 0;
  const thickness = 4 * 25.4;
  return {
    kind: 'wall',
    id: newId(),
    name: n === 1 ? 'Back wall' : `Wall ${n}`,
    length: 96 * 25.4,
    width: 96 * 25.4,
    thickness,
    position: [Math.min(left, 0), 0, Math.round((back - thickness) * 100) / 100],
    orientation: { length: 'x', width: 'y', thickness: 'z' },
  };
}

export function addWall(project: Project, wall: Wall): Project {
  return { ...project, walls: [...(project.walls ?? []), wall] };
}

export function updateWall(project: Project, id: string, patch: Partial<Wall>): Project {
  return { ...project, walls: (project.walls ?? []).map((w) => (w.id === id ? { ...w, ...patch, kind: 'wall' } : w)) };
}

export function deleteWall(project: Project, id: string): Project {
  const walls = (project.walls ?? []).filter((w) => w.id !== id);
  const next: Project = { ...project };
  if (walls.length) next.walls = walls;
  else delete next.walls;
  return dropStaleMates(next);
}

/** Plain-language names for a wall's faces, by the way they look in the room. */
export function wallFaceLabel(wall: Wall, face: FaceRef): string {
  const n = faceNormalWorld(wall, face);
  if (n[1] > 0) return 'Top';
  if (n[1] < 0) return 'Bottom';
  if (n[0] > 0) return 'Right side';
  if (n[0] < 0) return 'Left side';
  return n[2] > 0 ? 'Front (room side)' : 'Back';
}

/** A face's name on a board or a wall. */
export function faceNameOn(s: Solid, face: FaceRef): string {
  return isWall(s) ? wallFaceLabel(s, face) : faceLabel(face);
}

// ---------------------------------------------------------------------------
// Mates

/** World coordinate of a face's plane along its axis. */
export function facePlane(s: Solid, face: FaceRef): number {
  const w = worldIndexOf(s, face.axis);
  return s.position[w] + (face.side === 1 ? worldSize(s)[w] : 0);
}

export type MateCheck = { ok: true; kind: Mate['kind']; axis: number } | { ok: false; reason: string };

/**
 * Whether two faces can be mated, and how. Faces that look along different
 * world axes cannot be held against each other.
 */
export function checkMate(part: Solid, partFace: FaceRef, target: Solid, targetFace: FaceRef): MateCheck {
  if (part.id === target.id) return { ok: false, reason: 'Pick a face on a different part or on a wall.' };
  const a = faceNormalWorld(part, partFace);
  const b = faceNormalWorld(target, targetFace);
  const axis = a.findIndex((v) => v !== 0);
  if (b[axis] === 0) return { ok: false, reason: 'Those two faces do not look the same way. Turn the part first, or pick another face.' };
  return { ok: true, kind: a[axis] === -b[axis] ? 'touch' : 'flush', axis };
}

/** Build a mate between two faces, or explain why it cannot be made. */
export function makeMate(part: Solid, partFace: FaceRef, target: Solid, targetFace: FaceRef, offset = 0): { mate: Mate } | { error: string } {
  const check = checkMate(part, partFace, target, targetFace);
  if (!check.ok) return { error: check.reason };
  return { mate: { id: newId(), kind: check.kind, part: { id: part.id, face: partFace }, target: { id: target.id, face: targetFace }, offset } };
}

/**
 * The one-click way to put an assembly against a wall: the wall's room-facing
 * side is mated face to face with the part of the assembly nearest to it.
 * Returns null when the assembly has no parts.
 */
export function attachToWall(project: Project, assemblyId: string, wall: Wall): Mate | null {
  const parts = assemblyParts(project, assemblyId);
  const box = assemblyBox(project, assemblyId);
  if (!box || parts.length === 0) return null;
  // The wall's thickness axis in the world, and which side of the wall the assembly is on.
  const w = worldIndexOf(wall, 2);
  const centre = (box.min[w] + box.max[w]) / 2;
  const wallMid = wall.position[w] + worldSize(wall)[w] / 2;
  const side: 0 | 1 = centre >= wallMid ? 1 : 0;
  const wallFace: FaceRef = { axis: 2, side };
  // The part face closest to the wall: the assembly's extreme face on that axis, looking at the wall.
  const want = side === 1 ? box.min[w] : box.max[w];
  const part = parts.find((b) => Math.abs((side === 1 ? boardBox(b).min[w] : boardBox(b).max[w]) - want) < 1e-6) ?? parts[0];
  const partFace: FaceRef = { axis: localIndexOf(part, w) as 0 | 1 | 2, side: side === 1 ? 0 : 1 };
  const r = makeMate(part, partFace, wall, wallFace, 0);
  return 'mate' in r ? r.mate : null;
}

export function addMate(project: Project, assemblyId: string, mate: Mate): Project {
  return withAssembly(project, assemblyId, (a) => ({ ...a, mates: [...a.mates, mate] }));
}

export function updateMate(project: Project, assemblyId: string, mateId: string, patch: Partial<Pick<Mate, 'offset' | 'kind'>>): Project {
  return withAssembly(project, assemblyId, (a) => ({ ...a, mates: a.mates.map((m) => (m.id === mateId ? { ...m, ...patch } : m)) }));
}

export function deleteMate(project: Project, assemblyId: string, mateId: string): Project {
  return withAssembly(project, assemblyId, (a) => ({ ...a, mates: a.mates.filter((m) => m.id !== mateId) }));
}

function withAssembly(project: Project, id: string, fn: (a: Assembly) => Assembly): Project {
  return { ...project, assemblies: (project.assemblies ?? []).map((a) => (a.id === id ? fn(a) : a)) };
}

/**
 * How far the mated part has to move along the mate's axis so its face sits
 * where the mate says, or null when either side is gone.
 */
export function mateShift(project: Project, mate: Mate): { axis: number; shift: number } | null {
  const part = project.boards.find((b) => b.id === mate.part.id);
  const target = findSolid(project, mate.target.id);
  if (!part || !target) return null;
  const check = checkMate(part, mate.part.face, target, mate.target.face);
  if (!check.ok) return null;
  const n = faceNormalWorld(target, mate.target.face);
  const want = facePlane(target, mate.target.face) + n[check.axis] * mate.offset;
  return { axis: check.axis, shift: want - facePlane(part, mate.part.face) };
}

/**
 * Move parts so every mate holds. Mates are applied in order; a mate whose
 * target is outside the part's assembly carries the whole assembly along, one
 * inside it moves just the part. Repeats a few times so chains settle.
 */
export function solveMates(project: Project): Project {
  if (!project.assemblies?.some((a) => a.mates.length)) return project;
  let next = project;
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (const a of next.assemblies ?? []) {
      for (const m of a.mates) {
        const r = mateShift(next, m);
        if (!r || Math.abs(r.shift) < 1e-6) continue;
        moved = true;
        const delta: Vec3 = [0, 0, 0];
        delta[r.axis] = r.shift;
        const targetInside = next.boards.some((b) => b.id === m.target.id && b.assemblyId === a.id);
        next = targetInside ? moveBoard(next, m.part.id, delta) : moveAssembly(next, a.id, delta);
      }
    }
    if (!moved) break;
  }
  return next === project ? project : roundPositions(next);
}

function moveBoard(project: Project, id: string, delta: Vec3): Project {
  return {
    ...project,
    boards: project.boards.map((b) =>
      b.id === id ? { ...b, position: [b.position[0] + delta[0], b.position[1] + delta[1], b.position[2] + delta[2]] } : b,
    ),
  };
}

const round = (v: number) => Math.round(v * 1000) / 1000;

function roundPositions(project: Project): Project {
  return { ...project, boards: project.boards.map((b) => ({ ...b, position: b.position.map(round) as Vec3 })) };
}

/** Mates that still hold: when a part leaves an assembly or something is deleted, its mates go too. */
function dropStaleMates(project: Project): Project {
  if (!project.assemblies) return project;
  let changed = false;
  const assemblies = project.assemblies.map((a) => {
    const mates = a.mates.filter((m) => {
      const part = project.boards.find((b) => b.id === m.part.id);
      return !!part && part.assemblyId === a.id && !!findSolid(project, m.target.id);
    });
    if (mates.length === a.mates.length) return a;
    changed = true;
    return { ...a, mates };
  });
  return changed ? { ...project, assemblies } : project;
}

/** Called after boards or walls are removed, so no mate points at something gone. */
export function pruneMates(project: Project): Project {
  return dropStaleMates(project);
}

/** Does this id belong to an assembly? */
export function isAssemblyId(project: Project, id: string | null): boolean {
  return !!id && !!findAssembly(project, id);
}

/** A sentence for a mate in the tree, e.g. "Back panel: back edge touches Back wall: front". */
export function mateLabel(project: Project, mate: Mate, format: (mm: number) => string): string {
  const part = project.boards.find((b) => b.id === mate.part.id);
  const target = findSolid(project, mate.target.id);
  if (!part || !target) return 'Mate (something it needs was deleted)';
  const verb = mate.kind === 'touch' ? (mate.offset ? `${format(mate.offset)} from` : 'touches') : mate.offset ? `flush, ${format(mate.offset)} off` : 'flush with';
  return `${part.name} ${faceLabel(mate.part.face).toLowerCase()} ${verb} ${target.name} ${faceNameOn(target, mate.target.face).toLowerCase()}`;
}

export const MATE_KIND_LABELS: Record<Mate['kind'], string> = { touch: 'Face to face', flush: 'Flush' };

/** What a mate target's face is called when picking: "Back wall: front (room side)". */
export function faceOnLabel(project: Project, on: FaceOn): string {
  const s = findSolid(project, on.id);
  return s ? `${s.name}: ${faceNameOn(s, on.face).toLowerCase()}` : 'deleted';
}
