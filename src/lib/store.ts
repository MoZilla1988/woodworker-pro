import { useEffect, useReducer } from 'react';
import { cutSketch, deleteSketch, extrudeSketch, saveSketch, sketchResultId, upgradeProject } from './features';
import {
  ORIENTATIONS,
  boardBox,
  isProject,
  newId,
  newProject,
  type Board,
  type FaceRef,
  type Project,
  type Sketch,
} from './model';
import { addDimension, clearDimensions, removeDimension, type Dimension } from './measure';
import {
  addMate,
  addWall,
  createAssembly,
  deleteAssembly,
  deleteMate,
  findAssembly,
  joinForMate,
  deleteWall,
  flipMate,
  moveAssembly,
  setFixed,
  setAssemblyParent,
  newWall,
  pruneMates,
  renameAssembly,
  setPartAssembly,
  solveMates,
  updateMate,
  updateWall,
} from './assembly';
import type { Mate, Plane, PlaneRef, Wall } from './model';
import { addPlane, deletePlane, findPlane, placePlanes, setPlaneOffset, updatePlane } from './planes';
import { copyAssembly, insertAssembly } from './subassembly';
import { pushFace } from './resize';
import { rotateByAngle, rotateTarget, straighten } from './pose';
import type { Quat, Vec3 } from './quat';
import type { UnitSystem } from './units';

export interface AppState {
  project: Project;
  past: Project[];
  future: Project[];
  selectedId: string | null;
  unit: UnitSystem;
}

export type Action =
  | { type: 'add' }
  | { type: 'addBoards'; boards: Board[] }
  /** Keep a sketch (new or edited) on a board; whatever was made from it rebuilds. */
  | { type: 'saveSketch'; id: string; sketch: Sketch }
  /** Keep the sketch and cut it into its board (depth in mm, null = through). Updates an existing cut. */
  | { type: 'cutSketch'; id: string; sketch: Sketch; depth: number | null }
  /** Keep the sketch and extrude it out as new parts. Rebuilds parts already made from it. */
  | { type: 'extrudeSketch'; id: string; sketch: Sketch; distance: number }
  /** Remove a sketch and the cut or parts made from it. */
  | { type: 'deleteSketch'; id: string; sketchId: string }
  | { type: 'deleteCut'; id: string; cutId: string }
  | { type: 'deleteGroup'; group: string }
  /** Keep a tape-measure reading on screen. */
  | { type: 'addDimension'; dimension: Dimension }
  | { type: 'removeDimension'; id: string }
  | { type: 'clearDimensions' }
  | { type: 'update'; id: string; patch: Partial<Board> }
  /** Stand a wall behind the model. */
  | { type: 'addWall' }
  | { type: 'updateWall'; id: string; patch: Partial<Wall> }
  | { type: 'deleteWall'; id: string }
  /** Group parts (and assemblies, as sub-assemblies) into a new assembly and select it. */
  | { type: 'createAssembly'; boardIds: string[]; name?: string; subIds?: string[]; id?: string }
  /** Put an assembly inside another as a sub-assembly, or back to the top level (null). */
  | { type: 'setAssemblyParent'; id: string; parentId: string | null }
  /** Insert a saved assembly or project as one assembly, inside `parentId` if given. */
  | { type: 'insertAssembly'; source: Project; parentId: string | null }
  /** Make a reference plane offset from another plane or from a face of a part. */
  | { type: 'addPlane'; ref: Exclude<PlaneRef, { kind: 'standard' }> }
  | { type: 'setPlaneOffset'; id: string; offset: number }
  | { type: 'updatePlane'; id: string; patch: Partial<Pick<Plane, 'name' | 'material'>> }
  | { type: 'deletePlane'; id: string }
  | { type: 'renameAssembly'; id: string; name: string }
  /** Put a part in an assembly, or take it out (null). */
  | { type: 'setPartAssembly'; boardId: string; assemblyId: string | null }
  | { type: 'deleteAssembly'; id: string; keepParts: boolean }
  /** Shift every part of an assembly by the same amount, mm. */
  | { type: 'moveAssembly'; id: string; delta: [number, number, number] }
  /** Add a mate. Loose parts named in `join` are put in the assembly first, in the same step. */
  | { type: 'addMate'; assemblyId: string; mate: Mate; join?: string[] }
  /** Push one face of a part out (+ mm) or in (-); the opposite face stays put. */
  | { type: 'pushFace'; id: string; face: FaceRef; amount: number }
  | { type: 'updateMate'; assemblyId: string; mateId: string; patch: Partial<Pick<Mate, 'offset' | 'kind'>> }
  | { type: 'deleteMate'; assemblyId: string; mateId: string }
  /** Face to face <-> flush, or flip an edge mate end for end. */
  | { type: 'flipMate'; assemblyId: string; mateId: string }
  /** Fix a part in its assembly, or let it float. */
  | { type: 'setFixed'; id: string; fixed: boolean }
  /** Take back a mate just made: everything goes back to how it was before it was added. */
  | { type: 'cancelMate'; assemblyId: string; mateId: string }
  | { type: 'delete'; id: string }
  | { type: 'duplicate'; id: string }
  /** Turn a part a quarter turn about the vertical. */
  | { type: 'turn'; id: string }
  /** Turn a part, or a whole assembly as one, by a quaternion about a pivot (default: its middle). */
  | { type: 'rotate'; id: string; q: Quat; pivot?: Vec3 }
  /** Turn a part or assembly by some degrees about a world axis (0 = X, 1 = Y, 2 = Z). */
  | { type: 'rotateBy'; id: string; axis: 0 | 1 | 2; degrees: number }
  /** Square a turned part or assembly back up. */
  | { type: 'straighten'; id: string }
  | { type: 'select'; id: string | null }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'load'; project: Project }
  | { type: 'rename'; name: string }
  | { type: 'unit'; unit: UnitSystem };

