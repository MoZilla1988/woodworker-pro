// Assemblies, mates and walls.
//
// An assembly is a named group of parts. Mates hold a face of one part at a
// set distance from a face of another part or of a wall, and are solved after
// every change so the parts stay put when something they depend on moves.
// Everything here is pure: it takes a project and returns a new one.

import { faceAxes, faceLabel, faceNormalWorld, facePointWorld, faceSize, localDirWorld, localPointWorld, localSize, worldToFaceUV } from './faces';
import { boardBox, newId, type Assembly, type Board, type Box, type CornerRef, type EdgeRef, type FaceRef, type Mate, type MateEnd, type Project, type Solid, type Wall } from './model';
import { rotateBoards } from './pose';
import { IDENTITY, dot, len, qAboutAxisToward, qAngle, qFromUnitVectors, scale, sub, type Quat, type Vec3 } from './quat';

export type { Vec3 };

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

/** The sub-assemblies sitting directly in an assembly, in model order. */
export function subAssemblies(project: Project, assemblyId: string): Assembly[] {
  return (project.assemblies ?? []).filter((a) => a.parentId === assemblyId);
}

/** An assembly and every sub-assembly inside it, at any depth. */
export function assemblyTreeIds(project: Project, assemblyId: string): Set<string> {
  const ids = new Set<string>([assemblyId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const a of project.assemblies ?? []) {
      if (a.parentId && ids.has(a.parentId) && !ids.has(a.id)) {
        ids.add(a.id);
        grew = true;
      }
    }
  }
  return ids;
}

/** Every part of an assembly, including the parts of its sub-assemblies. */
export function allParts(project: Project, assemblyId: string): Board[] {
  const ids = assemblyTreeIds(project, assemblyId);
  return project.boards.filter((b) => !!b.assemblyId && ids.has(b.assemblyId));
}

/** The assemblies an assembly sits in, nearest first. */
export function parentChain(project: Project, assemblyId: string): Assembly[] {
  const out: Assembly[] = [];
  let a = findAssembly(project, assemblyId);
  const seen = new Set<string>();
  while (a?.parentId && !seen.has(a.parentId)) {
    seen.add(a.parentId);
    a = findAssembly(project, a.parentId);
    if (a) out.push(a);
  }
  return out;
}

/** The outermost assembly a part or assembly sits in. */
export function topAssemblyOf(project: Project, assemblyId: string): string {
  return parentChain(project, assemblyId).at(-1)?.id ?? assemblyId;
}

/** "Vanity › Drawer": where an assembly sits, outermost first. */
export function assemblyPath(project: Project, assemblyId: string): string {
  const a = findAssembly(project, assemblyId);
  if (!a) return '';
  return [...parentChain(project, assemblyId).reverse(), a].map((x) => x.name).join(' › ');
}

/**
 * What moves as one inside an assembly when a part in it is mated: the part
 * itself when it sits directly in the assembly, or the sub-assembly (at the
 * first level down) that holds it. Null when the part is not in the assembly.
 */
export type Unit = { kind: 'part'; id: string } | { kind: 'assembly'; id: string };

export function unitIn(project: Project, assemblyId: string, boardId: string): Unit | null {
  const b = project.boards.find((x) => x.id === boardId);
  if (!b?.assemblyId) return null;
  if (b.assemblyId === assemblyId) return { kind: 'part', id: b.id };
  let a = findAssembly(project, b.assemblyId);
  const seen = new Set<string>();
  while (a && !seen.has(a.id)) {
    seen.add(a.id);
    if (a.parentId === assemblyId) return { kind: 'assembly', id: a.id };
    a = a.parentId ? findAssembly(project, a.parentId) : undefined;
  }
  return null;
}

/** The parts of a unit (one part, or every part of a sub-assembly). */
export function unitParts(project: Project, unit: Unit): Board[] {
  return unit.kind === 'part' ? project.boards.filter((b) => b.id === unit.id) : allParts(project, unit.id);
}

/** Whether a unit is fixed in the assembly it sits in. */
export function unitFixed(project: Project, unit: Unit | null): boolean {
  if (!unit) return false;
  return unit.kind === 'part' ? isFixed(project.boards.find((b) => b.id === unit.id)) : !!findAssembly(project, unit.id)?.fixed;
}

