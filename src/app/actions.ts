// What the buttons and menus do: documents, sketches, features.
import { copyPartAppearance } from '../lib/appearance';

import { featureNameProblem, renameFeature as renameFeatureIn } from '../lib/doc';
import {
  featureName,
  findDoc,
  newAssembly,
  newDrawing,
  newId,
  newPart,
  sketchesOf,
  type Doc,
  type Feature,
  type Id,
  type PartDoc,
  type PlaneRef,
  type SheetSize,
  type SketchFeature,
} from '../lib/doc';
import { emptySketch } from '../lib/sketch/edit';
import { solveSketch } from '../lib/sketch/solver';
import { getBuilt } from './built';
import { deleteJointOfFeature } from './joineryActions';
import { finishWeldFeature, weldDraft, WELD_KINDS, WELD_SLOT, type WeldKind } from './weldActions';
import { editDraft, finishSheetFeature, isFlattened, isSheetPart, sheetDraft, sheetFeature, SHEET_KINDS, SHEET_SLOT, SHEET_STARTERS, SKETCH_SHEET, type SheetKind } from './sheetActions';
import { MORE_KINDS, MORE_SLOT, moreDraft, moreStartSlot, SKETCH_MORE, type MoreKind } from './moreActions';
import { abandonCommand, activeDoc, commit, commitDoc, getState, replaceDoc, setState, toast, workPart, type FeatureKind, type Sel, type SketchTool } from './store';

// ---------------------------------------------------------------- documents

export const tabFor = (doc: Doc | null | undefined): string => (doc?.kind === 'assembly' ? (doc.room ? 'Room' : 'Assembly') : doc?.kind === 'drawing' ? 'Drawing' : 'Features');

export function createDoc(kind: Doc['kind'], size?: SheetSize): Doc {
  abandonCommand();
  const s = getState();
  const doc: Doc = kind === 'part' ? newPart(s.project) : kind === 'assembly' ? newAssembly(s.project) : newDrawing(s.project, size);
  commit(
    { ...s.project, docs: [...s.project.docs, doc] },
    { open: [...s.open, doc.id], active: doc.id, sel: [], cmd: kind === 'assembly' ? { t: 'insert' } : null, sketch: null, context: null, dialog: null, leftTab: kind === 'assembly' ? 'pm' : 'tree', tab: tabFor(doc) },
  );
  return doc;
}

export function openDoc(id: Id): void {
  if (!findDoc(getState().project, id)) return;
  abandonCommand();
  if (getState().sketch) exitSketch(true);
  const s = getState();
  const doc = findDoc(s.project, id);
  setState({ open: s.open.includes(id) ? s.open : [...s.open, id], active: id, sel: [], cmd: null, context: null, leftTab: 'tree', tab: tabFor(doc), explodeT: 0, walk: false });
}

export function closeDoc(id: Id): void {
  abandonCommand();
  if (getState().sketch) exitSketch(true);
  const s = getState();
  const open = s.open.filter((x) => x !== id);
  const active = s.active === id ? (open[open.length - 1] ?? null) : s.active;
  setState({ open, active, sel: [], cmd: null, context: null, tab: tabFor(findDoc(s.project, active)), walk: false });
}

/** Documents that use this one (assemblies that hold it, drawings that show it). */
export function usersOf(id: Id): Doc[] {
  return getState().project.docs.filter((d) =>
    d.kind === 'assembly' ? d.components.some((c) => c.ref === id) : d.kind === 'drawing' ? d.sheets.some((sh) => sh.views.some((v) => v.model === id) || sh.tables.some((t) => t.model === id)) : false,
  );
}

export function deleteDoc(id: Id): void {
  const users = usersOf(id);
  if (users.length) {
    toast(`It is used in ${users.map((u) => u.name).join(', ')}. Remove it there first.`);
    return;
  }
  abandonCommand();
  if (getState().sketch) exitSketch(true);
  const s = getState();
  const open = s.open.filter((x) => x !== id);
  commit({ ...s.project, docs: s.project.docs.filter((d) => d.id !== id) }, { open, active: s.active === id ? (open[0] ?? null) : s.active, sel: [], cmd: null });
}

