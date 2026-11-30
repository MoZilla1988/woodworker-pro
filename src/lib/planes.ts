// Reference planes to sketch on in free space, like SolidWorks' Front, Top
// and Right planes, offset planes, and planes on a face of a part.
//
// A plane is a block with no thickness (see Plane in model.ts), so sketching
// on it and extruding from it reuse the board-face code unchanged. The three
// standard planes always exist; they are only stored in the project once
// something is sketched on them. Everything here is pure.

import { faceAxes, faceNormalWorld, faceSize, localSize, localToWorld, worldIndexOf } from './faces';
import { newId, type Axis, type FaceRef, type Orientation, type Plane, type PlaneRef, type Project, type Solid } from './model';
import { rotateSolid, solidCentre } from './pose';
import type { Vec3 } from './quat';

type Which = 'front' | 'top' | 'right';

/** Y is up. Front looks along +Z (at the viewer), Top along +Y, Right along +X. */
const STANDARD: Record<Which, { name: string; orientation: Orientation }> = {
  front: { name: 'Front plane', orientation: { length: 'x', width: 'y', thickness: 'z' } },
  top: { name: 'Top plane', orientation: { length: 'x', width: 'z', thickness: 'y' } },
  right: { name: 'Right plane', orientation: { length: 'z', width: 'y', thickness: 'x' } },
};

export const STANDARD_IDS: Record<Which, string> = { front: 'plane-front', top: 'plane-top', right: 'plane-right' };

const SKETCH_FACE: FaceRef = { axis: 2, side: 1 };

/** Material for parts pulled out of a sketch on a plane, until the user picks another. */
export const PLANE_MATERIAL = '3/4" Plywood';

/** One of the three planes through the origin. Sketches on it measure from the origin. */
export function standardPlane(which: Which): Plane {
  return {
    kind: 'plane',
    id: STANDARD_IDS[which],
    name: STANDARD[which].name,
    material: PLANE_MATERIAL,
    length: 0,
    width: 0,
    thickness: 0,
    position: [0, 0, 0],
    orientation: STANDARD[which].orientation,
    face: SKETCH_FACE,
    ref: { kind: 'standard', which },
  };
}

export function isPlane(s: Solid | undefined): s is Plane {
  return (s as Plane | undefined)?.kind === 'plane';
}

export function isStandardPlane(p: Plane): boolean {
  return p.ref.kind === 'standard';
}

/** Every plane: Front, Top and Right first, then the ones the user made, oldest first. */
export function allPlanes(project: Project): Plane[] {
  const stored = project.planes ?? [];
  const standard = (['front', 'top', 'right'] as Which[]).map((w) => stored.find((p) => p.id === STANDARD_IDS[w]) ?? standardPlane(w));
  return [...standard, ...stored.filter((p) => !isStandardPlane(p))];
}

export function findPlane(project: Project, id: string | null | undefined): Plane | undefined {
  if (!id) return undefined;
  return allPlanes(project).find((p) => p.id === id);
}

/** Store a changed list of planes (standard planes are kept only once they hold sketches). */
export function withPlanes(project: Project, planes: Plane[]): Project {
  const keep = planes.filter((p) => !isStandardPlane(p) || (p.sketches?.length ?? 0) > 0 || p.material !== PLANE_MATERIAL);
  const next: Project = { ...project };
  if (keep.length) next.planes = keep;
  else delete next.planes;
  return next;
}

/** Change one plane (a standard plane is stored once it changes). */
export function updatePlane(project: Project, id: string, fn: (p: Plane) => Plane): Project {
  return withPlanes(
    project,
    allPlanes(project).map((p) => (p.id === id ? fn(p) : p)),
  );
}

