// Sheet metal commands: the buttons on the Sheet Metal tab, their
// PropertyManager drafts, and what clicks in the view do while they are open.

import { featureName, newId, uniqueName, type BaseFlangeFeature, type EdgeSig, type FaceSig, type Feature, type FlatPatternFeature, type Id, type PartDoc, type SheetMetalFeature, type SheetMetalParams } from '../lib/doc';
import { flatPattern } from '../lib/sheetmetal';
import { bendAtFace } from '../lib/sheetbuild';
import { projectShape, CAMERAS } from '../lib/drawingView';
import { toDxf } from '../lib/export2d';
import type { Group, Prim } from '../lib/drawing';
import { DEFAULT_SHEET } from '../lib/sheetmetal';
import { getBuilt, getBuiltWith } from './built';
import { formToolInfo } from '../lib/sheetform';
import { commitDoc, getState, setState, toast, workPart } from './store';
import type { BuiltPart } from '../lib/build';

export type SheetKind = 'baseFlange' | 'edgeFlange' | 'miterFlange' | 'hem' | 'sketchedBend' | 'jog' | 'unfold' | 'fold' | 'breakCorner' | 'closedCorner' | 'convertSheet' | 'rip' | 'insertBends' | 'loftedBend' | 'formTool';

export const SHEET_KINDS: SheetKind[] = ['baseFlange', 'edgeFlange', 'miterFlange', 'hem', 'sketchedBend', 'jog', 'unfold', 'fold', 'breakCorner', 'closedCorner', 'convertSheet', 'rip', 'insertBends', 'loftedBend', 'formTool'];

/** Commands that start a sheet metal part (or, for Rip, get a solid ready for one). */
export const SHEET_STARTERS: SheetKind[] = ['baseFlange', 'convertSheet', 'rip', 'insertBends', 'loftedBend'];
/** Features that make a part sheet metal; they carry the Sheet-Metal parameters while their PropertyManager is open. */
const STARTER_TYPES = ['baseFlange', 'convertSheet', 'flattenBends', 'loftedBend'];
/** Features whose picks are faces and edges of the solid as it was before them: shown without a live preview. */
export const PICK_FROM_SOLID = ['convertSheet', 'flattenBends', 'rip'];

/** Which selection box the clicks in the view fill first. */
export const SHEET_SLOT: Record<string, string> = {
  edgeFlange: 'edges',
  hem: 'edges',
  miterFlange: 'edges',
  breakCorner: 'edges',
  closedCorner: 'faces',
  sketchedBend: 'fixed',
  jog: 'fixed',
  unfold: 'fixed',
  fold: 'bends',
  flatPattern: 'fixed',
  baseFlange: 'sketch',
  convertSheet: 'fixed',
  flattenBends: 'fixed',
  rip: 'edges',
  loftedBend: 'profiles',
  formTool: 'positions',
};

export const sheetFeature = (part: PartDoc | null): SheetMetalFeature | undefined => part?.features.find((f): f is SheetMetalFeature => f.type === 'sheetMetal');
export const isSheetPart = (part: PartDoc | null): boolean => !!part?.features.some((f) => STARTER_TYPES.includes(f.type));

/** The solid as it is just before a feature (for picking its faces and edges while that feature is open). */
export function builtBefore(part: PartDoc, featureId: Id): BuiltPart | null {
  const i = part.features.findIndex((f) => f.id === featureId);
  return getBuiltWith(part, { upTo: i >= 0 ? i : (part.rollback ?? part.features.length) });
}

/** The draft Edit Feature opens: the first sheet metal feature shows the Sheet-Metal parameters too, and Process-Bends opens Insert Bends. */
export function editDraft(part: PartDoc, f0: Feature): Feature {
  let f = f0;
  if (f.type === 'processBends') f = part.features.find((x) => x.type === 'flattenBends') ?? f;
  const first = part.features.find((x) => STARTER_TYPES.includes(x.type));
  if (first && first.id === f.id && (f.type === 'baseFlange' || f.type === 'convertSheet' || f.type === 'flattenBends' || f.type === 'loftedBend')) {
    const params = sheetFeature(part)?.params ?? f.params;
    if (params) return { ...f, params: { ...params } };
  }
  return f;
}

/** A forming tool feature is named after its tool, like SolidWorks ("louver1"). */
export const formToolName = (part: PartDoc, tool: Parameters<typeof formToolInfo>[0], selfId?: Id): string =>
  uniqueName(
    formToolInfo(tool).label,
    part.features.filter((f) => f.id !== selfId).map((f) => f.name),
  );