export function renameDoc(id: Id, name: string): void {
  const s = getState();
  const doc = findDoc(s.project, id);
  const clean = name.trim();
  if (!doc || !clean || clean === doc.name) return;
  if (s.project.docs.some((d) => d.id !== id && d.name === clean)) {
    toast(`There is already a document called ${clean}.`);
    return;
  }
  // Everything that refers to it does so by id, so assemblies and drawings follow the new name.
  commitDoc({ ...doc, name: clean });
}

export function duplicateDoc(id: Id): void {
  const s = getState();
  const doc = findDoc(s.project, id);
  if (!doc) return;
  let name = `Copy of ${doc.name}`;
  for (let n = 2; s.project.docs.some((d) => d.name === name); n++) name = `Copy of ${doc.name} (${n})`;
  const copy = { ...structuredClone(doc), id: newId(doc.kind[0]), name } as Doc;
  commit(copyPartAppearance({ ...s.project, docs: [...s.project.docs, copy] }, doc.id, copy.id), { open: [...s.open, copy.id], active: copy.id, tab: tabFor(copy) });
}

// ---------------------------------------------------------------- parts: features

const partOf = (): PartDoc | null => workPart();

export function updatePart(part: PartDoc, extra: Parameters<typeof commitDoc>[1] = {}): void {
  commitDoc(part, extra);
}

/** Put a new feature where the rollback bar is (or at the end). */
export function insertFeature(part: PartDoc, f: Feature): PartDoc {
  let at = part.rollback ?? part.features.length;
  // The Flat-Pattern always stays last, like SolidWorks.
  if (at === part.features.length && part.features[at - 1]?.type === 'flatPattern' && f.type !== 'flatPattern') at -= 1;
  const features = [...part.features.slice(0, at), f, ...part.features.slice(at)];
  return { ...part, features, ...(part.rollback !== undefined ? { rollback: at + 1 } : {}) };
}

export const featureOf = (part: PartDoc | null, id: Id | null | undefined): Feature | undefined => part?.features.find((f) => f.id === id);

/** The feature that uses a sketch, if any (the sketch shows nested under it). */
export const ownerOfSketch = (part: PartDoc, sketchId: Id): Feature | undefined => part.features.find((f) => sketchesOf(f).includes(sketchId));

export function deleteFeature(id: Id): void {
  const part = partOf();
  const f = featureOf(part, id);
  if (!part || !f) return;
  if (f.type === 'joint') {
    deleteJointOfFeature(f);
    return;
  }
  const gone = new Set<Id>([id]);
  if (f.type === 'sketch') {
    const owner = ownerOfSketch(part, id);
    if (owner) {
      toast(`${f.name} is used by ${owner.name}. Delete ${owner.name} first.`);
      return;
    }
  } else {
    // A feature takes the sketches only it uses with it.
    for (const sid of sketchesOf(f)) if (!part.features.some((o) => o.id !== id && sketchesOf(o).includes(sid))) gone.add(sid);
  }
  // Patterns and mirrors of it go too.
  for (const o of part.features) if ((o.type === 'mirror' || o.type === 'linearPattern' || o.type === 'circularPattern') && o.featureIds.includes(id) && o.featureIds.length === 1) gone.add(o.id);
  const features = part.features
    .filter((x) => !gone.has(x.id))
    .map((x) => (x.type === 'mirror' || x.type === 'linearPattern' || x.type === 'circularPattern' ? { ...x, featureIds: x.featureIds.filter((i) => !gone.has(i)) } : x));
  const before = part.features.slice(0, part.rollback ?? part.features.length).filter((x) => gone.has(x.id)).length;
  updatePart({ ...part, features, ...(part.rollback !== undefined ? { rollback: part.rollback - before } : {}) }, { sel: [] });
}

export function patchFeature(id: Id, patch: Partial<Feature>): void {
  const part = partOf();
  if (!part) return;
  updatePart({ ...part, features: part.features.map((f) => (f.id === id ? ({ ...f, ...patch } as Feature) : f)) });
}

/** Rename a feature, taking its dimension names ("D1@Sketch1") along in configurations, equations and drawings. */
export function renameFeature(id: Id, name: string): void {
  const part = partOf();
  if (!part) return;
  const problem = featureNameProblem(part, id, name);
  if (problem) {
    toast(problem);
    return;
  }
  commit(renameFeatureIn(getState().project, part.id, id, name));
}

