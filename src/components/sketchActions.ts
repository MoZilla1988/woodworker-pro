// Finishing a sketch: cut it into its board or extrude it into new parts.
// Shared by the sketch panel's buttons and push/pull in the 3D view.

import { newCut, normalizeShape } from '../lib/faces';
import { buildExtrude, extrudeGroup } from '../lib/features';
import type { Board, Project } from '../lib/model';
import type { Action } from '../lib/store';
import type { SketchState } from './Viewport';

type Ctx = {
  project: Project;
  board: Board;
  sketch: SketchState;
  dispatch: (a: Action) => void;
  setSketch: (s: SketchState | null) => void;
};

/** Cut the sketch in (depth in mm, or null for all the way through). */
export function applyCut({ board, sketch, dispatch, setSketch }: Ctx, depth: number | null) {
  if (!sketch.shape || !sketch.face) return;
  const cut = newCut(sketch.face, normalizeShape(sketch.shape), depth, sketch.repeat);
  const edit = sketch.edit;
  if (edit?.kind === 'cut') {
    dispatch({ type: 'updateCut', id: board.id, cut: { ...cut, id: edit.cut.id } });
    setSketch(null);
  } else {
    dispatch({ type: 'addCuts', id: board.id, cuts: [cut] });
    setSketch({ ...sketch, shape: null, repeat: undefined, pull: undefined });
  }
}

/** Extrude the sketch out into new parts, one per copy. */
export function applyExtrude({ project, board, sketch, dispatch, setSketch }: Ctx, distance: number) {
  if (!sketch.shape || !sketch.face) return;
  const spec = { parent: board, face: sketch.face, shape: normalizeShape(sketch.shape), distance, repeat: sketch.repeat };
  const edit = sketch.edit;
  const next = project.boards.length + 1;
  if (edit?.kind === 'extrude') {
    dispatch({ type: 'setGroup', group: edit.group, boards: buildExtrude(spec, next, extrudeGroup(project, edit.group)) });
  } else {
    dispatch({ type: 'addBoards', boards: buildExtrude(spec, next) });
  }
  setSketch(null);
}
