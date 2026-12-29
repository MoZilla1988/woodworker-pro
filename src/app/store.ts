// The app's state: the open project with undo history, which documents are
// open, what is selected, and which command (PropertyManager) is running.

import { useSyncExternalStore } from 'react';
import { assemblyDeps, solveAssembly, type MateStatus } from '../lib/assembly';
import {
  isProject,
  newProject,
  type AssemblyDoc,
  type Doc,
  type Feature,
  type GeoRef,
  type Id,
  type Mate,
  type MateEnd,
  type MateConstraint, type MateType,
  type PartDoc,
  type PlaneRef,
  type Project,
} from '../lib/doc';
import { kernelReady } from '../lib/kernel';
import { normalizeProject } from '../lib/projectFile';
import type { Vec3 } from '../lib/quat';
import type { UnitSystem } from '../lib/units';
import { syncJoints, type JointKind, type JointParams } from '../lib/joinery';
import { getBuiltBase } from './built';

export type Sel =
  | { k: 'feature'; id: Id }
  /** A solid body of the part being worked on (a row in the Solid Bodies folder). */
  | { k: 'body'; index: number }
  /** A face, edge, corner, plane or the origin. `path` is the component path in an assembly ([] in a part). */
  | { k: 'geo'; path: Id[]; ref: GeoRef; at?: Vec3 }
  | { k: 'comp'; path: Id[] }
  | { k: 'mate'; id: Id }
  | { k: 'joint'; id: Id }
  | { k: 'sk'; id: Id }
  | { k: 'view'; id: Id }
  | { k: 'annot'; id: Id }
  | { k: 'ddim'; viewId: Id; id: Id }
  | { k: 'table'; id: Id };

export type SketchTool =
  | 'select'
  | 'line'
  | 'centerline'
  | 'rect'
  | 'centerRect'
  | 'circle'
  | 'arc3'
  | 'tangentArc'
  | 'centerArc'
  | 'ellipse'
  | 'spline'
  | 'slot'
  | 'point'
  | 'dimension'
  | 'trim'
  | 'polygon'
  | 'sketchFillet'
  | 'sketchChamfer';

export type FeatureKind =
  | 'extrude'
  | 'cut'
  | 'revolve'
  | 'revolveCut'
  | 'sweep'
  | 'sweepCut'
  | 'loft'
  | 'loftCut'
  | 'shell'
  | 'fillet'
  | 'chamfer'
  | 'mirror'
  | 'linearPattern'
  | 'circularPattern'
  | 'plane'
  | 'coordSys'
  | 'hole'
  | 'thin'
  | 'sheetMetal'
  | import('./sheetActions').SheetKind
  | import('./moreActions').MoreKind
  | import('./weldActions').WeldKind;

