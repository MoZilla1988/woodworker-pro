// The feature tree: sketches, the cuts and extrudes made from them, and
// rebuilding those when a sketch is edited. Also the tree shown in the app.
//
// A sketch is the source of truth. The cut or extrude made from it keeps a
// copy of the face, shape and copies so the geometry code stays simple; every
// change to a sketch goes through saveSketch, which refreshes those copies.

import { cutCopies, cutKind, extrudeToBoard, faceLabel, newCut, normalizeShape } from './faces';
import { newId, type Board, type Cut, type FaceRef, type Project, type Repeat, type Sketch, type SketchShape } from './model';
import { repeatShape } from './pattern';
import { allPlanes, findPlane, isPlane, updatePlane } from './planes';

/**
 * What a sketch can be drawn on: a board, or a reference plane. A plane is a
 * board-shaped block with no thickness, so the same code serves both.
 */
export function findHost(project: Project, id: string | null | undefined): Board | undefined {
  if (!id) return undefined;
  return project.boards.find((b) => b.id === id) ?? findPlane(project, id);
}

export interface ExtrudeSpec {
  parent: Board;
  face: FaceRef;
  shape: SketchShape;
  distance: number;
  repeat?: Repeat;
  sketchId?: string;
}

/**
 * Boards for an extrude, one per copy, each remembering how it was made.
 * When `existing` boards of the same group are given (an edit), they keep their
 * ids, names, materials and cuts, in copy order; extra copies get new names
 * starting at `nextNumber`.
 */
export function buildExtrude(spec: ExtrudeSpec, nextNumber: number, existing: Board[] = []): Board[] {
  const group = existing[0]?.source?.group ?? newId();
  const old = [...existing].sort((a, b) => (a.source?.index ?? 0) - (b.source?.index ?? 0));
  let n = nextNumber;
  // A negative distance (only from a plane) goes out of the plane's other side.
  const face: FaceRef = spec.distance < 0 ? { axis: spec.face.axis, side: spec.face.side === 1 ? 0 : 1 } : spec.face;
  return repeatShape(spec.shape, spec.repeat).map((shape, index) => {
    const prev = old[index];
    const nb = extrudeToBoard(spec.parent, face, shape, Math.abs(spec.distance), prev?.name ?? `Part ${n++}`);
    const repeat = spec.repeat && repeatShape(spec.shape, spec.repeat).length > 1 ? spec.repeat : undefined;
    nb.source = { boardId: spec.parent.id, face: spec.face, shape: spec.shape, distance: spec.distance, group, index };
    if (spec.sketchId) nb.source.sketchId = spec.sketchId;
    if (repeat) nb.source.repeat = repeat;
    if (prev) {
      nb.id = prev.id;
      nb.material = prev.material;
      if (prev.cuts?.length) nb.cuts = prev.cuts;
      if (prev.sketches?.length) nb.sketches = prev.sketches;
    }
    return nb;
  });
}

/** The boards made by one extrude, in copy order. */
export function extrudeGroup(project: Project, group: string): Board[] {
  return project.boards
    .filter((b) => b.source?.group === group)
    .sort((a, b) => a.source!.index - b.source!.index);
}

// ---------------------------------------------------------------------------
// Sketches

/** The next free sketch name, numbered across the whole project. */
export function nextSketchName(project: Project): string {
  let max = 0;
  for (const b of [...project.boards, ...allPlanes(project)]) {
    for (const s of b.sketches ?? []) {
      const m = /^Sketch (\d+)$/.exec(s.name);
      if (m) max = Math.max(max, Number(m[1]));
    }
  }
  return `Sketch ${max + 1}`;
}

export function findSketch(project: Project, boardId: string, sketchId: string): Sketch | undefined {
  return findHost(project, boardId)?.sketches?.find((s) => s.id === sketchId);
}

/** What a sketch has been used for: a cut into its board, or an extrude out of it. */
export interface SketchUses {
  cut?: Cut;
  /** Boards extruded from the sketch, in copy order (empty if none). */
  extruded: Board[];
}

