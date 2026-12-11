// Opens projects saved by the first version of the app (before the
// SolidWorks-style rebuild). Back then every part was a "board": a block with
// a length, width and thickness, optional holes/pockets/cutouts, an optional
// shaped outline, a place in the room and an optional turn. Boards could be
// grouped into assemblies.
//
// Each board becomes a part made the SolidWorks way (a sketch and a
// Boss-Extrude, then a sketch and a Cut-Extrude for each cut), and the layout
// becomes an assembly with every part pinned exactly where it was.

import { DEFAULT_MATERIALS, featureName, newAssembly, newId, newPart, type AssemblyDoc, type Component, type Doc, type Feature, type Frame, type Id, type Material, type PartDoc, type Project, type SketchFeature } from './doc';
import { frameFor, STD_FRAMES, to2 } from './frames';
import { add, qRotate, sub, type Quat, type Vec3 } from './quat';
import { addArc3, addCircle, addDim, addLine, addPoint, addRectangle, emptySketch, ORIGIN, type PtIn } from './sketch/edit';

// ---------------------------------------------------------------- the old file format (only what is read here)

type Axis = 'x' | 'y' | 'z';
interface V1Face {
  axis: 0 | 1 | 2;
  side: 0 | 1;
}
interface V1Point {
  u: number;
  v: number;
  bulge?: number;
}
type V1Shape = { kind: 'rect'; u: number; v: number; w: number; h: number; r?: number } | { kind: 'circle'; u: number; v: number; d: number } | { kind: 'profile'; points: V1Point[] };
interface V1Repeat {
  countU: number;
  stepU: number;
  countV: number;
  stepV: number;
}
interface V1Cut {
  face: V1Face;
  shape: V1Shape;
  depth: number | null;
  repeat?: V1Repeat;
}
interface V1Solid {
  id: string;
  name: string;
  length: number;
  width: number;
  thickness: number;
  position: Vec3;
  orientation: { length: Axis; width: Axis; thickness: Axis };
  rotation?: Quat;
}
interface V1Board extends V1Solid {
  material?: string;
  assemblyId?: string;
  cuts?: V1Cut[];
  profile?: { axis: 0 | 1 | 2; points: V1Point[] };
}
interface V1Assembly {
  id: string;
  name: string;
  mates?: unknown[];
  parentId?: string;
}
export interface V1Project {
  version: 1;
  name: string;
  materials: Material[];
  boards: V1Board[];
  walls?: V1Solid[];
  assemblies?: V1Assembly[];
  dimensions?: unknown[];
  planes?: unknown[];
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isSolid = (b: V1Solid): boolean =>
  !!b && typeof b.id === 'string' && isNum(b.length) && isNum(b.width) && isNum(b.thickness) && Array.isArray(b.position) && b.position.length === 3 && b.position.every(isNum) && !!b.orientation && new Set([b.orientation.length, b.orientation.width, b.orientation.thickness].filter((a) => 'xyz'.includes(a))).size === 3;

/** True for a project saved by the first (board-based) version of the app. */
export function isV1Project(value: unknown): value is V1Project {
  const p = value as V1Project;
  return !!p && typeof p === 'object' && (p.version === 1 || p.version === undefined) && Array.isArray(p.boards) && !('docs' in p);
}

// ---------------------------------------------------------------- geometry

const WORLD: Record<Axis, number> = { x: 0, y: 1, z: 2 };
const STD_BY_AXIS = ['right', 'top', 'front'] as const;
const QUARTER = Math.tan(Math.PI / 8);
const MAX_COPIES = 200;

/** Part-space axis (0 = x, 1 = y, 2 = z) each of the board's own axes (length, width, thickness) runs along. */
const axesOf = (b: V1Solid): [number, number, number] => [WORLD[b.orientation.length], WORLD[b.orientation.width], WORLD[b.orientation.thickness]];
const sizeOf = (b: V1Solid): Vec3 => [b.length, b.width, b.thickness];
/** The two board axes that span the faces across board axis `axis`. */
const faceAxes = (axis: number): [number, number] => (axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1]);