/** "Plane 1", "Plane 2", ... */
export function nextPlaneName(project: Project): string {
  let max = 0;
  for (const p of project.planes ?? []) {
    const m = /^Plane (\d+)$/.exec(p.name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `Plane ${max + 1}`;
}

const WORLD_AXIS: Axis[] = ['x', 'y', 'z'];
const tidy = (v: number) => Math.round(v * 1e6) / 1e6;

/**
 * Where a plane sits, worked out from what it is made from. Returns the plane
 * unchanged when its reference is gone (it then stays where it last was).
 */
export function placePlane(project: Project, plane: Plane, planes: Plane[] = allPlanes(project)): Plane {
  const ref = plane.ref;
  if (ref.kind === 'standard') return { ...standardPlane(ref.which), name: plane.name, material: plane.material, sketches: plane.sketches };
  if (ref.kind === 'offset') {
    const base = planes.find((p) => p.id === ref.planeId);
    if (!base) return plane;
    const n = faceNormalWorld(base, base.face);
    const out: Plane = {
      ...plane,
      length: base.length,
      width: base.width,
      thickness: 0,
      orientation: base.orientation,
      face: base.face,
      position: [0, 1, 2].map((i) => tidy(base.position[i] + n[i] * ref.offset)) as Vec3,
    };
    if (base.rotation) out.rotation = base.rotation;
    else delete out.rotation;
    return out;
  }
  const board = project.boards.find((b) => b.id === ref.boardId);
  if (!board) return plane;
  const face = ref.face;
  const [ua, va] = faceAxes(face);
  const [fu, fv] = faceSize(board, face);
  // The face's low corner in the board's square (unturned) frame, moved out along the face.
  const corner: Vec3 = [0, 0, 0];
  corner[face.axis] = face.side === 1 ? localSize(board)[face.axis] + ref.offset : -ref.offset;
  const w = localToWorld(board, corner);
  const square: Plane = {
    ...plane,
    length: fu,
    width: fv,
    thickness: 0,
    orientation: {
      length: WORLD_AXIS[worldIndexOf(board, ua)],
      width: WORLD_AXIS[worldIndexOf(board, va)],
      thickness: WORLD_AXIS[worldIndexOf(board, face.axis)],
    },
    face: { axis: 2, side: face.side },
    position: [0, 1, 2].map((i) => tidy(board.position[i] + w[i])) as Vec3,
  };
  delete square.rotation;
  // A turned part turns its plane with it, about the part's centre.
  return board.rotation ? rotateSolid(square, board.rotation, solidCentre(board)) : square;
}

/** Put every plane made from a face or another plane back where it belongs (after parts move). */
export function placePlanes(project: Project): Project {
  if (!project.planes?.some((p) => !isStandardPlane(p))) return project;
  const planes = allPlanes(project);
  let changed = false;
  for (let i = 0; i < planes.length; i++) {
    const placed = placePlane(project, planes[i], planes);
    if (JSON.stringify(placed) !== JSON.stringify(planes[i])) {
      planes[i] = placed;
      changed = true;
    }
  }
  return changed ? withPlanes(project, planes) : project;
}

/** Make a new plane and return it with the project. */
export function addPlane(project: Project, ref: Exclude<PlaneRef, { kind: 'standard' }>): { project: Project; plane: Plane } {
  const base = ref.kind === 'offset' ? findPlane(project, ref.planeId) : undefined;
  const draft: Plane = {
    kind: 'plane',
    id: newId(),
    name: nextPlaneName(project),
    material: base?.material ?? project.boards.find((b) => b.id === (ref.kind === 'face' ? ref.boardId : ''))?.material ?? PLANE_MATERIAL,
    length: 0,
    width: 0,
    thickness: 0,
    position: [0, 0, 0],
    orientation: STANDARD.front.orientation,
    face: SKETCH_FACE,
    ref,
  };
  const plane = placePlane(project, draft);
  return { project: withPlanes(project, [...allPlanes(project), plane]), plane };
}

/** Change how far a plane sits from what it was made from. */
export function setPlaneOffset(project: Project, id: string, offset: number): Project {
  const next = updatePlane(project, id, (p) => (p.ref.kind === 'standard' ? p : { ...p, ref: { ...p.ref, offset } }));
  return placePlanes(next);
}

/**
 * Delete a plane you made, with its sketches. Parts already extruded from
 * those sketches stay. Planes made from it stay where they are.
 */
export function deletePlane(project: Project, id: string): Project {
  const plane = findPlane(project, id);
  if (!plane || isStandardPlane(plane)) return project;
  const planes = allPlanes(project)
    .filter((p) => p.id !== id)
    .map((p) => (p.ref.kind === 'offset' && p.ref.planeId === id ? { ...p, ref: frozen(p) } : p));
  return withPlanes(project, planes);
}

/** A plane whose base is gone keeps its place: it refers to nothing, so it is never moved again. */
function frozen(p: Plane): PlaneRef {
  return { kind: 'offset', planeId: '', offset: p.ref.kind === 'standard' ? 0 : p.ref.offset };
}

/** What a plane is, in words: "Plane 1: 2" from Top plane", "Plane 2: on Side, top face". */
export function planeDescription(project: Project, plane: Plane, format: (mm: number) => string, faceName: (face: FaceRef) => string): string {
  const ref = plane.ref;
  if (ref.kind === 'standard') return 'through the origin';
  if (ref.kind === 'offset') {
    const base = findPlane(project, ref.planeId);
    if (!base) return 'its plane was deleted';
    return ref.offset ? `${format(Math.abs(ref.offset))} ${ref.offset < 0 ? 'behind' : 'from'} ${base.name}` : `on ${base.name}`;
  }
  const board = project.boards.find((b) => b.id === ref.boardId);
  if (!board) return 'its part was deleted';
  const where = `${board.name}, ${faceName(ref.face).toLowerCase()}`;
  return ref.offset ? `${format(Math.abs(ref.offset))} ${ref.offset < 0 ? 'inside' : 'off'} ${where}` : `on ${where}`;
}