export type Command =
  /** Waiting for a plane or flat face to sketch on. `then` opens a feature when the sketch is closed. */
  | { t: 'sketchPlane'; tool: SketchTool; then?: FeatureKind }
  /** A feature's PropertyManager. `slot` is the selection box that clicks fill. */
  | { t: 'feature'; draft: Feature; isNew: boolean; slot: string }
  | { t: 'mate'; picks: MateEnd[]; type: MateType | null; value: number; aligned: boolean; editing?: Id; opts: MateOpts; /** Width: the faces as they were clicked, in any order, until they sort into `picks`. */ loose?: MateEnd[] }
  | { t: 'insert' }
  /** Joinery: two parts picked, a joint from the library and its sizes. */
  | { t: 'joint'; picks: Id[][]; kind: JointKind; params: JointParams; flip: boolean; editing?: Id }
  | { t: 'move'; collision: boolean; stop: boolean; rotate: boolean }
  | { t: 'explode'; stepId: Id | null }
  /** Edit Appearance: what was picked, the look chosen so far, and the project as it was (put back on Cancel). */
  | { t: 'appearance'; scope: import('../lib/appearance').AppearanceScope; picks: import('../lib/appearance').AppearancePick[]; app: import('../lib/appearance').Appearance | null; before: Project }
  | { t: 'measure'; picks: Extract<Sel, { k: 'geo' }>[] }
  /** Offset Entities. `chain`: offset whole outlines (Select chain). `side`: the spot clicked to say which way, in sketch coordinates. */
  | { t: 'offsetEntities'; distance: number; reverse: boolean; chain: boolean; side?: [number, number] }
  | { t: 'interference'; hits: { a: Id; b: Id; volume: number }[] | null }
  /** Room mode. Wall height, thickness, floor and baseboard; the project as it was is put back on Cancel. */
  | { t: 'roomWalls'; before: Project }
  /** Room mode: a door or window being added or changed. Clicking a wall moves it there. */
  | { t: 'opening'; id: Id; isNew: boolean; before: Project }
  /** Room mode: put the selected piece against a wall, in a corner or on the floor. */
  | { t: 'place'; gap: number; trim: boolean }
  /** Room mode: the gaps around the selected piece, and everything that runs into something. */
  | { t: 'clearance' }
  /** Room mode: saved views of the room. */
  | { t: 'scenes' }
  /** Drawing: placing a new view; the model and orientation are chosen in the PropertyManager. */
  | { t: 'placeView'; kind: 'standard3' | 'model' | 'projected' | 'section' | 'detail' | 'auxiliary'; model: Id | null; orient: string; display: string; parent?: Id; exploded?: boolean }
  | { t: 'drawDim'; kind: 'smart' | 'ordinate'; ref: boolean }
  | { t: 'annotate'; kind: 'note' | 'balloon' | 'stacked' | 'finish' | 'datum' | 'gtol' | 'weld' | 'centerline' | 'centermark' };

export interface SketchSession {
  partId: Id;
  sketchId: Id;
  tool: SketchTool;
  /** The part before the sketch was opened, to put back on Cancel. */
  before: PartDoc;
  /** Feature to open once the sketch is closed (sketch started from the Extrude button). */
  then?: FeatureKind;
  /** Dynamic Mirror: new entities are mirrored about this centerline as they are drawn. */
  mirrorLine?: Id;
  /** Settings of the Polygon, Sketch Fillet and Sketch Chamfer tools (their PropertyManager). */
  opts?: { sides?: number; circumscribed?: boolean; radius?: number; chamfer?: number };
}

export type DisplayMode = 'shadedEdges' | 'shaded' | 'hiddenRemoved' | 'hiddenVisible' | 'wireframe';

export type Dialog = null | 'new' | 'options' | 'designTable' | 'cutList' | 'library' | 'about' | 'shortcuts' | 'sheet' | 'materials' | 'mass' | 'equations' | 'weldCutList' | 'nesting';

export interface AppState {
  /** The body under the pointer in the Solid Bodies folder, lit up in the 3D view. */
  bodyHover?: number | null;
  project: Project;
  past: Project[];
  future: Project[];
  unit: UnitSystem;
  open: Id[];
  active: Id | null;
  sel: Sel[];
  cmd: Command | null;
  sketch: SketchSession | null;
  leftTab: 'tree' | 'pm' | 'config';
  display: DisplayMode;
  section: boolean;
  showPlanes: boolean;
  showSketches: boolean;
  dialog: Dialog;
  kernel: 'loading' | 'ready' | 'error';
  mateStatus: Record<Id, Record<Id, MateStatus>>;
  /** Editing a part in the context of this assembly (top-down design). */
  context: { asmId: Id; path: Id[]; partId: Id } | null;
  toast: string | null;
  /** Bumped on every change, for effects that only need to know something changed. */
  tick: number;
  /** Selection filter: only pick this kind of thing (null = everything). */
  filter: 'face' | 'edge' | 'vertex' | null;
  /** Exploded view animation position 0..1 for the active assembly. */
  explodeT: number;
  /** CommandManager tab. */
  tab: string;
  /** Room mode: walking around at eye level (a perspective view) instead of the usual parallel view. */
  walk: boolean;
}

const STORAGE_KEY = 'woodworker-pro:v2';
const UNIT_KEY = 'woodworker-pro:unit';
const OVERFLOW_KEY = 'woodworker-pro:v2-overflow';

/** The project no longer fits in the quick autosave: its newest copy is the one in the browser's project list. */
export function autosaveOverflowed(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(OVERFLOW_KEY) === '1';
  } catch {
    return false;
  }
}
const HISTORY = 80;