/** A rectangle, circle or outline as corner points with arcs, the way the old app stored outlines. */
function outline(s: V1Shape): V1Point[] {
  if (s.kind === 'profile') return s.points;
  if (s.kind === 'circle') return [];
  const u0 = Math.min(s.u, s.u + s.w);
  const v0 = Math.min(s.v, s.v + s.h);
  const w = Math.abs(s.w);
  const h = Math.abs(s.h);
  const r = Math.min(Math.max(s.r ?? 0, 0), w / 2, h / 2);
  const pts: V1Point[] = [
    { u: u0 + r, v: v0 },
    { u: u0 + w - r, v: v0, bulge: QUARTER },
    { u: u0 + w, v: v0 + r },
    { u: u0 + w, v: v0 + h - r, bulge: QUARTER },
    { u: u0 + w - r, v: v0 + h },
    { u: u0 + r, v: v0 + h, bulge: QUARTER },
    { u: u0, v: v0 + h - r },
    { u: u0, v: v0 + r, bulge: QUARTER },
  ];
  return pts.filter((p, i) => {
    const n = pts[(i + 1) % pts.length];
    return Math.hypot(n.u - p.u, n.v - p.v) > 1e-9;
  });
}

function moved(s: V1Shape, du: number, dv: number): V1Shape {
  if (s.kind === 'profile') return { kind: 'profile', points: s.points.map((p) => ({ ...p, u: p.u + du, v: p.v + dv })) };
  return { ...s, u: s.u + du, v: s.v + dv };
}

/** Every copy of a repeated shape (rows and columns), the first being the shape itself. */
function copies(s: V1Shape, r?: V1Repeat): V1Shape[] {
  if (!r) return [s];
  const cu = Math.max(1, Math.min(MAX_COPIES, Math.round(r.countU) || 1));
  const cv = Math.max(1, Math.min(Math.floor(MAX_COPIES / cu), Math.round(r.countV) || 1));
  const out: V1Shape[] = [];
  for (let j = 0; j < cv; j++) for (let i = 0; i < cu; i++) out.push(i || j ? moved(s, i * (r.stepU || 0), j * (r.stepV || 0)) : s);
  return out;
}

const tidy = (n: number): number => Math.round(n * 1e6) / 1e6;

/**
 * Draw old-style shapes into a sketch. `place` turns the old face coordinates
 * (u, v) into the new sketch's (x, y). A plain rectangle gets width and height
 * dimensions and a circle its diameter, so they can be changed by typing.
 */
function drawShapes(sk0: SketchFeature, shapes: V1Shape[], place: (u: number, v: number) => [number, number]): SketchFeature {
  let sk = sk0;
  const at = (u: number, v: number): PtIn => {
    const [x, y] = place(u, v);
    return { x: tidy(x), y: tidy(y) };
  };
  for (const s of shapes) {
    if (s.kind === 'circle') {
      let id: Id;
      [sk, id] = addCircle(sk, at(s.u, s.v), Math.abs(s.d) / 2);
      [sk] = addDim(sk, 'diameter', [id]);
      continue;
    }
    if (s.kind === 'rect' && !(s.r && s.r > 0)) {
      const a = at(Math.min(s.u, s.u + s.w), Math.min(s.v, s.v + s.h));
      const c = at(Math.max(s.u, s.u + s.w), Math.max(s.v, s.v + s.h));
      const lo: PtIn = { x: Math.min(a.x, c.x), y: Math.min(a.y, c.y) };
      const hi: PtIn = { x: Math.max(a.x, c.x), y: Math.max(a.y, c.y) };
      // A corner on the sketch origin joins it, as it would when drawn by hand.
      if (lo.x === 0 && lo.y === 0 && !sk.entities.length) lo.id = ORIGIN;
      let ids: Id[];
      [sk, ids] = addRectangle(sk, lo, hi);
      [sk] = addDim(sk, 'distance', [ids[0]]);
      [sk] = addDim(sk, 'distance', [ids[1]]);
      continue;
    }
    const pts = outline(s);
    if (pts.length < 2) continue;
    const ends: PtIn[] = [];
    for (const p of pts) {
      const q = at(p.u, p.v);
      let id: Id;
      [sk, id] = addPoint(sk, q);
      ends.push({ ...q, id });
    }
    pts.forEach((p, i) => {
      const n = pts[(i + 1) % pts.length];
      const a = ends[i];
      const b = ends[(i + 1) % pts.length];
      if (p.bulge) {
        // The old format bows an arc to the right of travel by bulge x half the chord.
        const dx = n.u - p.u;
        const dy = n.v - p.v;
        const chord = Math.hypot(dx, dy) || 1;
        const sag = (p.bulge * chord) / 2;
        const mid = place((p.u + n.u) / 2 + (dy / chord) * sag, (p.v + n.v) / 2 - (dx / chord) * sag);
        const arc = addArc3(sk, a, b, mid);
        if (arc) {
          [sk] = arc;
          return;
        }
      }
      if (pts.length > 2 || i === 0) [sk] = addLine(sk, a, b);
    });
  }
  return sk;
}

