// File menu: save and open projects, import and export CAD files.
// Saved-work keys and the file marker below keep their old "woodworker-pro" names on purpose, so work saved before the rename to Liquidworks still opens.

import { instances } from '../lib/assembly';
import { cutListCsv, bomRows } from '../lib/bom';
import { featureName, isProject, newId, newPart, type Project } from '../lib/doc';
import { HARDWARE } from '../lib/hardware';
import { posedShape } from '../lib/interference';
import { kernel } from '../lib/kernel';
import { insertComponent } from './assemblyActions';
import { getBuilt } from './built';
import { download, pickFile, safeName } from './files';
import { activeDoc, commit, getState, loadProject, setState, toast } from './store';

export function saveProject(): void {
  const s = getState();
  download(`${safeName(s.project.name)}.wwp.json`, JSON.stringify({ app: 'woodworker-pro', project: s.project }), 'application/json');
}

export async function openProject(): Promise<void> {
  const file = await pickFile('.json,application/json');
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const project: unknown = data.project ?? data;
    if (!isProject(project)) {
      toast(Array.isArray((data as { boards?: unknown }).boards) ? 'That file is from the earlier version of Liquidworks and cannot be opened in this one.' : 'That file is not a Liquidworks project.');
      return;
    }
    loadProject(project as Project);
  } catch {
    toast('That file could not be read.');
  }
}

/** Import a STEP file as a new part with one "Imported" feature. */
export async function importStep(): Promise<void> {
  const file = await pickFile('.step,.stp');
  if (!file) return;
  try {
    const shape = await kernel().importSTEP(file);
    const s = getState();
    const base = newPart(s.project, file.name.replace(/\.(step|stp)$/i, ''));
    const part = { ...base, features: [{ type: 'import' as const, id: newId('f'), name: featureName(base, 'import'), brep: shape.serialize() }] };
    commit({ ...s.project, docs: [...s.project.docs, part] }, { open: [...s.open, part.id], active: part.id, tab: 'Features', sel: [], cmd: null });
  } catch (err) {
    console.error(err);
    toast('That STEP file could not be imported.');
  }
}

/** The active part or assembly as one kernel shape (the caller deletes it). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function activeShape(): { shape: any; name: string; owned: boolean } | null {
  const s = getState();
  const doc = activeDoc();
  if (doc?.kind === 'part') {
    const shape = getBuilt(doc)?.shape;
    return shape ? { shape, name: doc.name, owned: false } : null;
  }
  if (doc?.kind === 'assembly') {
    const shapes = instances(s.project, doc).flatMap((i) => {
      const b = getBuilt(i.part, i.configId);
      return b?.shape && !i.hidden ? [posedShape(b, i.pose)] : [];
    });
    return shapes.length ? { shape: shapes.length === 1 ? shapes[0] : kernel().makeCompound(shapes), name: doc.name, owned: true } : null;
  }
  return null;
}

export function exportModel(kind: 'step' | 'stl'): void {
  const a = activeShape();
  if (!a) {
    toast('Open a part or an assembly with a solid in it first.');
    return;
  }
  try {
    const blob = kind === 'step' ? a.shape.blobSTEP() : a.shape.blobSTL({ binary: true });
    download(`${safeName(a.name)}.${kind}`, blob);
  } catch (err) {
    console.error(err);
    toast('The export failed.');
  }
}

export function exportCutList(): void {
  const s = getState();
  const doc = activeDoc();
  if (!doc || doc.kind === 'drawing') return;
  download(`${safeName(doc.name)} cut list.csv`, cutListCsv(bomRows(s.project, doc, getBuilt, 'parts'), s.unit), 'text/csv');
}

/** Add a hardware part to the project, and drop it into the active assembly if one is open. */
export function addHardware(key: string): void {
  const item = HARDWARE.find((h) => h.key === key);
  if (!item) return;
  const s = getState();
  const existing = s.project.docs.find((d) => d.kind === 'part' && d.hardware && d.name === item.name);
  const part = existing ?? item.make(s.project);
  if (!existing) commit({ ...s.project, docs: [...s.project.docs, part] });
  const doc = activeDoc();
  if (doc?.kind === 'assembly') {
    insertComponent(part.id);
    setState({ dialog: null });
    toast(`${item.name} added to ${doc.name}. Use Mate to put it in place.`);
  } else {
    setState({ dialog: null, open: [...new Set([...getState().open, part.id])], active: part.id, tab: 'Features', sel: [], cmd: null });
  }
}