function loadSaved(): { project: Project; open: Id[]; active: Id | null } {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    if (raw) {
      const data = JSON.parse(raw);
      if (isProject(data.project)) {
        // The same tidy-up a project file gets when it is opened, so an autosave from an older version cannot trip the screen up.
        const project = normalizeProject(data.project as unknown as Record<string, unknown>);
        const ids = new Set(project.docs.map((d: Doc) => d.id));
        const open = (data.open as Id[] | undefined)?.filter((id) => ids.has(id)) ?? [];
        return { project, open, active: open.includes(data.active) ? data.active : (open[0] ?? null) };
      }
    }
  } catch {
    // ignore a broken autosave
  }
  return { project: newProject(), open: [], active: null };
}

function loadUnit(): UnitSystem {
  try {
    const u = typeof localStorage !== 'undefined' ? localStorage.getItem(UNIT_KEY) : null;
    if (u === 'in' || u === 'mm') return u;
  } catch {
    // ignore
  }
  return 'mm';
}

const saved = loadSaved();

let state: AppState = {
  ...saved,
  past: [],
  future: [],
  unit: loadUnit(),
  sel: [],
  cmd: null,
  sketch: null,
  leftTab: 'tree',
  display: 'shadedEdges',
  section: false,
  showPlanes: false,
  showSketches: true,
  dialog: saved.project.docs.length ? null : 'new',
  kernel: 'loading',
  mateStatus: {},
  context: null,
  toast: null,
  tick: 0,
  filter: null,
  explodeT: 0,
  tab: 'Features',
  walk: false,
};

const listeners = new Set<() => void>();

export const getState = (): AppState => state;

/** Be told after every change (for code outside React, like the project file keeper). Returns a function that stops it. */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function autosave(): void {
  if (typeof localStorage === 'undefined') return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ project: state.project, open: state.open, active: state.active }));
      localStorage.setItem(UNIT_KEY, state.unit);
      if (autosaveOverflowed()) localStorage.removeItem(OVERFLOW_KEY);
    } catch {
      // Storage full (a big project) or blocked. An older copy left here would come back after a reload
      // and then overwrite the newer one in the browser's project list, so take it away and leave a note
      // to load from that list instead. The Save button still works.
      try {
        localStorage.removeItem(STORAGE_KEY);
        localStorage.setItem(OVERFLOW_KEY, '1');
      } catch {
        // storage blocked altogether
      }
    }
  }, 300);
}

export function setState(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)): void {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p, tick: state.tick + 1 };
  if (p.project || p.open || p.active !== undefined || p.unit) autosave();
  listeners.forEach((l) => l());
}

export function useApp<T>(selector: (s: AppState) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => selector(state),
  );
}

// ---------------------------------------------------------------- project changes

/**
 * Re-solve the mates of every assembly (sub-assemblies first), once the kernel is there, then bring the
 * woodworking joints up to date. Mates are solved on the parts without their joints, so a tenon never moves its rail.
 */
let solveDriver: Id | null = null;
/** While a component is dragged it leads: the components mated to it follow, instead of it snapping back. */
export function setSolveDriver(id: Id | null): void {
  solveDriver = id;
}

/** The numbers and choices of the Advanced and Mechanical mates, kept while the Mate PropertyManager is open. */
export interface MateOpts {
  /** Limit Distance (mm). */
  minD: number;
  maxD: number;
  /** Limit Angle (degrees). */
  minA: number;
  maxA: number;
  /** Width and Slot. Missing = the mate's usual (Width: centered, Slot: free). */
  constraint?: MateConstraint;
  /** Width / Slot "Dimension" (mm) and "Percent". */
  amount: number;
  percent: number;
  /** Profile Center offset (mm). */
  offset: number;
  /** Gear and Linear Coupler. Missing = taken from the picked round faces. */
  ratio?: [number, number];
  reverse: boolean;
  /** Screw: distance per revolution (mm). */
  pitch: number;
  /** Rack Pinion: pinion pitch diameter (mm). Missing = the picked round face. */
  pitchDia?: number;
}
export const DEFAULT_MATE_OPTS: MateOpts = { minD: 0, maxD: 50, minA: 0, maxA: 90, amount: 10, percent: 50, offset: 0, reverse: false, pitch: 2 };