/** One old board (or wall) as a part: its origin is the board's low corner, its axes the room's. */
function boardPart(project: Project, b: V1Board, material: string): PartDoc {
  let part: PartDoc = { ...newPart(project, b.name || 'Part'), material };
  const ax = axesOf(b);
  const size = sizeOf(b);
  /** Board-own coordinates (along length, width, thickness) to part space. */
  const toPart = (local: Vec3): Vec3 => {
    const p: Vec3 = [0, 0, 0];
    for (let a = 0; a < 3; a++) p[ax[a]] = local[a];
    return p;
  };
  const onFrame = (frame: Frame, axis: number, level: number) => {
    const [ua, va] = faceAxes(axis);
    return (u: number, v: number): [number, number] => {
      const local: Vec3 = [0, 0, 0];
      local[ua] = u;
      local[va] = v;
      local[axis] = level;
      return to2(frame, toPart(local));
    };
  };
  const push = (f: Feature) => {
    part = { ...part, features: [...part.features, f] };
  };

  // The blank: the outline sketched on the standard plane across the extrude direction, pulled up to size.
  const baseAxis = b.profile && b.profile.points?.length >= 2 ? b.profile.axis : 2;
  const [bu, bv] = faceAxes(baseAxis);
  const which = STD_BY_AXIS[ax[baseAxis]];
  const base: V1Shape = b.profile && baseAxis === b.profile.axis && b.profile.points?.length >= 2 ? { kind: 'profile', points: b.profile.points } : { kind: 'rect', u: 0, v: 0, w: size[bu], h: size[bv] };
  let sk = emptySketch(newId('f'), featureName(part, 'sketch'), { kind: 'std', which });
  sk = drawShapes(sk, [base], onFrame(STD_FRAMES[which], baseAxis, 0));
  push(sk);
  push({ type: 'extrude', id: newId('f'), name: featureName(part, 'extrude', 'boss'), op: 'boss', sketchId: sk.id, end: 'blind', depth: size[baseAxis] });

  // Holes, pockets and cutouts: a sketch on the face, cut into the part.
  for (const cut of b.cuts ?? []) {
    if (!cut?.face || !cut.shape || !(cut.face.axis in size)) continue;
    const { axis, side } = cut.face;
    const [ua, va] = faceAxes(axis);
    const level = side === 1 ? size[axis] : 0;
    const centre: Vec3 = [0, 0, 0];
    centre[ua] = size[ua] / 2;
    centre[va] = size[va] / 2;
    centre[axis] = level;
    const n: Vec3 = [0, 0, 0];
    n[ax[axis]] = side === 1 ? 1 : -1;
    const p = toPart(centre);
    let cs = emptySketch(newId('f'), featureName(part, 'sketch'), { kind: 'face', sig: { kind: 'plane', p, n } });
    cs = drawShapes(cs, copies(cut.shape, cut.repeat), onFrame(frameFor(p, n), axis, level));
    if (!cs.entities.length) continue;
    push(cs);
    const through = cut.depth === null || cut.depth === undefined || cut.depth >= size[axis];
    push({ type: 'extrude', id: newId('f'), name: featureName(part, 'extrude', 'cut'), op: 'cut', sketchId: cs.id, end: through ? 'throughAll' : 'blind', depth: through ? size[axis] : cut.depth! });
  }
  // The old cut list always measured length along the grain; keep that even when the length is not the longest side.
  part.grain = b.orientation.length;
  return part;
}

/** Where a board sits: the pose that carries its part (low corner at the origin) to its place in the room. */
function poseOf(b: V1Solid): { pos: Vec3; quat: Quat } {
  if (!b.rotation) return { pos: [...b.position] as Vec3, quat: [0, 0, 0, 1] };
  const ax = axesOf(b);
  const half: Vec3 = [0, 0, 0];
  half[ax[0]] = b.length / 2;
  half[ax[1]] = b.width / 2;
  half[ax[2]] = b.thickness / 2;
  // The old app turned a board about its own centre.
  const c = add(b.position, half);
  return { pos: add(c, qRotate(b.rotation, sub(b.position, c))), quat: [...b.rotation] as Quat };
}

export interface ConvertedV1 {
  project: Project;
  /** The document to show first. */
  openId: Id | null;
  /** Plain-language notes on what was changed or left behind, for the person opening the file. */
  notes: string[];
}