const HISTORY_LIMIT = 100;
const STORAGE_KEY = 'woodworker-pro:autosave';
const UNIT_KEY = 'woodworker-pro:unit';

/** Keep a change, solving mates so parts held to each other or to a wall stay put. */
function commit(state: AppState, project: Project, selectedId = state.selectedId): AppState {
  return {
    ...state,
    project: placePlanes(solveMates(pruneMates(project))),
    past: [...state.past, state.project].slice(-HISTORY_LIMIT),
    future: [],
    selectedId,
  };
}

function withBoards(state: AppState, boards: Board[]): Project {
  return { ...state.project, boards };
}

/** Place a new board to the right of everything already in the model. */
function nextFreeX(boards: Board[]): number {
  if (boards.length === 0) return 0;
  return Math.max(...boards.map((b) => boardBox(b).max[0])) + 2 * 25.4; // 2" gap
}

export function reducer(state: AppState, action: Action): AppState {
  const boards = state.project.boards;
  switch (action.type) {
    case 'add': {
      const n = boards.length + 1;
      const board: Board = {
        id: newId(),
        name: `Part ${n}`,
        material: '3/4" Plywood',
        length: 24 * 25.4,
        width: 12 * 25.4,
        thickness: 0.75 * 25.4,
        position: [nextFreeX(boards), 0, 0],
        orientation: ORIENTATIONS.flat,
      };
      return commit(state, withBoards(state, [...boards, board]), board.id);
    }
    case 'addBoards':
      if (action.boards.length === 0) return state;
      return commit(state, withBoards(state, [...boards, ...action.boards]), action.boards[0].id);
    case 'saveSketch':
      return commit(state, saveSketch(state.project, action.id, action.sketch), action.id);
    case 'cutSketch':
      return commit(state, cutSketch(state.project, action.id, action.sketch, action.depth), action.id);
    case 'extrudeSketch': {
      const next = extrudeSketch(state.project, action.id, action.sketch, action.distance);
      return commit(state, next, sketchResultId(next, action.id, action.sketch.id));
    }
    case 'deleteSketch':
      return commit(state, deleteSketch(state.project, action.id, action.sketchId), action.id);
    case 'deleteCut': {
      const next = boards.map((b) =>
        b.id === action.id ? { ...b, cuts: (b.cuts ?? []).filter((c) => c.id !== action.cutId) } : b,
      );
      return commit(state, withBoards(state, next));
    }
    case 'deleteGroup': {
      const next = boards.filter((b) => b.source?.group !== action.group);
      return commit(state, withBoards(state, next), null);
    }
    case 'addDimension': {
      const next = addDimension(state.project, action.dimension);
      return next === state.project ? state : commit(state, next);
    }
    case 'removeDimension':
      return commit(state, removeDimension(state.project, action.id));
    case 'clearDimensions':
      return state.project.dimensions ? commit(state, clearDimensions(state.project)) : state;
    case 'update': {
      const next = boards.map((b) => (b.id === action.id ? { ...b, ...action.patch } : b));
      return commit(state, withBoards(state, next));
    }
    case 'delete': {
      const next = boards.filter((b) => b.id !== action.id);
      return commit(state, withBoards(state, next), null);
    }
    case 'addWall': {
      const wall = newWall(state.project);
      return commit(state, addWall(state.project, wall), wall.id);
    }
    case 'updateWall':
      return commit(state, updateWall(state.project, action.id, action.patch));
    case 'deleteWall':
      return commit(state, deleteWall(state.project, action.id), null);
    case 'createAssembly': {
      const r = createAssembly(state.project, action.boardIds, action.name, action.subIds, action.id);
      return commit(state, r.project, r.assembly.id);
    }
    case 'setAssemblyParent': {
      const next = setAssemblyParent(state.project, action.id, action.parentId);
      return next === state.project ? state : commit(state, next);
    }
    case 'insertAssembly': {
      const r = insertAssembly(state.project, action.source, action.parentId);
      return r ? commit(state, r.project, r.assemblyId) : state;
    }
    case 'addPlane': {
      const r = addPlane(state.project, action.ref);
      return commit(state, r.project, r.plane.id);
    }
    case 'setPlaneOffset':
      return commit(state, setPlaneOffset(state.project, action.id, action.offset));
    case 'updatePlane':
      return commit(state, updatePlane(state.project, action.id, (p) => ({ ...p, ...action.patch })));
    case 'deletePlane':
      return commit(state, deletePlane(state.project, action.id), null);
    case 'renameAssembly':
      return commit(state, renameAssembly(state.project, action.id, action.name));
    case 'setPartAssembly':
      return commit(state, setPartAssembly(state.project, action.boardId, action.assemblyId));
    case 'deleteAssembly':
      return commit(state, deleteAssembly(state.project, action.id, action.keepParts), null);
    case 'moveAssembly':
      return commit(state, moveAssembly(state.project, action.id, action.delta));
    case 'addMate': {
      let next = state.project;
      for (const id of action.join ?? []) next = joinForMate(next, action.assemblyId, id);
      return commit(state, addMate(next, action.assemblyId, action.mate), action.assemblyId);
    }
    case 'pushFace': {
      const b = boards.find((x) => x.id === action.id);
      if (!b) return state;
      const nb = pushFace(b, action.face, action.amount);
      if (nb === b) return state;
      return commit(state, withBoards(state, boards.map((x) => (x.id === b.id ? nb : x))));
    }
    case 'updateMate':
      return commit(state, updateMate(state.project, action.assemblyId, action.mateId, action.patch));
    case 'flipMate':
      return commit(state, flipMate(state.project, action.assemblyId, action.mateId));
    case 'cancelMate': {
      const has = (p: Project) => !!p.assemblies?.find((a) => a.id === action.assemblyId)?.mates.some((m) => m.id === action.mateId);
      if (!has(state.project)) return state;
      const before = [...state.past].reverse().find((p) => !has(p));
      return commit(state, before ?? deleteMate(state.project, action.assemblyId, action.mateId));
    }
    case 'setFixed':
      return commit(state, setFixed(state.project, action.id, action.fixed));
    case 'deleteMate':
      return commit(state, deleteMate(state.project, action.assemblyId, action.mateId));
    case 'duplicate': {
      if (findAssembly(state.project, action.id)) {
        const r = copyAssembly(state.project, action.id);
        return r ? commit(state, r.project, r.assemblyId) : state;
      }
      const src = boards.find((b) => b.id === action.id);
      if (!src) return state;
      const copy: Board = {
        ...src,
        id: newId(),
        position: [nextFreeX(boards), src.position[1], src.position[2]],
        cuts: [],
        sketches: [],
      };
      // A copy is its own part, not one of the extrude's copies. Its sketches
      // and cuts are copied with fresh ids, keeping each cut tied to its sketch.
      delete copy.source;
      for (const sk of src.sketches ?? []) {
        const id = newId();
        copy.sketches!.push({ ...sk, id });
        const cut = (src.cuts ?? []).find((c) => c.sketchId === sk.id);
        if (cut) copy.cuts!.push({ ...cut, id: newId(), sketchId: id });
      }
      for (const c of src.cuts ?? []) {
        if (!(src.sketches ?? []).some((sk) => sk.id === c.sketchId)) copy.cuts!.push({ ...c, id: newId() });
      }
      return commit(state, withBoards(state, [...boards, copy]), copy.id);
    }
    case 'turn':
      return commit(state, rotateByAngle(state.project, action.id, 1, 90));
    case 'rotate': {
      const next = rotateTarget(state.project, action.id, action.q, action.pivot);
      return next === state.project ? state : commit(state, next);
    }
    case 'rotateBy': {
      const next = rotateByAngle(state.project, action.id, action.axis, action.degrees);
      return next === state.project ? state : commit(state, next);
    }
    case 'straighten': {
      const next = straighten(state.project, action.id);
      return next === state.project ? state : commit(state, next);
    }
    case 'select':
      return { ...state, selectedId: action.id };
    case 'undo': {
      const prev = state.past.at(-1);
      if (!prev) return state;
      return {
        ...state,
        project: prev,
        past: state.past.slice(0, -1),
        future: [state.project, ...state.future],
        selectedId: hasId(prev, state.selectedId) ? state.selectedId : null,
      };
    }
    case 'redo': {
      const [next, ...rest] = state.future;
      if (!next) return state;
      return {
        ...state,
        project: next,
        past: [...state.past, state.project],
        future: rest,
        selectedId: hasId(next, state.selectedId) ? state.selectedId : null,
      };
    }
    case 'load':
      return { project: upgradeProject(action.project), past: [], future: [], selectedId: null, unit: state.unit };
    case 'rename':
      return commit(state, { ...state.project, name: action.name });
    case 'unit':
      return { ...state, unit: action.unit };
  }
}

/** Whether a selection (a part, a wall or an assembly) still exists in a project. */
export function hasId(project: Project, id: string | null): boolean {
  return (
    !!id &&
    (project.boards.some((b) => b.id === id) ||
      !!project.walls?.some((w) => w.id === id) ||
      !!project.assemblies?.some((a) => a.id === id) ||
      !!findPlane(project, id))
  );
}

function initialState(): AppState {
  let project = newProject();
  let unit: UnitSystem = 'in';
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (isProject(saved)) project = upgradeProject(saved);
    if (localStorage.getItem(UNIT_KEY) === 'mm') unit = 'mm';
  } catch {
    // Storage unavailable or corrupt: start fresh.
  }
  return { project, past: [], future: [], selectedId: null, unit };
}

/** App state with undo/redo and autosave to this browser. */
export function useAppState() {
  const [state, dispatch] = useReducer(reducer, undefined, initialState);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.project));
      localStorage.setItem(UNIT_KEY, state.unit);
    } catch {
      // Ignore: autosave is a convenience.
    }
  }, [state.project, state.unit]);
  return [state, dispatch] as const;
}