export function toggleSuppress(id: Id): void {
  const part = partOf();
  const f = featureOf(part, id);
  if (!part || !f) return;
  const cfg = part.configs.find((c) => c.id === part.activeConfig) ?? part.configs[0];
  const now = cfg.suppressed[id] ?? !!f.suppressed;
  // In a non-default configuration, suppression belongs to that configuration only.
  if (cfg !== part.configs[0]) updatePart({ ...part, configs: part.configs.map((c) => (c.id === cfg.id ? { ...c, suppressed: { ...c.suppressed, [id]: !now } } : c)) });
  else patchFeature(id, { suppressed: !now });
}

export function setRollback(index: number | undefined): void {
  const part = partOf();
  if (!part) return;
  const rb = index === undefined || index >= part.features.length ? undefined : Math.max(0, index);
  const next = { ...part };
  if (rb === undefined) delete next.rollback;
  else next.rollback = rb;
  updatePart(next);
}

/** Drag a feature to a new place in the tree. Refused when it would land before something it needs. */
export function moveFeature(id: Id, toIndex: number): void {
  const part = partOf();
  if (!part) return;
  const from = part.features.findIndex((f) => f.id === id);
  if (from < 0) return;
  const list = [...part.features];
  const [f] = list.splice(from, 1);
  list.splice(toIndex > from ? toIndex - 1 : toIndex, 0, f);
  const moved = { ...part, features: list };
  const built = getBuilt(moved);
  if (built && Object.keys(built.errors).length > Object.keys(getBuilt(part)?.errors ?? {}).length) {
    toast('That feature cannot go there: it depends on something that comes later.');
    return;
  }
  updatePart(moved);
}

// ---------------------------------------------------------------- sketching

/** Start a sketch tool: enters the open sketch, or asks for a plane first. */
export function sketchTool(tool: SketchTool): void {
  const s = getState();
  if (s.sketch) {
    setState({ sketch: { ...s.sketch, tool }, cmd: null });
    return;
  }
  const part = partOf();
  if (!part) return;
  // With a plane or a flat face already selected, sketch straight on it.
  const picked = planeFromSelection(s.sel);
  if (picked) startSketch(picked, tool);
  else setState({ cmd: { t: 'sketchPlane', tool }, leftTab: 'pm', sel: [], showPlanes: true });
}

export function planeFromSelection(sel: Sel[]): PlaneRef | null {
  const g = sel.length === 1 && sel[0].k === 'geo' && sel[0].path.length === 0 ? sel[0] : null;
  if (!g) {
    const f = sel.length === 1 && sel[0].k === 'feature' ? featureOf(partOf(), sel[0].id) : null;
    return f?.type === 'plane' ? { kind: 'plane', featureId: f.id } : null;
  }
  if (g.ref.t === 'plane') return g.ref.plane;
  if (g.ref.t === 'face' && g.ref.sig.kind === 'plane') return { kind: 'face', sig: g.ref.sig };
  return null;
}

export function startSketch(plane: PlaneRef, tool: SketchTool = 'select', then?: FeatureKind): void {
  const part = partOf();
  if (!part) return;
  const sk = emptySketch(newId('f'), featureName(part, 'sketch'), plane);
  const next = insertFeature(part, sk);
  const s = getState();
  setState({
    project: replaceDoc(s.project, next),
    sketch: { partId: part.id, sketchId: sk.id, tool, before: part, then },
    cmd: null,
    sel: [],
    leftTab: 'tree',
    tab: 'Sketch',
    showPlanes: false,
  });
  viewBus.emit({ t: 'normalTo', plane });
}

export function editSketch(id: Id): void {
  const part = partOf();
  const f = featureOf(part, id);
  if (!part || f?.type !== 'sketch') return;
  skHistory.id = null; // a fresh session: nothing to undo yet
  setState({ sketch: { partId: part.id, sketchId: id, tool: 'select', before: part }, cmd: null, sel: [], tab: 'Sketch' });
}

export const currentSketch = (): SketchFeature | null => {
  const s = getState();
  if (!s.sketch) return null;
  const part = findDoc(s.project, s.sketch.partId);
  const f = part?.kind === 'part' ? part.features.find((x) => x.id === s.sketch!.sketchId) : null;
  return f?.type === 'sketch' ? f : null;
};