export const flatFeature = (part: PartDoc | null): FlatPatternFeature | undefined => part?.features.find((f): f is FlatPatternFeature => f.type === 'flatPattern');

/** True when the part is shown flattened (Flat-Pattern unsuppressed). */
export function isFlattened(part: PartDoc | null): boolean {
  const fp = flatFeature(part);
  if (!part || !fp) return false;
  const cfg = part.configs.find((c) => c.id === part.activeConfig) ?? part.configs[0];
  return !(cfg.suppressed[fp.id] ?? !!fp.suppressed);
}

const edgesOfSel = (): EdgeSig[] => getState().sel.flatMap((x) => (x.k === 'geo' && x.ref.t === 'edge' && x.ref.sig.kind === 'line' ? [x.ref.sig] : []));
const facesOfSel = (): FaceSig[] => getState().sel.flatMap((x) => (x.k === 'geo' && x.ref.t === 'face' ? [x.ref.sig] : []));

/** The draft a sheet metal button opens. `sketchId` is the selected sketch for sketch-based ones. */
export function sheetDraft(part: PartDoc, kind: SheetKind, sketchId: Id | null): Feature | null {
  const id = newId('f');
  const name = (t: Parameters<typeof featureName>[1]) => featureName(part, t);
  const sm = sheetFeature(part);
  const fixed = facesOfSel().find((f) => f.kind === 'plane') ?? null;
  switch (kind) {
    case 'baseFlange': {
      const tab = isSheetPart(part);
      const d: BaseFlangeFeature = { type: 'baseFlange', id, name: name(tab ? 'tab' : 'baseFlange'), sketchId: sketchId ?? '', depth: 25, end: 'blind' };
      if (!tab) d.params = { ...(sm?.params ?? DEFAULT_SHEET) };
      return d;
    }
    case 'edgeFlange':
      return { type: 'edgeFlange', id, name: name('edgeFlange'), edges: edgesOfSel(), angle: 90, length: 25, lengthRef: 'outer', position: 'materialInside', gap: 0.5 };
    case 'hem':
      return { type: 'hem', id, name: name('hem'), edges: edgesOfSel(), kind: 'closed', length: 10, gap: 1, angle: 270, radius: sm?.params.radius ?? 1, position: 'materialInside' };
    case 'miterFlange':
      return { type: 'miterFlange', id, name: name('miterFlange'), sketchId: sketchId ?? '', edges: edgesOfSel(), position: 'materialInside', gap: 0.5 };
    case 'sketchedBend':
      return { type: 'sketchedBend', id, name: name('sketchedBend'), sketchId: sketchId ?? '', fixed, position: 'centerline', angle: 90 };
    case 'jog':
      return { type: 'jog', id, name: name('jog'), sketchId: sketchId ?? '', fixed, offset: 10, dimPos: 'outside', fixProjected: true, position: 'centerline', angle: 90 };
    case 'unfold':
    case 'fold':
      return { type: kind, id, name: name(kind), fixed: kind === 'unfold' ? fixed : null, bends: kind === 'fold' ? 'all' : [] };
    case 'breakCorner':
      return { type: 'breakCorner', id, name: name('breakCorner'), edges: edgesOfSel(), kind: 'chamfer', size: 5 };
    case 'closedCorner':
      return { type: 'closedCorner', id, name: name('closedCorner'), faces: facesOfSel(), kind: 'butt', gap: 0.5 };
    case 'convertSheet':
      return { type: 'convertSheet', id, name: name('convertSheet'), fixed, bends: edgesOfSel(), ripKind: 'butt', gap: 1, params: { ...(sm?.params ?? DEFAULT_SHEET) } };
    case 'rip':
      return { type: 'rip', id, name: name('rip'), edges: edgesOfSel(), gap: 1, direction: 'both' };
    case 'insertBends':
      return { type: 'flattenBends', id, name: name('flattenBends'), fixed, rips: edgesOfSel(), gap: 1, params: { ...(sm?.params ?? DEFAULT_SHEET) } };
    case 'loftedBend': {
      const picked = getState().sel.flatMap((x) => (x.k === 'feature' && part.features.find((f) => f.id === x.id)?.type === 'sketch' ? [x.id] : []));
      return { type: 'loftedBend', id, name: name('loftedBend'), profileIds: picked.slice(0, 2), facetBy: 'count', facetValue: 4, params: { ...(sm?.params ?? DEFAULT_SHEET) } };
    }
    case 'formTool': {
      const info = formToolInfo('louver');
      return { type: 'formTool', id, name: formToolName(part, 'louver'), sketchId: sketchId ?? '', tool: 'louver', ...info.size, rotation: 0 };
    }
  }
}

