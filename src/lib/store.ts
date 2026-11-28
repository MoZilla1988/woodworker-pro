import { useEffect, useReducer } from 'react';
import {
  ORIENTATIONS,
  boardBox,
  isProject,
  newId,
  newProject,
  turnedOrientation,
  type Board,
  type Cut,
  type Project,
} from './model';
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
  | { type: 'addCuts'; id: string; cuts: Cut[] }
  | { type: 'deleteCut'; id: string; cutId: string }
  | { type: 'updateCut'; id: string; cut: Cut }
  /** Replace the boards of an extrude group (after editing it). */
  | { type: 'setGroup'; group: string; boards: Board[] }
  | { type: 'deleteGroup'; group: string }
  | { type: 'update'; id: string; patch: Partial<Board> }
  | { type: 'delete'; id: string }
  | { type: 'duplicate'; id: string }
  | { type: 'turn'; id: string }
  | { type: 'select'; id: string | null }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'load'; project: Project }
  | { type: 'rename'; name: string }
  | { type: 'unit'; unit: UnitSystem };

const HISTORY_LIMIT = 100;
const STORAGE_KEY = 'woodworker-pro:autosave';
const UNIT_KEY = 'woodworker-pro:unit';

function commit(state: AppState, project: Project, selectedId = state.selectedId): AppState {
  return {
    ...state,
    project,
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
    case 'addCuts': {
      const next = boards.map((b) =>
        b.id === action.id ? { ...b, cuts: [...(b.cuts ?? []), ...action.cuts] } : b,
      );
      return commit(state, withBoards(state, next), action.id);
    }
    case 'deleteCut': {
      const next = boards.map((b) =>
        b.id === action.id ? { ...b, cuts: (b.cuts ?? []).filter((c) => c.id !== action.cutId) } : b,
      );
      return commit(state, withBoards(state, next));
    }
    case 'updateCut': {
      const next = boards.map((b) =>
        b.id === action.id ? { ...b, cuts: (b.cuts ?? []).map((c) => (c.id === action.cut.id ? action.cut : c)) } : b,
      );
      return commit(state, withBoards(state, next), action.id);
    }
    case 'setGroup': {
      const byId = new Map(action.boards.map((b) => [b.id, b]));
      const kept = boards
        .filter((b) => b.source?.group !== action.group || byId.has(b.id))
        .map((b) => byId.get(b.id) ?? b);
      const added = action.boards.filter((b) => !boards.some((o) => o.id === b.id));
      return commit(state, withBoards(state, [...kept, ...added]), action.boards[0]?.id ?? null);
    }
    case 'deleteGroup': {
      const next = boards.filter((b) => b.source?.group !== action.group);
      return commit(state, withBoards(state, next), null);
    }
    case 'update': {
      const next = boards.map((b) => (b.id === action.id ? { ...b, ...action.patch } : b));
      return commit(state, withBoards(state, next));
    }
    case 'delete': {
      const next = boards.filter((b) => b.id !== action.id);
      return commit(state, withBoards(state, next), null);
    }
    case 'duplicate': {
      const src = boards.find((b) => b.id === action.id);
      if (!src) return state;
      const copy: Board = {
        ...src,
        id: newId(),
        position: [nextFreeX(boards), src.position[1], src.position[2]],
        cuts: (src.cuts ?? []).map((c) => ({ ...c, id: newId() })),
      };
      // A copy is its own part, not one of the extrude's copies.
      delete copy.source;
      return commit(state, withBoards(state, [...boards, copy]), copy.id);
    }
    case 'turn': {
      const next = boards.map((b) =>
        b.id === action.id ? { ...b, orientation: turnedOrientation(b.orientation) } : b,
      );
      return commit(state, withBoards(state, next));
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
        selectedId: prev.boards.some((b) => b.id === state.selectedId) ? state.selectedId : null,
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
        selectedId: next.boards.some((b) => b.id === state.selectedId) ? state.selectedId : null,
      };
    }
    case 'load':
      return { project: action.project, past: [], future: [], selectedId: null, unit: state.unit };
    case 'rename':
      return commit(state, { ...state.project, name: action.name });
    case 'unit':
      return { ...state, unit: action.unit };
  }
}

function initialState(): AppState {
  let project = newProject();
  let unit: UnitSystem = 'in';
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (isProject(saved)) project = saved;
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