// Undo and redo inside an open sketch. To the rest of the app the whole sketch
// session is still one undo step; these remember each thing drawn, deleted,
// dimensioned or related while the sketch is open, so Ctrl/Cmd+Z takes back
// the last one instead of doing nothing.
const skHistory: { id: Id | null; past: SketchFeature[]; future: SketchFeature[] } = { id: null, past: [], future: [] };

/** What makes two versions of a sketch different steps (dragging a point around is not a step). */
const sketchShape = (sk: SketchFeature): string =>
  JSON.stringify([sk.points.length, sk.entities.map((e) => [e.id, e.type, !!(e as { construction?: boolean }).construction]), sk.relations.map((r) => r.id), sk.dims.map((d) => [d.id, d.value, !!d.driven])]);

function sketchHistory(): typeof skHistory {
  const id = getState().sketch?.sketchId ?? null;
  if (skHistory.id !== id) {
    skHistory.id = id;
    skHistory.past = [];
    skHistory.future = [];
  }
  return skHistory;
}

export const canUndoSketch = (): boolean => !!getState().sketch && sketchHistory().past.length > 0;
export const canRedoSketch = (): boolean => !!getState().sketch && sketchHistory().future.length > 0;

function putSketch(sk: SketchFeature): void {
  const s = getState();
  if (!s.sketch) return;
  const part = findDoc(s.project, s.sketch.partId) as PartDoc;
  setState({ project: replaceDoc(s.project, { ...part, features: part.features.map((f) => (f.id === sk.id ? sk : f)) }), sel: [] });
}

/** Take back the last thing done in the open sketch. False when there is nothing to take back. */
export function undoSketch(): boolean {
  const h = sketchHistory();
  const cur = currentSketch();
  const prev = h.past.pop();
  if (!cur || !prev) return false;
  h.future.push(cur);
  putSketch(prev);
  return true;
}

export function redoSketch(): boolean {
  const h = sketchHistory();
  const cur = currentSketch();
  const next = h.future.pop();
  if (!cur || !next) return false;
  h.past.push(cur);
  putSketch(next);
  return true;
}

/** Change the open sketch (no project undo step: the whole sketch session is one). */
export function setSketch(sk: SketchFeature, solve = true): void {
  const s = getState();
  if (!s.sketch) return;
  const part = findDoc(s.project, s.sketch.partId) as PartDoc;
  let next = sk;
  if (solve) {
    const r = solveSketch(sk, { quick: true });
    next = { ...sk, points: r.points, entities: r.entities };
  }
  const h = sketchHistory();
  const cur = currentSketch();
  if (cur && cur.id === sk.id && sketchShape(cur) !== sketchShape(next)) {
    h.past.push(cur);
    if (h.past.length > 200) h.past.shift();
    h.future = [];
  }
  setState({ project: replaceDoc(s.project, { ...part, features: part.features.map((f) => (f.id === sk.id ? next : f)) }) });
}

/** Make what changed in the open sketch since `before` one sketch undo step (after dragging a dimension to a new spot). */
export function commitSketchStep(before: SketchFeature): void {
  const cur = currentSketch();
  if (!cur || cur.id !== before.id || cur === before) return;
  const h = sketchHistory();
  h.past.push(before);
  if (h.past.length > 200) h.past.shift();
  h.future = [];
  // Nudge the screen so the Undo button lights up.
  setState({ project: getState().project });
}

