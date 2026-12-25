// Small commands shared by the toolbars, menus and keyboard shortcuts.

import { newId, newPart, type AssemblyDoc } from '../lib/doc';
import { cancelCommand, deleteDoc, deleteFeature, exitSketch, okFeature } from './actions';
import { cancelMate, deleteComponent, deleteMate, okMate } from './assemblyActions';
import { clearBuildCache } from '../lib/build';
import { cancelAppearance, okAppearance } from './appearanceActions';
import { cancelJoint, deleteJoint, okJoint } from './joineryActions';
import { deleteSelectedDrawing } from './drawingActions';
import { cancelOffset, deleteSelected as deleteSketchSelection, okOffset } from './sketchActions';
import { cancelRoomEdit, okRoomEdit } from './roomActions';
import { abandonCommand, onAbandonCommand, activeDoc, commit, getState, setState, toast } from './store';

export function startMove(rotate: boolean): void {
  setState({ cmd: { t: 'move', collision: false, stop: true, rotate }, leftTab: 'pm', sel: [] });
}

export const startExplode = (): void => setState({ cmd: { t: 'explode', stepId: null }, leftTab: 'pm', explodeT: 1 });
export const startMeasure = (): void => setState({ cmd: { t: 'measure', picks: [] }, leftTab: 'pm', sel: [] });
export const startInterference = (): void => setState({ cmd: { t: 'interference', hits: null }, leftTab: 'pm' });

/** New Part inside the assembly: makes an empty part, drops it at the assembly origin and opens it for editing in place. */
export function newPartInAssembly(): void {
  const s = getState();
  const asm = activeDoc();
  if (asm?.kind !== 'assembly') return;
  const part = newPart(s.project);
  const comp = { id: newId('c'), ref: part.id, pos: [0, 0, 0] as [number, number, number], quat: [0, 0, 0, 1] as [number, number, number, number], ...(asm.components.length ? {} : { fixed: true }) };
  const next: AssemblyDoc = { ...asm, components: [...asm.components, comp] };
  commit({ ...s.project, docs: [...s.project.docs.map((d) => (d.id === asm.id ? next : d)), part] }, { context: { asmId: asm.id, path: [comp.id], partId: part.id }, tab: 'Sketch', sel: [], cmd: null, showPlanes: true });
  toast(`Editing ${part.name} inside ${asm.name}. Sketch on a plane or on a face of another part, then click Done in the tree.`);
}

export function editSelectedComponent(): void {
  const s = getState();
  const asm = activeDoc();
  if (asm?.kind !== 'assembly') return;
  if (s.context) {
    abandonCommand();
    if (getState().sketch) exitSketch(true);
    setState({ context: null, sel: [], cmd: null, tab: 'Assembly' });
    return;
  }
  const id = s.sel.flatMap((x) => (x.k === 'comp' || x.k === 'geo' ? [x.path[0]] : []))[0];
  const comp = asm.components.find((c) => c.id === id);
  const doc = s.project.docs.find((d) => d.id === comp?.ref);
  if (!comp || doc?.kind !== 'part') {
    toast('Click a part in the assembly first, then Edit Component.');
    return;
  }
  setState({ context: { asmId: asm.id, path: [comp.id], partId: doc.id }, tab: 'Features', sel: [], cmd: null });
}

/** The green check, from the keyboard (Enter). */
export function confirmCommand(): void {
  const c = getState().cmd;
  if (!c) return;
  if (c.t === 'feature') okFeature();
  else if (c.t === 'mate') okMate(c.picks.length < 2);
  else if (c.t === 'joint') okJoint();
  else if (c.t === 'offsetEntities') okOffset();
  else if (c.t === 'appearance') okAppearance();
  else if (c.t === 'roomWalls' || c.t === 'opening') okRoomEdit();
}

/** Esc: leave the running command. */
export function escapeCommand(): void {
  const c = getState().cmd;
  if (!c) {
    if (!getState().sketch) setState({ sel: [] });
    return;
  }
  if (c.t === 'mate') cancelMate();
  else if (c.t === 'joint') cancelJoint();
  else if (c.t === 'offsetEntities') cancelOffset();
  else if (c.t === 'appearance') cancelAppearance();
  else if (c.t === 'roomWalls' || c.t === 'opening') cancelRoomEdit();
  else cancelCommand();
}

onAbandonCommand(escapeCommand);

/** Delete key: remove what is selected. */
export function deleteSelection(): void {
  const s = getState();
  if (s.cmd) return;
  if (s.sketch) {
    deleteSketchSelection();
    return;
  }
  const doc = activeDoc();
  if (doc?.kind === 'drawing') {
    deleteSelectedDrawing();
    return;
  }
  for (const x of s.sel) {
    if (x.k === 'feature') deleteFeature(x.id);
    else if (x.k === 'comp' && !s.context) deleteComponent(x.path[0]);
    else if (x.k === 'mate') deleteMate(x.id);
    else if (x.k === 'joint') deleteJoint(x.id);
  }
}

export function rebuild(): void {
  clearBuildCache();
  const s = getState();
  // New part objects so every cached solid is thrown away and built again.
  setState({ project: { ...s.project, docs: s.project.docs.map((d) => ({ ...d })) } });
  toast('Rebuilt.');
}

export { deleteDoc };