export function sketchUses(project: Project, boardId: string, sketchId: string): SketchUses {
  const board = findHost(project, boardId);
  return {
    cut: board?.cuts?.find((c) => c.sketchId === sketchId),
    extruded: project.boards
      .filter((b) => b.source?.boardId === boardId && b.source.sketchId === sketchId)
      .sort((a, b) => a.source!.index - b.source!.index),
  };
}

/** Change a board, or a plane, that sketches are kept on. */
const withBoard = (project: Project, boardId: string, fn: (b: Board) => Board): Project => {
  if (!project.boards.some((b) => b.id === boardId) && findPlane(project, boardId)) {
    return updatePlane(project, boardId, (p) => ({ ...fn(p), kind: 'plane', ref: p.ref, face: p.face }));
  }
  return { ...project, boards: project.boards.map((b) => (b.id === boardId ? fn(b) : b)) };
};

/** A clean copy of a sketch as it should be stored. */
function cleanSketch(sketch: Sketch): Sketch {
  const s: Sketch = { id: sketch.id, name: sketch.name, face: sketch.face, shape: sketch.shape ? normalizeShape(sketch.shape) : null };
  if (sketch.repeat && sketch.shape && repeatShape(sketch.shape, sketch.repeat).length > 1) s.repeat = sketch.repeat;
  return s;
}

/**
 * Add or replace a sketch on a board, then rebuild whatever was made from it:
 * its cut gets the new face, shape and copies, and its extruded boards are
 * remade at the same distance. A sketch with no shape loses those features.
 */
export function saveSketch(project: Project, boardId: string, sketch: Sketch): Project {
  const clean = cleanSketch(sketch);
  let next = withBoard(project, boardId, (b) => {
    const list = b.sketches ?? [];
    const sketches = list.some((s) => s.id === clean.id) ? list.map((s) => (s.id === clean.id ? clean : s)) : [...list, clean];
    return { ...b, sketches };
  });
  const uses = sketchUses(next, boardId, clean.id);
  if (!clean.shape) return removeUses(next, boardId, clean.id);
  if (uses.cut) {
    next = replaceCut(next, boardId, { ...newCut(clean.face, clean.shape, uses.cut.depth, clean.repeat), id: uses.cut.id, sketchId: clean.id });
  }
  if (uses.extruded.length) {
    const parent = findHost(next, boardId)!;
    const spec: ExtrudeSpec = { parent, face: clean.face, shape: clean.shape, distance: uses.extruded[0].source!.distance, repeat: clean.repeat, sketchId: clean.id };
    next = replaceGroup(next, uses.extruded[0].source!.group, buildExtrude(spec, nextPartNumber(next), uses.extruded));
  }
  return next;
}

/** Save the sketch and cut it into its board (depth in mm, or null for all the way through). */
export function cutSketch(project: Project, boardId: string, sketch: Sketch, depth: number | null): Project {
  const clean = cleanSketch(sketch);
  if (!clean.shape) return project;
  const saved = saveSketch(project, boardId, clean);
  const prev = sketchUses(saved, boardId, clean.id).cut;
  const cut: Cut = { ...newCut(clean.face, clean.shape, depth, clean.repeat), sketchId: clean.id };
  if (prev) return replaceCut(saved, boardId, { ...cut, id: prev.id });
  return withBoard(saved, boardId, (b) => ({ ...b, cuts: [...(b.cuts ?? []), cut] }));
}

/** Save the sketch and extrude it out of its board into new parts, one per copy. */
export function extrudeSketch(project: Project, boardId: string, sketch: Sketch, distance: number): Project {
  const clean = cleanSketch(sketch);
  if (!clean.shape) return project;
  const saved = saveSketch(project, boardId, clean);
  const parent = findHost(saved, boardId);
  if (!parent) return project;
  // Only a plane, which has nothing behind it, can extrude out of its back (a negative distance).
  if (distance < 0 && !isPlane(parent)) return project;
  const prev = sketchUses(saved, boardId, clean.id).extruded;
  const spec: ExtrudeSpec = { parent, face: clean.face, shape: clean.shape, distance, repeat: clean.repeat, sketchId: clean.id };
  const boards = buildExtrude(spec, nextPartNumber(saved), prev);
  if (prev.length) return replaceGroup(saved, prev[0].source!.group, boards);
  return { ...saved, boards: [...saved.boards, ...boards] };
}