/** Close the sketch: keep it (the confirmation corner's sketch icon) or throw the changes away (the red X). */
export function exitSketch(keep: boolean): void {
  const s = getState();
  const ses = s.sketch;
  if (!ses) return;
  const part = findDoc(s.project, ses.partId) as PartDoc;
  const sk = part.features.find((f) => f.id === ses.sketchId) as SketchFeature | undefined;
  const empty = !sk || (sk.entities.length === 0 && sk.points.length <= 1);
  const isNew = !ses.before.features.some((f) => f.id === ses.sketchId);
  const tab = s.context ? 'Assembly' : 'Features';
  if (!keep || (empty && isNew)) {
    // Put the part back the way it was, without an undo step.
    setState({ project: replaceDoc(s.project, ses.before), sketch: null, sel: [], cmd: null, tab: part.room && s.context ? 'Room' : tab, leftTab: 'tree', ...(part.room && s.context ? { context: null } : {}) });
    return;
  }
  // One undo step for the whole sketch session.
  setState({ project: replaceDoc(s.project, ses.before), sketch: null, cmd: null });
  if (part.room && s.context) {
    // The floor plan of a room: back to the room, with the walls rebuilt on the new plan.
    commit(replaceDoc(getState().project, part), { sel: [], tab: 'Room', leftTab: 'tree', context: null });
    viewBus.emit({ t: 'orient', which: 'iso' });
    return;
  }
  commit(replaceDoc(getState().project, part), { sel: [{ k: 'feature', id: ses.sketchId }], tab, leftTab: 'tree' });
  if (ses.then) {
    startFeature(ses.then);
    // Like SolidWorks, turn the view so the depth of the new feature can be seen.
    viewBus.emit({ t: 'orient', which: 'trimetric' });
  }
}

// ---------------------------------------------------------------- feature commands

const FEATURE_TAB_SLOT: Record<string, string> = {
  shell: 'faces',
  fillet: 'edges',
  chamfer: 'edges',
  mirror: 'plane',
  linearPattern: 'dir',
  circularPattern: 'axis',
  plane: 'base',
  coordSys: 'origin',
  sweep: 'profile',
  loft: 'profiles',
  hole: 'positions',
};