/** Sheet metal kinds that start from a sketch. */
export const SKETCH_SHEET: SheetKind[] = ['baseFlange', 'miterFlange', 'sketchedBend', 'jog'];

/** On OK of the first Base-Flange: put the Sheet-Metal feature before it and the Flat-Pattern at the end, like SolidWorks. */
export function finishSheetFeature(part: PartDoc, draft: Feature): PartDoc {
  if ((draft.type !== 'baseFlange' && draft.type !== 'convertSheet' && draft.type !== 'flattenBends' && draft.type !== 'loftedBend') || !draft.params) return part;
  const params: SheetMetalParams = draft.params;
  let features = part.features.map((f) => (f.id === draft.id ? (({ params: _p, ...rest }) => (void _p, rest))(draft) : f)) as Feature[];
  const sm = features.find((f) => f.type === 'sheetMetal');
  if (sm) features = features.map((f) => (f.id === sm.id ? { ...sm, params } : f)) as Feature[];
  else {
    // Sheet-Metal goes above the feature's sketches (or straight above a conversion of a solid).
    const own = draft.type === 'baseFlange' ? [draft.sketchId] : draft.type === 'loftedBend' ? draft.profileIds : [];
    const at = Math.min(...[...own, draft.id].map((i) => features.findIndex((f) => f.id === i)).filter((i) => i >= 0));
    const smf: SheetMetalFeature = { type: 'sheetMetal', id: newId('f'), name: featureName({ ...part, features }, 'sheetMetal'), params };
    features = [...features.slice(0, at), smf, ...features.slice(at)];
  }
  // Insert Bends makes two features: Flatten-Bends, then Process-Bends.
  if (draft.type === 'flattenBends' && !features.some((f) => f.type === 'processBends')) {
    const at = features.findIndex((f) => f.id === draft.id) + 1;
    features = [...features.slice(0, at), { type: 'processBends', id: newId('f'), name: featureName({ ...part, features }, 'processBends') }, ...features.slice(at)];
  }
  if (!features.some((f) => f.type === 'flatPattern')) {
    const fp: FlatPatternFeature = { type: 'flatPattern', id: newId('f'), name: featureName({ ...part, features }, 'flatPattern'), fixed: null, suppressed: true };
    features = [...features, fp];
  }
  // A new sheet metal part is steel unless it was given something else.
  const material = part.features.some((f) => STARTER_TYPES.includes(f.type) && f.id !== draft.id) || part.features.some((f) => f.type === 'sheetMetal') ? part.material : 'Steel';
  const shift = part.rollback !== undefined ? { rollback: part.rollback + (features.length - part.features.length) } : {};
  return { ...part, features, material, ...shift };
}

/** A click in the view while a sheet metal PropertyManager is open. Returns true when it was used. */
export function sheetPick(draft: Feature, slot: string, face: FaceSig | null, edge: EdgeSig | null): Partial<Feature> | null {
  const toggle = <T>(list: T[], item: T): T[] => (list.some((x) => JSON.stringify(x) === JSON.stringify(item)) ? list.filter((x) => JSON.stringify(x) !== JSON.stringify(item)) : [...list, item]);
  switch (draft.type) {
    case 'edgeFlange':
    case 'hem':
    case 'breakCorner':
    case 'miterFlange':
      if (edge?.kind === 'line') return { edges: toggle(draft.edges, edge) };
      return null;
    case 'closedCorner':
      if (face?.kind === 'plane') return { faces: toggle(draft.faces, face) };
      return null;
    case 'sketchedBend':
    case 'jog':
    case 'flatPattern':
      if (face?.kind === 'plane') return { fixed: face };
      return null;
    case 'rip':
      if (edge?.kind === 'line') return { edges: toggle(draft.edges, edge) };
      return null;
    case 'convertSheet':
      if (face?.kind === 'plane' && (slot === 'fixed' || !draft.fixed)) return { fixed: face };
      if (edge?.kind === 'line') return { bends: toggle(draft.bends, edge) };
      return null;
    case 'flattenBends':
      if (face?.kind === 'plane') return { fixed: face };
      if (edge?.kind === 'line') return { rips: toggle(draft.rips, edge) };
      return null;
    case 'unfold':
    case 'fold': {
      if (draft.type === 'unfold' && slot === 'fixed' && face?.kind === 'plane') return { fixed: face };
      if (face?.kind === 'cylinder') {
        const part = workPart();
        const sheet = part ? getBuilt(part)?.sheet : undefined;
        const id = sheet ? bendAtFace(sheet, face) : null;
        if (!id) return null;
        const cur = draft.bends === 'all' ? [] : draft.bends;
        return { bends: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] };
      }
      return null;
    }
    default:
      return null;
  }
}