/** Remove a sketch along with the cut or parts made from it. */
export function deleteSketch(project: Project, boardId: string, sketchId: string): Project {
  const next = removeUses(project, boardId, sketchId);
  return withBoard(next, boardId, (b) => ({ ...b, sketches: (b.sketches ?? []).filter((s) => s.id !== sketchId) }));
}

/** The ids of the boards an extrude or cut edit should select afterwards. */
export function sketchResultId(project: Project, boardId: string, sketchId: string): string {
  return sketchUses(project, boardId, sketchId).extruded[0]?.id ?? boardId;
}

function removeUses(project: Project, boardId: string, sketchId: string): Project {
  const uses = sketchUses(project, boardId, sketchId);
  let next = project;
  if (uses.cut) next = withBoard(next, boardId, (b) => ({ ...b, cuts: (b.cuts ?? []).filter((c) => c.id !== uses.cut!.id) }));
  if (uses.extruded.length) {
    const group = uses.extruded[0].source!.group;
    next = { ...next, boards: next.boards.filter((b) => b.source?.group !== group) };
  }
  return next;
}

function replaceCut(project: Project, boardId: string, cut: Cut): Project {
  return withBoard(project, boardId, (b) => ({ ...b, cuts: (b.cuts ?? []).map((c) => (c.id === cut.id ? cut : c)) }));
}

/** Replace the boards of an extrude group in place; new copies go at the end. */
export function replaceGroup(project: Project, group: string, boards: Board[]): Project {
  const byId = new Map(boards.map((b) => [b.id, b]));
  const kept = project.boards
    .filter((b) => b.source?.group !== group || byId.has(b.id))
    .map((b) => byId.get(b.id) ?? b);
  const added = boards.filter((b) => !project.boards.some((o) => o.id === b.id));
  return { ...project, boards: [...kept, ...added] };
}

/** "Part N" numbering for new parts: one more than the parts there are. */
export function nextPartNumber(project: Project): number {
  return project.boards.length + 1;
}

/**
 * Give every cut and extrude from before sketches were saved a sketch of its
 * own, so older projects show and edit the same way as new ones. Extrudes whose
 * parent part is gone keep working but have no sketch to edit.
 */
export function upgradeProject(project: Project): Project {
  const parentExists = (b: Board) => project.boards.some((p) => p.id === b.source?.boardId);
  const needs = project.boards.some((b) => (b.cuts ?? []).some((c) => !c.sketchId) || (b.source && !b.source.sketchId && parentExists(b)));
  if (!needs) return project;
  const boards = project.boards.map((b) => ({ ...b, sketches: [...(b.sketches ?? [])] }));
  const byId = new Map(boards.map((b) => [b.id, b]));
  let n = Number(nextSketchName(project).slice('Sketch '.length)) - 1;
  const add = (board: Board, face: FaceRef, shape: SketchShape, repeat?: Repeat): string => {
    const sketch: Sketch = { id: newId(), name: `Sketch ${++n}`, face, shape };
    if (repeat) sketch.repeat = repeat;
    board.sketches!.push(sketch);
    return sketch.id;
  };
  for (const b of boards) {
    if (b.cuts) b.cuts = b.cuts.map((c) => (c.sketchId ? c : { ...c, sketchId: add(b, c.face, c.shape, c.repeat) }));
  }
  const groups = new Map<string, string>();
  for (const b of boards) {
    const src = b.source;
    if (!src || src.sketchId) continue;
    const parent = byId.get(src.boardId);
    if (!parent) continue;
    let sketchId = groups.get(src.group);
    if (!sketchId) {
      sketchId = add(parent, src.face, src.shape, src.repeat);
      groups.set(src.group, sketchId);
    }
    b.source = { ...src, sketchId };
  }
  return { ...project, boards };
}

// ---------------------------------------------------------------------------
// The tree