/** Open a feature's PropertyManager. Sketch-based features use the selected sketch, or ask for one. */
export function startFeature(kind: FeatureKind): void {
  const s = getState();
  if (s.sketch) {
    // Clicking Extrude while sketching closes the sketch and extrudes it, like SolidWorks.
    const ses = s.sketch;
    setState({ sketch: { ...ses, then: kind } });
    exitSketch(true);
    return;
  }
  const part = partOf();
  if (!part) return;
  const id = newId('f');
  const selSketch = s.sel.map((x) => (x.k === 'feature' ? featureOf(part, x.id) : undefined)).filter((f): f is SketchFeature => f?.type === 'sketch');
  const selFeatures = s.sel.map((x) => (x.k === 'feature' ? featureOf(part, x.id) : undefined)).filter((f): f is Feature => !!f && f.type !== 'sketch' && f.type !== 'plane');
  const op = kind === 'cut' || kind === 'revolveCut' || kind === 'sweepCut' || kind === 'loftCut' ? 'cut' : 'boss';
  const needSketch = (then: FeatureKind): boolean => {
    if (selSketch.length) return false;
    const plane = planeFromSelection(s.sel);
    if (plane) startSketch(plane, 'select', then);
    else setState({ cmd: { t: 'sketchPlane', tool: 'select', then }, leftTab: 'pm', showPlanes: true });
    return true;
  };
  let draft: Feature | null = null;
  if ((SHEET_KINDS as string[]).includes(kind)) {
    const sk = kind as SheetKind;
    if (isFlattened(part)) {
      toast('The part is flattened. Click Flatten again to fold it before adding features.');
      return;
    }
    if (!SHEET_STARTERS.includes(sk) && !isSheetPart(part)) {
      toast('Start a sheet metal part first: Base-Flange/Tab, Convert to Sheet Metal, Insert Bends or Lofted Bend.');
      return;
    }
    if (sk !== 'baseFlange' && SHEET_STARTERS.includes(sk) && isSheetPart(part)) {
      toast(sk === 'loftedBend' ? 'A Lofted Bend starts a new sheet metal part. Make a new part for it.' : 'This part is already sheet metal.');
      return;
    }
    if (SKETCH_SHEET.includes(sk) && needSketch(kind)) return;
    draft = sheetDraft(part, sk, selSketch[0]?.id ?? null);
    if (!draft) return;
    setState({ cmd: { t: 'feature', draft, isNew: true, slot: SHEET_SLOT[draft.type] ?? '' }, leftTab: 'pm', sel: [] });
    return;
  }
  if ((MORE_KINDS as string[]).includes(kind)) {
    const mk = kind as MoreKind;
    if (SKETCH_MORE.includes(mk) && needSketch(kind)) return;
    const d = moreDraft(part, mk, selSketch[0]?.id ?? null);
    setState({ cmd: { t: 'feature', draft: d, isNew: true, slot: moreStartSlot(d) }, leftTab: 'pm', sel: [], showPlanes: mk === 'draft' || mk === 'surfaceTrim' ? true : s.showPlanes });
    return;
  }
  if (WELD_KINDS.includes(kind)) {
    if (isFlattened(part)) {
      toast('The part is flattened. Click Flatten again to fold it first.');
      return;
    }
    draft = weldDraft(part, kind as WeldKind);
    if (!draft) return;
    setState({ cmd: { t: 'feature', draft, isNew: true, slot: WELD_SLOT[draft.type] ?? '' }, leftTab: 'pm', sel: [] });
    return;
  }
  if (kind === 'sheetMetal') {
    const sm = sheetFeature(part);
    if (sm) editFeature(sm.id);
    else toast('Start a sheet metal part with Base-Flange/Tab first.');
    return;
  }
  switch (kind) {
    case 'extrude':
    case 'cut':
    case 'thin': {
      if (needSketch(kind)) return;
      const hasBody = !!getBuilt(part)?.shape;
      draft = { type: 'extrude', id, name: featureName(part, 'extrude', op, kind === 'thin'), op, sketchId: selSketch[0].id, end: op === 'cut' && hasBody ? 'blind' : 'blind', depth: 10, ...(kind === 'thin' ? { thin: 2 } : {}), ...(op === 'cut' && isSheetPart(part) ? { linkThickness: true } : {}) };
      break;
    }
    case 'revolve':
    case 'revolveCut': {
      if (needSketch(kind)) return;
      const sk = selSketch[0];
      const axis = sk.entities.find((e) => e.type === 'line' && e.construction) ?? sk.entities.find((e) => e.type === 'line');
      draft = { type: 'revolve', id, name: featureName(part, 'revolve', op), op, sketchId: sk.id, axisId: axis?.id ?? '', angle: 360 };
      break;
    }
    case 'sweep':
    case 'sweepCut':
      draft = { type: 'sweep', id, name: featureName(part, 'sweep', op), op, profileId: selSketch[0]?.id ?? '', pathId: selSketch[1]?.id ?? '' };
      break;
    case 'loft':
    case 'loftCut':
      draft = { type: 'loft', id, name: featureName(part, 'loft', op), op, profileIds: selSketch.map((x) => x.id) };
      break;
    case 'shell':
      draft = { type: 'shell', id, name: featureName(part, 'shell'), thickness: 2, faces: s.sel.flatMap((x) => (x.k === 'geo' && x.ref.t === 'face' ? [x.ref.sig] : [])) };
      break;
    case 'fillet':
      draft = { type: 'fillet', id, name: featureName(part, 'fillet'), radius: 3, edges: s.sel.flatMap((x) => (x.k === 'geo' && x.ref.t === 'edge' ? [x.ref.sig] : [])) };
      break;
    case 'chamfer':
      draft = { type: 'chamfer', id, name: featureName(part, 'chamfer'), distance: 3, edges: s.sel.flatMap((x) => (x.k === 'geo' && x.ref.t === 'edge' ? [x.ref.sig] : [])) };
      break;
    case 'mirror':
      draft = { type: 'mirror', id, name: featureName(part, 'mirror'), plane: planeFromSelection(s.sel) ?? { kind: 'std', which: 'right' }, featureIds: selFeatures.map((f) => f.id) };
      break;
    case 'linearPattern':
      draft = { type: 'linearPattern', id, name: featureName(part, 'linearPattern'), featureIds: selFeatures.map((f) => f.id), dir: 'x', spacing: 50, count: 2 };
      break;
    case 'circularPattern':
      draft = { type: 'circularPattern', id, name: featureName(part, 'circularPattern'), featureIds: selFeatures.map((f) => f.id), axis: 'y', count: 4, angle: 360 };
      break;
    case 'plane':
      draft = { type: 'plane', id, name: featureName(part, 'plane'), base: planeFromSelection(s.sel) ?? { kind: 'std', which: 'top' }, offset: 10 };
      break;
    case 'coordSys':
      draft = { type: 'coordSys', id, name: featureName(part, 'coordSys'), origin: null, x: null, y: null };
      break;
    case 'hole':
      draft = { type: 'hole', id, name: featureName(part, 'hole'), sketchId: '', kind: 'simple', diameter: 5, depth: 10 };
      break;
  }
  if (!draft) return;
  const slot = FEATURE_TAB_SLOT[draft.type] ?? '';
  const startSlot = draft.type === 'mirror' ? (planeFromSelection(s.sel) ? 'features' : 'plane') : draft.type === 'sweep' && draft.profileId ? 'path' : slot;
  setState({ cmd: { t: 'feature', draft, isNew: true, slot: startSlot }, leftTab: 'pm', sel: [], showPlanes: draft.type === 'plane' || draft.type === 'mirror' ? true : s.showPlanes });
}