/** Turn a project from the first version of the app into today's kind. Nothing in `old` is changed. */
export function convertV1(old: V1Project): ConvertedV1 {
  const notes: string[] = [];
  const boards = (old.boards ?? []).filter(isSolid);
  const walls = (old.walls ?? []).filter(isSolid);
  const skipped = (old.boards?.length ?? 0) - boards.length;
  const materials: Material[] = [...(Array.isArray(old.materials) ? old.materials.filter((m) => m && typeof m.name === 'string') : [])];
  for (const m of DEFAULT_MATERIALS) if (!materials.some((x) => x.name === m.name)) materials.push(m);
  if (walls.length && !materials.some((m) => m.name === 'Wall')) materials.push({ name: 'Wall', kind: 'solid', color: '#d9d9d4' });
  let project: Project = { version: 2, name: typeof old.name === 'string' && old.name ? old.name : 'Untitled project', materials, docs: [] };
  if (!boards.length && !walls.length) return { project, openId: null, notes: ['The project had no parts in it.'] };

  const docs: Doc[] = [];
  const comp = (ref: Id, s?: V1Solid): Component => ({ id: newId('i'), ref, ...(s ? poseOf(s) : { pos: [0, 0, 0] as Vec3, quat: [0, 0, 0, 1] as Quat }), fixed: true });

  // Assemblies keep their grouping; anything loose sits in a top assembly named after the project.
  const olds = (old.assemblies ?? []).filter((a) => a && typeof a.id === 'string');
  const asmOf = new Map<string, AssemblyDoc>();
  for (const a of olds) asmOf.set(a.id, { ...newAssembly(project, a.name || 'Assembly') });
  const top: AssemblyDoc = newAssembly(project, project.name === 'Untitled project' ? 'Assembly' : project.name);
  const home = (id?: string): AssemblyDoc => (id && asmOf.get(id)) || top;
  /** A sub-assembly whose chain of parents loops back on itself goes to the top instead. */
  const loops = (a: V1Assembly): boolean => {
    const seen = new Set<string>([a.id]);
    for (let p = a.parentId; p; p = olds.find((x) => x.id === p)?.parentId) {
      if (seen.has(p)) return true;
      seen.add(p);
    }
    return false;
  };

  let cuts = 0;
  for (const b of boards) {
    const part = boardPart(project, b, typeof b.material === 'string' && b.material ? b.material : (materials[0]?.name ?? 'Pine'));
    cuts += part.features.filter((f) => f.type === 'extrude' && f.op === 'cut').length;
    docs.push(part);
    home(b.assemblyId).components.push(comp(part.id, b));
  }
  for (const w of walls) {
    const part: PartDoc = { ...boardPart(project, w, 'Wall'), hardware: true, description: 'Wall (not a part to cut)' };
    docs.push(part);
    top.components.push(comp(part.id, w));
  }
  for (const a of olds) {
    const doc = asmOf.get(a.id)!;
    if (!doc.components.length && !olds.some((c) => c.parentId === a.id)) continue;
    home(a.parentId && !loops(a) && a.parentId !== a.id ? a.parentId : undefined).components.push(comp(doc.id));
    docs.push(doc);
  }
  docs.push(top);
  project = { ...project, docs };

  notes.push(`${boards.length} part${boards.length === 1 ? '' : 's'}${cuts ? ` with ${cuts} cut${cuts === 1 ? '' : 's'}` : ''} converted. Each one is now a sketch and a Boss-Extrude you can edit.`);
  notes.push('Every part is pinned exactly where it was. To move one, right-click it in the tree and choose Float.');
  const mates = olds.reduce((n, a) => n + (Array.isArray(a.mates) ? a.mates.length : 0), 0);
  if (mates) notes.push(`${mates} mate${mates === 1 ? ' was' : 's were'} not carried over, because mates work differently now. The parts stay where the mates had put them.`);
  if (walls.length) notes.push(walls.length === 1 ? 'The wall is kept as a fixed reference part that stays out of the cut list.' : `${walls.length} walls are kept as fixed reference parts that stay out of the cut list.`);
  if (old.dimensions?.length) notes.push(`${old.dimensions.length} tape-measure dimension${old.dimensions.length === 1 ? ' was' : 's were'} left out. Use Tools > Measure instead.`);
  if (skipped) notes.push(`${skipped} damaged part${skipped === 1 ? ' was' : 's were'} skipped.`);
  return { project, openId: top.id, notes };
}