/**
 * What was worked out for an assembly last time, and the documents it was worked out from. Documents are
 * never changed in place, so "the same objects as last time" means nothing it depends on has changed and
 * the work can be skipped: editing one part no longer re-solves every assembly in the project.
 */
const solvedFor = new WeakMap<AssemblyDoc, { deps: Doc[]; status: Record<Id, MateStatus> }>();
let jointsFor: Doc[] | null = null;
const sameDocs = (a: Doc[], b: Doc[]) => a.length === b.length && a.every((d, i) => d === b[i]);

export function solveAll(project: Project, joints = true): { project: Project; status: Record<Id, Record<Id, MateStatus>> } {
  const status: Record<Id, Record<Id, MateStatus>> = {};
  if (!kernelReady()) return { project, status: state.mateStatus };
  let cur = project;
  const done = new Set<Id>();
  const visit = (asm: AssemblyDoc, depth: number) => {
    if (done.has(asm.id) || depth > 12) return;
    done.add(asm.id);
    for (const c of asm.components) {
      const d = cur.docs.find((x) => x.id === c.ref);
      if (d?.kind === 'assembly') visit(d, depth + 1);
    }
    const fresh = cur.docs.find((x) => x.id === asm.id) as AssemblyDoc;
    const deps = assemblyDeps(cur, fresh);
    const known = solveDriver ? undefined : solvedFor.get(fresh);
    if (known && sameDocs(known.deps, deps)) {
      status[asm.id] = known.status;
      return;
    }
    const out = solveAssembly(cur, fresh, getBuiltBase, solveDriver ?? undefined);
    status[asm.id] = out.status;
    let result = fresh;
    if (out.components !== fresh.components && out.components.some((c, i) => c !== fresh.components[i])) {
      result = { ...fresh, components: out.components };
      cur = { ...cur, docs: cur.docs.map((d) => (d.id === asm.id ? result : d)) };
    }
    if (!solveDriver) solvedFor.set(result, { deps: assemblyDeps(cur, result), status: out.status });
  };
  for (const d of project.docs) if (d.kind === 'assembly') visit(d, 0);
  if (joints) {
    try {
      // The joints only need looking at again when an assembly that has some, or a part in it, changed.
      const involved = () => [...new Set(cur.docs.flatMap((d) => (d.kind === 'assembly' && d.joints?.length ? assemblyDeps(cur, d) : [])))];
      const before = involved();
      if (!jointsFor || !sameDocs(jointsFor, before)) {
        cur = syncJoints(cur, getBuiltBase);
        jointsFor = involved();
      }
    } catch (err) {
      jointsFor = null;
      console.error('joints could not be updated', err);
    }
  }
  return { project: cur, status };
}

/** Change the project, remembering the old one for Undo. */
export function commit(project: Project, extra: Partial<AppState> = {}): void {
  if (project === state.project) {
    if (Object.keys(extra).length) setState(extra);
    return;
  }
  const solved = solveAll(project);
  setState({
    project: solved.project,
    mateStatus: solved.status,
    past: [...state.past.slice(-HISTORY + 1), state.project],
    future: [],
    ...extra,
  });
}

/** Change the project without an undo step (while dragging); finish with `commitFrom`. */
export function transient(project: Project, solve = false): void {
  if (solve) {
    // Joints wait for the end of the drag (commitFrom): recutting them on every mouse move would be slow.
    const solved = solveAll(project, false);
    setState({ project: solved.project, mateStatus: solved.status });
  } else setState({ project });
}

/** Make everything since `before` one undo step. */
export function commitFrom(before: Project): void {
  if (before === state.project) return;
  const solved = solveAll(state.project);
  setState({ project: solved.project, mateStatus: solved.status, past: [...state.past.slice(-HISTORY + 1), before], future: [] });
}

export function replaceDoc(project: Project, doc: Doc): Project {
  return { ...project, docs: project.docs.map((d) => (d.id === doc.id ? doc : d)) };
}

export function commitDoc(doc: Doc, extra: Partial<AppState> = {}): void {
  commit(replaceDoc(state.project, doc), extra);
}