/** Flatten: switch the Flat-Pattern feature on and off. */
export function toggleFlatten(): void {
  const part = workPart();
  if (!part) return;
  const fp = flatFeature(part);
  if (!fp) {
    toast('This is not a sheet metal part. Start with Base-Flange/Tab.');
    return;
  }
  const cfg = part.configs.find((c) => c.id === part.activeConfig) ?? part.configs[0];
  const now = cfg.suppressed[fp.id] ?? !!fp.suppressed;
  if (cfg !== part.configs[0]) commitDoc({ ...part, configs: part.configs.map((c) => (c.id === cfg.id ? { ...c, suppressed: { ...c.suppressed, [fp.id]: !now } } : c)) });
  else commitDoc({ ...part, features: part.features.map((f) => (f.id === fp.id ? { ...f, suppressed: !now } : f)) });
}

// ---------------------------------------------------------------- flat pattern out

/** The flat pattern's outline and bend lines, as sheet line work (model mm, 1:1). */
export function flatPatternGroups(built: BuiltPart, unitInch: boolean): { outline: Prim[]; bends: Prim[]; notes: Prim[]; forms: Prim[] } {
  const fp = flatPattern(built.sheet!);
  if (!fp.shape) return { outline: [], bends: [], notes: [], forms: [] };
  const lines = projectShape(fp.shape, CAMERAS.front, false);
  const outline: Prim[] = lines.visible.map((pts) => ({ t: 'line', pts, w: 0.25 }));
  const bends: Prim[] = [];
  const notes: Prim[] = [];
  for (const b of fp.bendLines) {
    bends.push({ t: 'line', pts: [b.a[0], b.a[1], b.b[0], b.b[1]], w: 0.18, dash: [6, 2, 1, 2] });
    const r = unitInch ? `R ${(b.radius / 25.4).toFixed(3)}` : `R ${b.radius.toFixed(2)}`;
    const rot = (Math.atan2(b.b[1] - b.a[1], b.b[0] - b.a[0]) * 180) / Math.PI;
    const upright = rot > 90 || rot < -90 ? rot + 180 : rot;
    notes.push({ t: 'text', x: (b.a[0] + b.b[0]) / 2, y: (b.a[1] + b.b[1]) / 2 + 1.5, text: `${b.up ? 'UP' : 'DOWN'} ${Math.round(b.angle * 100) / 100}° ${r}`, size: 3.5, anchor: 'middle', rot: upright });
  }
  // Forming tools: where each one lands (its outline, a centre mark and its name).
  const forms: Prim[] = [];
  for (const f of fp.forms) {
    forms.push({ t: 'line', pts: [...f.outline, f.outline[0]].flat(), w: 0.18 });
    const [cx, cy] = f.centre;
    forms.push({ t: 'line', pts: [cx - 2, cy, cx + 2, cy], w: 0.18 }, { t: 'line', pts: [cx, cy - 2, cx, cy + 2], w: 0.18 });
    forms.push({ t: 'text', x: cx, y: cy + 3, text: f.label, size: 2.5, anchor: 'middle' });
  }
  return { outline, bends, notes, forms };
}

/** Export to DXF/DWG: the flat pattern at 1:1, outline on layer CUT, bend lines and notes on BEND, forming tool positions on FORM. */
export function exportFlatDxf(partId?: Id): void {
  const s = getState();
  const part = partId ? (s.project.docs.find((d) => d.id === partId) as PartDoc | undefined) : workPart();
  const built = part ? getBuilt(part) : null;
  if (!part || !built?.sheet) {
    toast('Only sheet metal parts have a flat pattern.');
    return;
  }
  const g = flatPatternGroups(built, s.unit === 'in');
  const solid = g.bends.map((b) => (b.t === 'line' ? { ...b, dash: undefined } : b));
  const groups: Group[] = [{ prims: g.outline }, { prims: [...solid, ...g.notes], owner: { k: 'annot', id: 'bend' } }, ...(g.forms.length ? [{ prims: g.forms, owner: { k: 'annot' as const, id: 'form' } }] : [])];
  const dxf = toDxf(groups, (gr) => (gr.owner?.k === 'annot' && gr.owner.id === 'form' ? 'FORM' : gr.owner ? 'BEND' : 'CUT'));
  const blob = new Blob([dxf], { type: 'application/dxf' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${part.name.replace(/[\\/:*?"<>|]+/g, '_')} - Flat Pattern.dxf`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  setState({});
}