/** Edit Feature: reopen a feature's PropertyManager. */
export function editFeature(id: Id): void {
  const part = partOf();
  const f = featureOf(part, id);
  if (!part || !f) return;
  if (f.type === 'sketch') {
    editSketch(id);
    return;
  }
  if (f.type === 'import') return;
  if (f.type === 'roomWalls') {
    // The walls of a room are set from the room itself, where the furniture shows too.
    const s = getState();
    if (s.context?.partId === part.id) setState({ cmd: { t: 'roomWalls', before: s.project }, leftTab: 'pm', sel: [] });
    else toast('Open the room this part belongs to and use Walls on the Room tab to change the walls.');
    return;
  }
  if (f.type === 'joint') {
    toast(`${f.name} is half of a joint made in the assembly. To change it, open the assembly and double-click the joint in its Joints folder.`);
    return;
  }
  // Editing the feature that starts a sheet metal part shows the sheet metal parameters too.
  const draft: Feature = editDraft(part, f);
  setState({ cmd: { t: 'feature', draft, isNew: false, slot: FEATURE_TAB_SLOT[draft.type] ?? SHEET_SLOT[draft.type] ?? WELD_SLOT[draft.type] ?? (MORE_SLOT as Record<string, string>)[draft.type] ?? '' }, leftTab: 'pm', sel: [] });
}

export function setDraft(patch: Partial<Feature>): void {
  const s = getState();
  if (s.cmd?.t !== 'feature') return;
  setState({ cmd: { ...s.cmd, draft: { ...s.cmd.draft, ...patch } as Feature } });
}

export function okFeature(): void {
  const s = getState();
  const part = partOf();
  if (s.cmd?.t !== 'feature' || !part) return;
  const { draft, isNew } = s.cmd;
  let next: PartDoc;
  if (isNew) {
    next = insertFeature(part, draft);
    // The Hole Wizard's position sketch sits just before the hole.
  } else next = { ...part, features: part.features.map((f) => (f.id === draft.id ? draft : f)) };
  next = finishSheetFeature(next, draft);
  next = finishWeldFeature(next, draft);
  const built = getBuilt(next);
  if (built?.errors[draft.id]) {
    toast(built.errors[draft.id]);
    return;
  }
  commitDoc(next, { cmd: null, leftTab: 'tree', sel: [{ k: 'feature', id: draft.id }], showPlanes: false });
}

export function cancelCommand(): void {
  const s = getState();
  if (s.cmd?.t === 'feature' && (s.cmd.draft.type === 'hole' || s.cmd.draft.type === 'formTool') && s.cmd.isNew && s.cmd.draft.sketchId) {
    // Drop the position sketch that was made for a hole that was never finished.
    const part = partOf();
    const sid = s.cmd.draft.sketchId;
    if (part) setState({ project: replaceDoc(s.project, { ...part, features: part.features.filter((f) => f.id !== sid) }) });
  }
  setState({ cmd: null, leftTab: 'tree', showPlanes: false });
}

// ---------------------------------------------------------------- view

export type ViewEvent =
  | { t: 'orient'; which: 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'iso' | 'dimetric' | 'trimetric' }
  | { t: 'normalTo'; plane?: PlaneRef }
  | { t: 'fit' }
  | { t: 'zoom'; factor: number }
  | { t: 'rotate'; dx: number; dy: number };

type Listener = (e: ViewEvent) => void;
const viewListeners = new Set<Listener>();
export const viewBus = {
  emit(e: ViewEvent) {
    viewListeners.forEach((l) => l(e));
  },
  on(l: Listener) {
    viewListeners.add(l);
    return () => {
      viewListeners.delete(l);
    };
  },
};

export { activeDoc };
