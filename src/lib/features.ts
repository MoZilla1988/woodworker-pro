// The feature tree: each part's history (how it was made, then its cuts), and
// rebuilding an extrude when its sketch or distance is edited.

import { cutCopies, cutKind, extrudeToBoard, faceLabel } from './faces';
import { newId, type Board, type Cut, type FaceRef, type Project, type Repeat, type SketchShape } from './model';
import { repeatShape } from './pattern';

export interface ExtrudeSpec {
  parent: Board;
  face: FaceRef;
  shape: SketchShape;
  distance: number;
  repeat?: Repeat;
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
  return repeatShape(spec.shape, spec.repeat).map((shape, index) => {
    const prev = old[index];
    const nb = extrudeToBoard(spec.parent, spec.face, shape, spec.distance, prev?.name ?? `Part ${n++}`);
    const repeat = spec.repeat && repeatShape(spec.shape, spec.repeat).length > 1 ? spec.repeat : undefined;
    nb.source = { boardId: spec.parent.id, face: spec.face, shape: spec.shape, distance: spec.distance, group, index };
    if (repeat) nb.source.repeat = repeat;
    if (prev) {
      nb.id = prev.id;
      nb.material = prev.material;
      if (prev.cuts?.length) nb.cuts = prev.cuts;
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

export type FeatureNode =
  | { kind: 'stock'; boardId: string; label: string }
  | { kind: 'extrude'; boardId: string; group: string; label: string; parentMissing: boolean }
  | { kind: 'cut'; boardId: string; cutId: string; label: string };

export interface PartNode {
  boardId: string;
  name: string;
  features: FeatureNode[];
}

const KIND_NAMES = { hole: 'Hole', pocket: 'Pocket', cutout: 'Cutout' };

/** A short name for a cut in the tree, e.g. "Hole ×12 (Top face)". */
export function cutTitle(b: Board, c: Cut): string {
  const n = cutCopies(c);
  const shaped = c.shape.kind === 'profile' ? 'Shaped ' + KIND_NAMES[cutKind(b, c)].toLowerCase() : KIND_NAMES[cutKind(b, c)];
  return `${shaped}${n > 1 ? ` ×${n}` : ''} (${faceLabel(c.face)})`;
}

/** Parts in model order, each with how it was made and then its cuts, oldest first. */
export function featureTree(project: Project, format: (mm: number) => string): PartNode[] {
  const names = new Map(project.boards.map((b) => [b.id, b.name]));
  return project.boards.map((b) => {
    const first: FeatureNode = b.source
      ? {
          kind: 'extrude',
          boardId: b.id,
          group: b.source.group,
          label: `Extrude ${format(b.source.distance)} from ${names.get(b.source.boardId) ?? 'a deleted part'}`,
          parentMissing: !names.has(b.source.boardId),
        }
      : { kind: 'stock', boardId: b.id, label: `Board ${format(b.length)} × ${format(b.width)} × ${format(b.thickness)}` };
    return {
      boardId: b.id,
      name: b.name,
      features: [first, ...(b.cuts ?? []).map((c): FeatureNode => ({ kind: 'cut', boardId: b.id, cutId: c.id, label: cutTitle(b, c) }))],
    };
  });
}