/** Commands that only show things (no half-made change), so Undo and Redo keep working while they are open. */
const PASSIVE = new Set<Command['t']>(['place', 'clearance', 'scenes']);
/** Is a command in the way of Undo and Redo? */
export const blocksUndo = (cmd: Command | null): boolean => !!cmd && !PASSIVE.has(cmd.t);

export function undo(): void {
  if (!state.past.length || state.sketch || (state.cmd && !PASSIVE.has(state.cmd.t))) return;
  const prev = state.past[state.past.length - 1];
  const ids = new Set(prev.docs.map((d) => d.id));
  const open = state.open.filter((id) => ids.has(id));
  const solved = solveAll(prev);
  setState({
    project: solved.project,
    mateStatus: solved.status,
    past: state.past.slice(0, -1),
    future: [state.project, ...state.future],
    sel: [],
    open,
    active: open.includes(state.active ?? '') ? state.active : (open[0] ?? null),
  });
}

export function redo(): void {
  if (!state.future.length || state.sketch || (state.cmd && !PASSIVE.has(state.cmd.t))) return;
  const next = state.future[0];
  const solved = solveAll(next);
  setState({ project: solved.project, mateStatus: solved.status, past: [...state.past, state.project], future: state.future.slice(1), sel: [] });
}

export function loadProject(project: Project): void {
  const first = project.docs.find((d) => d.kind === 'assembly') ?? project.docs[0];
  const solved = solveAll(project);
  setState({
    project: solved.project,
    mateStatus: solved.status,
    past: [],
    future: [],
    sel: [],
    cmd: null,
    sketch: null,
    context: null,
    open: first ? [first.id] : [],
    active: first?.id ?? null,
    dialog: first ? null : 'new',
    leftTab: 'tree',
    tab: first?.kind === 'assembly' ? (first.room ? 'Room' : 'Assembly') : first?.kind === 'drawing' ? 'Drawing' : 'Features',
    walk: false,
  });
}

let abandonHook: (() => void) | null = null;
/** Say how an open command is cancelled (set once by the command code, which this file cannot import). */
export function onAbandonCommand(fn: () => void): void {
  abandonHook = fn;
}
/**
 * Cancel the open command properly before leaving the document it belongs to. Just clearing it would
 * leave its half-made work behind: a draft mate with no undo step, a selection filter stuck on faces,
 * a previewed appearance.
 */
export function abandonCommand(): void {
  if (state.cmd) abandonHook?.();
}

export const activeDoc = (s: AppState = state): Doc | null => s.project.docs.find((d) => d.id === s.active) ?? null;

/** The part being worked on: the active part, or the part being edited inside an assembly. */
export function workPart(s: AppState = state): PartDoc | null {
  const id = s.context?.partId ?? s.active;
  const d = s.project.docs.find((x) => x.id === id);
  return d?.kind === 'part' ? d : null;
}

export function toast(text: string): void {
  setState({ toast: text });
  setTimeout(() => {
    if (state.toast === text) setState({ toast: null });
  }, 4000);
}

export const samePath = (a: Id[], b: Id[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function sameSel(a: Sel, b: Sel): boolean {
  if (a.k !== b.k) return false;
  if (a.k === 'geo' && b.k === 'geo') return samePath(a.path, b.path) && JSON.stringify(a.ref) === JSON.stringify(b.ref);
  if (a.k === 'comp' && b.k === 'comp') return samePath(a.path, b.path);
  if (a.k === 'body' && b.k === 'body') return a.index === b.index;
  return (a as { id: Id }).id === (b as { id: Id }).id;
}

/** Click selection: plain click replaces, Ctrl/Cmd/Shift click adds or removes. */
export function select(sel: Sel | null, additive = false): void {
  if (!sel) {
    if (!additive) setState({ sel: [] });
    return;
  }
  if (!additive) {
    setState({ sel: [sel] });
    return;
  }
  const has = state.sel.some((s) => sameSel(s, sel));
  setState({ sel: has ? state.sel.filter((s) => !sameSel(s, sel)) : [...state.sel, sel] });
}

export type { Mate, PlaneRef };
