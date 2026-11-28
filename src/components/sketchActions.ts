// Finishing a sketch: keep it, cut it into its board, or extrude it into new
// parts. Shared by the sketch panel's buttons and push/pull in the 3D view.

import { normalizeShape } from '../lib/faces';
import { cutSketch, nextSketchName, sketchUses, type SketchUses } from '../lib/features';
import { newId, type Board, type Project, type Sketch } from '../lib/model';
import type { Action } from '../lib/store';
import type { SketchState } from './Viewport';

type Ctx = {
  project: Project;
  board: Board;
  sketch: SketchState;
  dispatch: (a: Action) => void;
  setSketch: (s: SketchState | null) => void;
};

/** The sketch being drawn, as it would be stored on the board. */
export function toSketch(sketch: SketchState): Sketch {
  const s: Sketch = { id: sketch.sketchId!, name: sketch.name!, face: sketch.face!, shape: sketch.shape ? normalizeShape(sketch.shape) : null };
  if (sketch.repeat) s.repeat = sketch.repeat;
  return s;
}

/** True once the sketch on screen has been kept in the model (it is being edited). */
export function isSaved(board: Board, sketch: SketchState): boolean {
  return !!sketch.sketchId && (board.sketches ?? []).some((s) => s.id === sketch.sketchId);
}

/** The cut or parts already made from the sketch on screen. */
export function usesOf(project: Project, sketch: SketchState): SketchUses {
  if (!sketch.boardId || !sketch.sketchId) return { extruded: [] };
  return sketchUses(project, sketch.boardId, sketch.sketchId);
}

/** A fresh, unsaved sketch on a face, ready to draw on. */
export function freshSketch(project: Project, boardId: string, face: Sketch['face'], tool: SketchState['tool']): SketchState {
  return { boardId, face, tool, shape: null, sketchId: newId(), name: nextSketchName(project) };
}

/** Keep the sketch as it is, without cutting or extruding, and leave sketch mode. */
export function applyDone({ board, sketch, dispatch, setSketch }: Ctx) {
  if (!sketch.shape || !sketch.face) return;
  dispatch({ type: 'saveSketch', id: board.id, sketch: toSketch(sketch) });
  setSketch(null);
}

/** Cut the sketch in (depth in mm, or null for all the way through). */
export function applyCut({ project, board, sketch, dispatch, setSketch }: Ctx, depth: number | null) {
  if (!sketch.shape || !sketch.face) return;
  const saved = toSketch(sketch);
  dispatch({ type: 'cutSketch', id: board.id, sketch: saved, depth });
  if (isSaved(board, sketch)) {
    setSketch(null);
  } else {
    // A new cut: stay on the face, ready for the next sketch.
    const after = cutSketch(project, board.id, saved, depth);
    setSketch(freshSketch(after, board.id, sketch.face, sketch.tool));
  }
}

/** Extrude the sketch out into new parts, one per copy. */
export function applyExtrude({ board, sketch, dispatch, setSketch }: Ctx, distance: number) {
  if (!sketch.shape || !sketch.face) return;
  dispatch({ type: 'extrudeSketch', id: board.id, sketch: toSketch(sketch), distance });
  setSketch(null);
}