/** The box around all of an assembly's parts, or null when it has none. */
export function assemblyBox(project: Project, assemblyId: string): Box | null {
  const parts = allParts(project, assemblyId);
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

/**
 * Make a new assembly holding the given parts (parts leave any assembly they
 * were in) and, optionally, existing assemblies as its sub-assemblies.
 */
export function createAssembly(project: Project, boardIds: string[], name?: string, subIds: string[] = [], id = newId()): { project: Project; assembly: Assembly } {
  const assembly: Assembly = { id, name: name ?? nextAssemblyName(project), mates: [] };
  const ids = new Set(boardIds);
  const subs = new Set(subIds);
  let next: Project = {
    ...project,
    assemblies: [
      ...(project.assemblies ?? []).map((a) => {
        if (!subs.has(a.id)) return a;
        // With no parts, the first sub-assembly in is the fixed one.
        const na: Assembly = { ...a, parentId: assembly.id };
        if (ids.size === 0 && subIds[0] === a.id) na.fixed = true;
        else delete na.fixed;
        return na;
      }),
      assembly,
    ],
  };
  // Like SolidWorks, the first part in is fixed; the rest float and get mated to it.
  const first = next.boards.find((b) => ids.has(b.id))?.id;
  next = {
    ...next,
    boards: next.boards.map((b) => {
      if (!ids.has(b.id)) return b;
      const nb: Board = { ...b, assemblyId: assembly.id };
      if (b.id === first) nb.fixed = true;
      else delete nb.fixed;
      return nb;
    }),
  };
  return { project: dropStaleMates(next), assembly };
}

/** Put a part in an assembly, or take it out of all assemblies (null). Mates that no longer make sense go. */
export function setPartAssembly(project: Project, boardId: string, assemblyId: string | null): Project {
  const empty = !!assemblyId && !project.boards.some((b) => b.assemblyId === assemblyId && b.id !== boardId);
  const boards = project.boards.map((b) => {
    if (b.id !== boardId) return b;
    const nb = { ...b };
    if (b.assemblyId !== assemblyId) delete nb.fixed;
    if (assemblyId) nb.assemblyId = assemblyId;
    else delete nb.assemblyId;
    // The first part put in an empty assembly is fixed.
    if (empty && b.assemblyId !== assemblyId) nb.fixed = true;
    return nb;
  });
  return dropStaleMates({ ...project, boards });
}

/**
 * Put an assembly inside another one as a sub-assembly, or take it out to the
 * top level (null). Refused (nothing changes) when it would end up inside
 * itself. The first thing put in an empty assembly is fixed.
 */
export function setAssemblyParent(project: Project, id: string, parentId: string | null): Project {
  const a = findAssembly(project, id);
  if (!a || (a.parentId ?? null) === parentId) return project;
  if (parentId && (!findAssembly(project, parentId) || assemblyTreeIds(project, id).has(parentId))) return project;
  const empty = !!parentId && !project.boards.some((b) => b.assemblyId === parentId) && subAssemblies(project, parentId).length === 0;
  const assemblies = (project.assemblies ?? []).map((x) => {
    if (x.id !== id) return x;
    const na: Assembly = { ...x };
    delete na.fixed;
    if (parentId) na.parentId = parentId;
    else delete na.parentId;
    if (empty) na.fixed = true;
    return na;
  });
  return dropStaleMates({ ...project, assemblies });
}

/** Whether `id` can be put inside `parentId` (not itself or one of its own sub-assemblies). */
export function canNest(project: Project, id: string, parentId: string): boolean {
  return id !== parentId && !assemblyTreeIds(project, id).has(parentId);
}

/** Fix a part (or a sub-assembly) in its assembly, or let it float (SolidWorks' Fix / Float). */
export function setFixed(project: Project, boardId: string, fixed: boolean): Project {
  if (findAssembly(project, boardId)) {
    return {
      ...project,
      assemblies: (project.assemblies ?? []).map((a) => {
        if (a.id !== boardId) return a;
        const na = { ...a };
        if (fixed && a.parentId) na.fixed = true;
        else delete na.fixed;
        return na;
      }),
    };
  }
  return {
    ...project,
    boards: project.boards.map((b) => {
      if (b.id !== boardId) return b;
      const nb = { ...b };
      if (fixed) nb.fixed = true;
      else delete nb.fixed;
      return nb;
    }),
  };
}

/** Whether a part is fixed in an assembly (a loose part is never fixed). */
export function isFixed(b: Board | undefined): boolean {
  return !!b?.fixed && !!b.assemblyId;
}

export function renameAssembly(project: Project, id: string, name: string): Project {
  return { ...project, assemblies: (project.assemblies ?? []).map((a) => (a.id === id ? { ...a, name } : a)) };
}

/**
 * Remove an assembly. With `keepParts` its parts and sub-assemblies stay,
 * moving up into the assembly it sat in (or to the top level); otherwise
 * they are all deleted too, sub-assemblies and their parts included.
 */
export function deleteAssembly(project: Project, id: string, keepParts: boolean): Project {
  const gone = findAssembly(project, id);
  if (!gone) return project;
  const up = gone.parentId;
  const tree = assemblyTreeIds(project, id);
  const boards = keepParts
    ? project.boards.map((b) => {
        if (b.assemblyId !== id) return b;
        const nb = { ...b };
        delete nb.fixed;
        if (up) nb.assemblyId = up;
        else delete nb.assemblyId;
        return nb;
      })
    : project.boards.filter((b) => !b.assemblyId || !tree.has(b.assemblyId));
  const assemblies = (project.assemblies ?? [])
    .filter((a) => (keepParts ? a.id !== id : !tree.has(a.id)))
    .map((a) => {
      if (a.parentId !== id) return a;
      const na = { ...a };
      delete na.fixed;
      if (up) na.parentId = up;
      else delete na.parentId;
      return na;
    });
  const next: Project = { ...project, boards };
  if (assemblies.length) next.assemblies = assemblies;
  else delete next.assemblies;
  return dropStaleMates(next);
}

/** Move every part of an assembly, sub-assemblies included, by the same amount. */
export function moveAssembly(project: Project, id: string, delta: Vec3): Project {
  if (delta.every((d) => d === 0)) return project;
  const tree = assemblyTreeIds(project, id);
  return {
    ...project,
    boards: project.boards.map((b) =>
      b.assemblyId && tree.has(b.assemblyId) ? { ...b, position: [b.position[0] + delta[0], b.position[1] + delta[1], b.position[2] + delta[2]] } : b,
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

/** Side names along each local axis, as a woodworker would say them. */
const SIDE_WORDS = [
  ['left', 'right'],
  ['back', 'front'],
  ['bottom', 'top'],
];

/** "Top/front edge": the two faces that meet at an edge (thickness, width, length order). */
export function edgeLabel(edge: EdgeRef): string {
  const others = [0, 1, 2].filter((a) => a !== edge.axis);
  const words = others.map((a, i) => ({ a, w: SIDE_WORDS[a][edge.sides[i]] })).sort((p, q) => q.a - p.a).map((x) => x.w);
  const t = words.join('/');
  return `${t[0].toUpperCase()}${t.slice(1)} edge`;
}

/** "Top/front/left corner". */
export function cornerLabel(corner: CornerRef): string {
  const t = [2, 1, 0].map((a) => SIDE_WORDS[a][corner[a]]).join('/');
  return `${t[0].toUpperCase()}${t.slice(1)} corner`;
}

/** What one end of a mate is called on its own: "Top face", "Top/front edge", "Bottom/back/left corner". */
export function endName(s: Solid, end: MateEnd): string {
  if (end.face) return faceNameOn(s, end.face);
  if (end.edge) return edgeLabel(end.edge);
  if (end.corner) return cornerLabel(end.corner);
  return 'nothing';
}

export type EndKind = 'face' | 'edge' | 'corner';

export function endKind(end: MateEnd): EndKind {
  return end.face ? 'face' : end.edge ? 'edge' : 'corner';
}

/** The two ends of an edge in board-local coordinates. */
function edgeLocal(s: Solid, edge: EdgeRef): [Vec3, Vec3] {
  const size = localSize(s);
  const others = [0, 1, 2].filter((a) => a !== edge.axis);
  const p: Vec3 = [0, 0, 0];
  others.forEach((a, i) => (p[a] = edge.sides[i] * size[a]));
  const q: Vec3 = [...p];
  q[edge.axis] = size[edge.axis];
  return [p, q];
}

/**
 * Where a mate end really is: a point on it (a face's centre, an edge's
 * middle, the corner) and, for faces and edges, its direction (a face's
 * outward normal, or the way an edge runs). World mm.
 */
export function endGeometry(s: Solid, end: MateEnd): { point: Vec3; dir: Vec3 | null } {
  if (end.face) {
    const [fu, fv] = faceSize(s, end.face);
    return { point: facePointWorld(s, end.face, fu / 2, fv / 2), dir: faceNormalWorld(s, end.face) };
  }
  if (end.edge) {
    const [a, b] = edgeLocal(s, end.edge);
    return { point: localPointWorld(s, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]), dir: localDirWorld(s, end.edge.axis) };
  }
  const size = localSize(s);
  const c = end.corner ?? [0, 0, 0];
  return { point: localPointWorld(s, [c[0] * size[0], c[1] * size[1], c[2] * size[2]]), dir: null };
}

/** The two ends of an edge in world mm, for drawing it. */
export function edgeEndsWorld(s: Solid, edge: EdgeRef): [Vec3, Vec3] {
  const [a, b] = edgeLocal(s, edge);
  return [localPointWorld(s, a), localPointWorld(s, b)];
}

/**
 * What a click on a face picks for a mate: the corner when the click is within
 * `tol` mm of one, else the edge when within `tol` of one, else the face. On a
 * narrow face the border zones are at most a quarter of its width.
 */
export function pickMateEnd(s: Solid, face: FaceRef, hit: Vec3, tol: number): MateEnd {
  const [ua, va] = faceAxes(face);
  const [fu, fv] = faceSize(s, face);
  const [u, v] = worldToFaceUV(s, face, hit);
  // On a narrow face (a board's edge) the border zones shrink so its middle still picks the face.
  const tu = Math.min(tol, fu / 4);
  const tv = Math.min(tol, fv / 4);
  const nearU: 0 | 1 | null = u <= tu ? 0 : u >= fu - tu ? 1 : null;
  const nearV: 0 | 1 | null = v <= tv ? 0 : v >= fv - tv ? 1 : null;
  if (nearU !== null && nearV !== null) {
    const c: CornerRef = [0, 0, 0];
    c[ua] = nearU;
    c[va] = nearV;
    c[face.axis] = face.side;
    return { id: s.id, corner: c };
  }
  // An edge along v (u is at an end) or along u (v is at an end).
  const edgeOn = (along: number, otherAxis: number, otherSide: 0 | 1): EdgeRef => {
    const sides: [0 | 1, 0 | 1] = [0, 0];
    const others = [0, 1, 2].filter((a) => a !== along);
    others.forEach((a, i) => (sides[i] = a === face.axis ? face.side : a === otherAxis ? otherSide : 0));
    return { axis: along as 0 | 1 | 2, sides };
  };
  const du = nearU === null ? Infinity : nearU === 0 ? u : fu - u;
  const dv = nearV === null ? Infinity : nearV === 0 ? v : fv - v;
  if (nearU !== null && du <= dv) return { id: s.id, edge: edgeOn(va, ua, nearU) };
  if (nearV !== null) return { id: s.id, edge: edgeOn(ua, va, nearV) };
  return { id: s.id, face };
}

export type MateCheck = { ok: true; kind: Mate['kind'] } | { ok: false; reason: string };

const KIND_WORDS: Record<EndKind, string> = { face: 'a face', edge: 'an edge', corner: 'a corner' };

/**
 * Whether two picks can be mated, and how: two faces (face to face when they
 * look at or across each other, flush when they look the same way), two
 * edges, or two corners.
 */
export function checkMate(part: Solid, partEnd: MateEnd, target: Solid, targetEnd: MateEnd): MateCheck {
  if (part.id === target.id) return { ok: false, reason: 'Pick something on a different part or on a wall.' };
  const a = endKind(partEnd);
  const b = endKind(targetEnd);
  if (a !== b) return { ok: false, reason: `You picked ${KIND_WORDS[a]} first, so pick ${KIND_WORDS[a]} again (not ${KIND_WORDS[b]}).` };
  if (a === 'edge') return { ok: true, kind: 'edge' };
  if (a === 'corner') return { ok: true, kind: 'corner' };
  const n = faceNormalWorld(part, partEnd.face!);
  const m = faceNormalWorld(target, targetEnd.face!);
  return { ok: true, kind: dot(n, m) > 1e-6 ? 'flush' : 'touch' };
}

/** Build a mate between two picks, or explain why it cannot be made. */
export function makeMate(part: Solid, partEnd: MateEnd | FaceRef, target: Solid, targetEnd: MateEnd | FaceRef, offset = 0): { mate: Mate } | { error: string } {
  const pe = asEnd(part, partEnd);
  const te = asEnd(target, targetEnd);
  const check = checkMate(part, pe, target, te);
  if (!check.ok) return { error: check.reason };
  const mate: Mate = { id: newId(), kind: check.kind, part: pe, target: te, offset: check.kind === 'touch' || check.kind === 'flush' ? offset : 0 };
  if (check.kind === 'edge') mate.aligned = dot(endGeometry(part, pe).dir!, endGeometry(target, te).dir!) >= 0;
  return { mate };
}

/**
 * Which pick moves. Like SolidWorks, a fixed part never moves: when the first
 * pick is on the assembly's fixed part and the second on a floating part of
 * the same assembly, they swap so the floating part is the one that moves.
 */
export function mateOrder(project: Project, first: MateEnd, second: MateEnd, assemblyId?: string): [MateEnd, MateEnd] {
  const a = project.boards.find((b) => b.id === first.id);
  const b = project.boards.find((x) => x.id === second.id);
  const asm = assemblyId ?? a?.assemblyId;
  if (!asm || !a || !b) return [first, second];
  const ua = unitIn(project, asm, a.id);
  const ub = unitIn(project, asm, b.id);
  if (ua && ub && unitFixed(project, ua) && !unitFixed(project, ub) && JSON.stringify(ua) !== JSON.stringify(ub)) return [second, first];
  return [first, second];
}

/**
 * Which assembly the toolbar's Mate button mates in: the selected assembly,
 * else the assembly of the selected part, else the only top-level assembly
 * there is (or the first one, when there are several). Null when there are
 * no assemblies yet: the Mate button then makes one.
 */
export function mateAssemblyFor(project: Project, selectedId: string | null): string | null {
  if (selectedId && findAssembly(project, selectedId)) return selectedId;
  const part = project.boards.find((b) => b.id === selectedId);
  if (part?.assemblyId && findAssembly(project, part.assemblyId)) return part.assemblyId;
  const top = (project.assemblies ?? []).filter((a) => !a.parentId);
  return top[0]?.id ?? null;
}

/**
 * A loose part (in no assembly) that is picked for a mate joins the assembly
 * being mated, so parts can be mated without adding them first. Parts already
 * in some assembly, and walls, are left as they are.
 */
export function joinForMate(project: Project, assemblyId: string, id: string): Project {
  const b = project.boards.find((x) => x.id === id);
  if (!b || b.assemblyId || !findAssembly(project, assemblyId)) return project;
  return setPartAssembly(project, id, assemblyId);
}

/**
 * Flip a mate's alignment, like the flip button on SolidWorks' mate toolbar:
 * face to face <-> flush for faces, same way <-> opposite way for edges.
 * Corners have nothing to flip.
 */
export function flipMate(project: Project, assemblyId: string, mateId: string): Project {
  return withAssembly(project, assemblyId, (a) => ({
    ...a,
    mates: a.mates.map((m) => {
      if (m.id !== mateId) return m;
      if (m.kind === 'touch') return { ...m, kind: 'flush' };
      if (m.kind === 'flush') return { ...m, kind: 'touch' };
      if (m.kind === 'edge') return { ...m, aligned: !(m.aligned ?? true) };
      return m;
    }),
  }));
}

function asEnd(s: Solid, e: MateEnd | FaceRef): MateEnd {
  return 'axis' in e && 'side' in e ? { id: s.id, face: e as FaceRef } : (e as MateEnd);
}

/**
 * The one-click way to put an assembly against a wall: the wall's room-facing
 * side is mated face to face with the part face nearest to it that looks at
 * the wall. Returns null when the assembly has no parts.
 */
export function attachToWall(project: Project, assemblyId: string, wall: Wall): Mate | null {
  const parts = allParts(project, assemblyId);
  const box = assemblyBox(project, assemblyId);
  if (!box || parts.length === 0) return null;
  // Which side of the wall the assembly is on.
  const front = faceNormalWorld(wall, { axis: 2, side: 1 });
  const centre: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
  const wallMid = endGeometry(wall, { id: wall.id, face: { axis: 2, side: 0 } }).point;
  const wallMidFront = endGeometry(wall, { id: wall.id, face: { axis: 2, side: 1 } }).point;
  const mid: Vec3 = [(wallMid[0] + wallMidFront[0]) / 2, (wallMid[1] + wallMidFront[1]) / 2, (wallMid[2] + wallMidFront[2]) / 2];
  const side: 0 | 1 = dot(sub(centre, mid), front) >= 0 ? 1 : 0;
  const wallFace: FaceRef = { axis: 2, side };
  const n = faceNormalWorld(wall, wallFace);
  // The part face that looks most squarely at the wall, nearest to it.
  let best: { part: Board; face: FaceRef; d: number; facing: number } | null = null;
  for (const part of parts) {
    for (const axis of [0, 1, 2] as const)
      for (const fs of [0, 1] as const) {
        const face: FaceRef = { axis, side: fs };
        const g = endGeometry(part, { id: part.id, face });
        const facing = -dot(g.dir!, n);
        if (facing < 0.5) continue;
        // Nearest to the wall: the face's lowest reach along n.
        const d = dot(g.point, n);
        if (!best || facing > best.facing + 1e-6 || (Math.abs(facing - best.facing) <= 1e-6 && d < best.d - 1e-6)) best = { part, face, d, facing };
      }
  }
  if (!best) return null;
  const r = makeMate(best.part, best.face, wall, wallFace, 0);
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

/** The direction a mate wants the part's face or edge to point, or null for corners. */
function wantedDir(mate: Mate, partDir: Vec3 | null, targetDir: Vec3 | null): Vec3 | null {
  if (!partDir || !targetDir) return null;
  if (mate.kind === 'touch') return scale(targetDir, -1);
  if (mate.kind === 'flush') return targetDir;
  if (mate.kind === 'edge') {
    const same = mate.aligned ?? dot(partDir, targetDir) >= 0;
    return same ? targetDir : scale(targetDir, -1);
  }
  return null;
}

/**
 * How far the mated part has to move so the mate holds, assuming it already
 * points the right way. Null when either side is gone.
 */
export function mateShift(project: Project, mate: Mate): Vec3 | null {
  const part = project.boards.find((b) => b.id === mate.part.id);
  const target = findSolid(project, mate.target.id);
  if (!part || !target) return null;
  const p = endGeometry(part, mate.part);
  const t = endGeometry(target, mate.target);
  const gap = sub(t.point, p.point);
  if (mate.kind === 'corner') return gap;
  if (mate.kind === 'edge') return sub(gap, scale(t.dir!, dot(gap, t.dir!)));
  // Faces: move along the target's normal until the part face's plane is `offset` out from it.
  return scale(t.dir!, mate.offset + dot(gap, t.dir!));
}

/**
 * Move and turn parts so every mate holds. Mates are applied in order; a mate
 * whose target is outside the part's assembly carries the whole assembly
 * along, one inside it moves just the part. A face or edge that does not
 * point the right way first turns the part (or assembly) about the face or
 * edge, by the smallest turn that lines it up. Once a part has been lined up
 * by one mate, later mates only turn it about that direction so they do not
 * undo it. Repeats a few times so chains settle.
 */
export function solveMates(project: Project): Project {
  if (!project.assemblies?.some((a) => a.mates.length)) return project;
  let next = project;
  for (let pass = 0; pass < 16; pass++) {
    let moved = false;
    // Directions already lined up this pass, per thing that moves.
    const locks = new Map<string, Vec3[]>();
    for (const a of next.assemblies ?? []) {
      for (const m of a.mates) {
        const part = next.boards.find((b) => b.id === m.part.id);
        const target = findSolid(next, m.target.id);
        if (!part || !target) continue;
        // The part moves with its unit: itself, or the sub-assembly it is in.
        const unit = unitIn(next, a.id, part.id);
        if (!unit) continue;
        const targetUnit = unitIn(next, a.id, m.target.id);
        const targetInside = !!targetUnit;
        // Both ends in the same sub-assembly: that sub-assembly's own mates hold them.
        if (targetUnit && JSON.stringify(targetUnit) === JSON.stringify(unit)) continue;
        // A fixed part (or sub-assembly) is never moved by a mate to another part of its assembly.
        if (targetInside && unitFixed(next, unit)) continue;
        const key = targetInside ? `${unit.kind}:${unit.id}` : `asm:${a.id}`;
        const ids = new Set((targetInside ? unitParts(next, unit) : allParts(next, a.id)).map((b) => b.id));
        // Turn first.
        const p = endGeometry(part, m.part);
        const t = endGeometry(target, m.target);
        const want = wantedDir(m, p.dir, t.dir);
        if (want && p.dir) {
          const held = locks.get(key) ?? [];
          let q: Quat = IDENTITY;
          if (held.length === 0) q = qFromUnitVectors(p.dir, want);
          else if (held.length === 1) q = qAboutAxisToward(held[0], p.dir, want);
          if (qAngle(q) > 1e-6) {
            next = rotateBoards(next, ids, q, p.point);
            moved = true;
          }
          if (!held.some((h) => Math.abs(dot(h, want)) > 1 - 1e-6)) locks.set(key, [...held, want]);
        }
        // Then slide.
        const shift = mateShift(next, m);
        if (!shift || len(shift) < 1e-4) continue;
        moved = true;
        next = !targetInside ? moveAssembly(next, a.id, shift) : unit.kind === 'part' ? moveBoard(next, unit.id, shift) : moveAssembly(next, unit.id, shift);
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

/** The mates of an assembly that involve a part, for the part's own Mates list. */
export function matesOfPart(project: Project, boardId: string): { assemblyId: string; mate: Mate }[] {
  const out: { assemblyId: string; mate: Mate }[] = [];
  for (const a of project.assemblies ?? []) for (const m of a.mates) if (m.part.id === boardId || m.target.id === boardId) out.push({ assemblyId: a.id, mate: m });
  return out;
}

/** Mates that still hold: when a part leaves an assembly or something is deleted, its mates go too. */
function dropStaleMates(project: Project): Project {
  if (!project.assemblies) return project;
  let changed = false;
  const assemblies = project.assemblies.map((a) => {
    const mates = a.mates.filter((m) => {
      return !!unitIn(project, a.id, m.part.id) && !!findSolid(project, m.target.id);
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
  const verb =
    mate.kind === 'touch'
      ? mate.offset
        ? `${format(mate.offset)} from`
        : 'touches'
      : mate.kind === 'flush'
        ? mate.offset
          ? `flush, ${format(mate.offset)} off`
          : 'flush with'
        : mate.kind === 'edge'
          ? 'in line with'
          : 'meets';
  return `${part.name} ${endName(part, mate.part).toLowerCase()} ${verb} ${target.name} ${endName(target, mate.target).toLowerCase()}`;
}

export const MATE_KIND_LABELS: Record<Mate['kind'], string> = { touch: 'Face to face', flush: 'Flush', edge: 'Edge to edge', corner: 'Corner to corner' };

/** A small symbol per mate kind, for lists and the feature tree. */
export const MATE_ICONS: Record<Mate['kind'], string> = { touch: '▮▮', flush: '▭', edge: '⟋', corner: '⌟' };

/** What a mate end is called when picking: "Back wall: front (room side)", "Top: top/front edge". */
export function faceOnLabel(project: Project, on: MateEnd): string {
  const s = findSolid(project, on.id);
  return s ? `${s.name}: ${endName(s, on).toLowerCase()}` : 'deleted';
}