export type FeatureNode =
  /** The plain board a part starts from. */
  | { kind: 'stock'; boardId: string; label: string }
  /** How an extruded part was made; `sketch` points at the sketch to edit, if it still exists. */
  | { kind: 'made'; boardId: string; label: string; sketch: { boardId: string; sketchId: string } | null }
  /** A sketch on this part, with the cut or extrude made from it as children. */
  | { kind: 'sketch'; boardId: string; sketchId: string; label: string; note: string | null; children: FeatureNode[] }
  | { kind: 'cut'; boardId: string; cutId: string; sketchId: string; label: string }
  /** Parts extruded out of a sketch on this board. */
  | { kind: 'extrude'; boardId: string; sketchId: string; group: string; label: string };

export interface PartNode {
  boardId: string;
  name: string;
  features: FeatureNode[];
}

const KIND_NAMES = { hole: 'Hole', pocket: 'Pocket', cutout: 'Cutout' };

/** A short name for a cut in the tree, e.g. "Hole ×12, 1/4" deep". */
export function cutTitle(b: Board, c: Cut, format?: (mm: number) => string): string {
  const n = cutCopies(c);
  const shaped = c.shape.kind === 'profile' ? 'Shaped ' + KIND_NAMES[cutKind(b, c)].toLowerCase() : KIND_NAMES[cutKind(b, c)];
  const depth = format ? (c.depth === null ? ', through' : `, ${format(c.depth)} deep`) : '';
  return `${shaped}${n > 1 ? ` ×${n}` : ''}${format ? depth : ` (${faceLabel(c.face)})`}`;
}

/** An extrude distance in words; a negative one went out of the back of its plane. */
function distanceText(d: number, format: (mm: number) => string): string {
  return d < 0 ? `${format(-d)} reversed` : format(d);
}

/** Each sketch on a part or plane, with the cut or extrude made from it as children. */
function sketchNodes(project: Project, b: Board, format: (mm: number) => string): FeatureNode[] {
  const plane = isPlane(b);
  return (b.sketches ?? []).map((s): FeatureNode => {
    const uses = sketchUses(project, b.id, s.id);
    const children: FeatureNode[] = [];
    if (uses.cut) children.push({ kind: 'cut', boardId: b.id, cutId: uses.cut.id, sketchId: s.id, label: cutTitle(b, uses.cut, format) });
    if (uses.extruded.length) {
      const made = uses.extruded.map((e) => e.name).join(', ');
      children.push({
        kind: 'extrude',
        boardId: b.id,
        sketchId: s.id,
        group: uses.extruded[0].source!.group,
        label: `${plane ? 'Boss-extrude' : 'Extrude'} ${distanceText(uses.extruded[0].source!.distance, format)} → ${made}`,
      });
    }
    const note = !s.shape ? 'empty' : children.length === 0 ? 'not used yet' : null;
    return { kind: 'sketch', boardId: b.id, sketchId: s.id, label: plane ? s.name : `${s.name} (${faceLabel(s.face)})`, note, children };
  });
}

/** Parts in model order: the board or extrude it starts from, then each sketch with what was made from it. */
export function featureTree(project: Project, format: (mm: number) => string): PartNode[] {
  const sketchName = (boardId: string, sketchId: string | undefined) => (sketchId ? findSketch(project, boardId, sketchId)?.name : undefined);
  return project.boards.map((b) => {
    const src = b.source;
    const host = src ? findHost(project, src.boardId) : undefined;
    const first: FeatureNode = src
      ? {
          kind: 'made',
          boardId: b.id,
          label: host
            ? `Extruded ${distanceText(src.distance, format)} from ${sketchName(src.boardId, src.sketchId) ?? 'a sketch'} on ${host.name}`
            : `Extruded ${distanceText(src.distance, format)} from a deleted part or plane`,
          sketch: src.sketchId && host ? { boardId: src.boardId, sketchId: src.sketchId } : null,
        }
      : { kind: 'stock', boardId: b.id, label: `Board ${format(b.length)} × ${format(b.width)} × ${format(b.thickness)}` };
    return { boardId: b.id, name: b.name, features: [first, ...sketchNodes(project, b, format)] };
  });
}

/** Each plane (Front, Top, Right, then the user's) with the sketches drawn on it. */
export function planeTree(project: Project, format: (mm: number) => string): PartNode[] {
  return allPlanes(project).map((p) => ({ boardId: p.id, name: p.name, features: sketchNodes(project, p, format) }));
}
