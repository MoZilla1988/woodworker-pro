// Weldment commands: the buttons on the Weldments tab, their PropertyManager
// drafts, and what clicks in the view do while they are open.

import { featureName, newId, type EdgeSig, type FaceSig, type Feature, type Id, type PartDoc } from '../lib/doc';
import { STD_FRAMES } from '../lib/frames';
import { formatLength } from '../lib/units';
import { weldMembers, weldPieces, type WeldMember } from '../lib/weldbuild';
import { libraryProfile, memberAt, memberEndAt, weldCutList, weldCutListCsv, WELD_TYPES, type WeldCutRow, type WeldFeature, type WeldmentFeature, type WeldProfile } from '../lib/weldment';
import { viewBus } from './actions';
import { getBuilt } from './built';
import { commitDoc, getState, toast, workPart, type Sel } from './store';

export type WeldKind = (typeof WELD_TYPES)[number];
export const WELD_KINDS: readonly string[] = WELD_TYPES;

/** Which selection box the clicks in the view fill first. */
export const WELD_SLOT: Record<string, string> = {
  structuralMember: 'sketches',
  trimExtend: 'bodies',
  endCap: 'ends',
  gusset: 'faces',
};

export const isWeldment = (part: PartDoc | null): boolean => !!part?.features.some((f) => (WELD_KINDS as string[]).includes(f.type));

/** The profile the last Structural Member used, so the next one starts the same. */
let lastProfile: WeldProfile | null = null;

const facesOfSel = (): FaceSig[] => getState().sel.flatMap((x) => (x.k === 'geo' && x.ref.t === 'face' && x.ref.sig.kind === 'plane' ? [x.ref.sig] : []));

/** The members of the part as it is built now. */
export function currentMembers(part: PartDoc | null = workPart()): WeldMember[] {
  return part ? weldMembers(getBuilt(part)?.weld) : [];
}

/** "Structural Member1[2]": how a member is named in the selection boxes. */
export function memberLabel(part: PartDoc | null, key: string, members: WeldMember[] = currentMembers(part)): string {
  const m = members.find((x) => x.key === key);
  const f = part?.features.find((x) => key.startsWith(`${x.id}:`));
  if (!m || !f) return f ? `${f.name}[?]` : '(missing)';
  const n = members.filter((x) => x.featureId === m.featureId).indexOf(m) + 1;
  return `${f.name}[${n}]`;
}

/** The draft a Weldments button opens, or null when the button did its work straight away. */
export function weldDraft(part: PartDoc, kind: WeldKind): Feature | null {
  const s = getState();
  const id = newId('f');
  switch (kind) {
    case 'weldment': {
      if (part.features.some((f) => f.type === 'weldment')) {
        toast('This part is already a weldment. Add members with Structural Member.');
        return null;
      }
      commitDoc(withWeldment(part), { sel: [] });
      toast('Weldment added. Sketch the frame as lines, then click Structural Member.');
      return null;
    }
    case 'structuralMember': {
      const sketchIds = s.sel.flatMap((x) => (x.k === 'feature' && part.features.find((f) => f.id === x.id)?.type === 'sketch' ? [x.id] : []));
      const profile = lastProfile ?? (s.unit === 'in' ? libraryProfile('ansi', 'squareTube', '2 x 2 x 0.25') : libraryProfile('iso', 'squareTube', '40 x 40 x 4'));
      return { type: 'structuralMember', id, name: featureName(part, 'structuralMember'), profile: structuredClone(profile), sketchIds, corner: 'miter', gap: 0, angle: 0, anchor: 'c' };
    }
    case 'trimExtend':
      return { type: 'trimExtend', id, name: featureName(part, 'trimExtend'), corner: 'trim', bodies: [], boundary: null, gap: 0 };
    case 'endCap':
      return { type: 'endCap', id, name: featureName(part, 'endCap'), ends: [], thickness: s.unit === 'in' ? 3.175 : 3, direction: 'outward', inset: 0 };
    case 'gusset':
      return { type: 'gusset', id, name: featureName(part, 'gusset'), faces: facesOfSel().slice(0, 2), profile: 'triangular', d1: s.unit === 'in' ? 50.8 : 50, d2: s.unit === 'in' ? 50.8 : 50, d3: s.unit === 'in' ? 12.7 : 10, chamfer: 0, thickness: s.unit === 'in' ? 6.35 : 6, side: 'mid', offset: 0 };
  }
}

function withWeldment(part: PartDoc): PartDoc {
  if (part.features.some((f) => f.type === 'weldment')) return part;
  const w: WeldmentFeature = { type: 'weldment', id: newId('f'), name: 'Weldment' };
  return { ...part, features: [w, ...part.features], ...(part.rollback !== undefined ? { rollback: part.rollback + 1 } : {}) };
}

/** On OK of a weldment feature: the Weldment feature goes first in the tree, like SolidWorks, and a new frame gets a fitting material. */
export function finishWeldFeature(part: PartDoc, draft: Feature): PartDoc {
  if (!(WELD_KINDS as string[]).includes(draft.type)) return part;
  let next = withWeldment(part);
  if (draft.type === 'structuralMember') {
    lastProfile = structuredClone(draft.profile);
    const first = !part.features.some((f) => f.type === 'structuralMember' && f.id !== draft.id);
    const s = getState();
    const mat = s.project.materials.find((m) => m.name === part.material);
    const want = draft.profile.std === 'wood' ? 'Pine' : 'Steel';
    // A new part starts as plywood, which no tube or 2x4 is made of.
    if (first && mat?.kind === 'sheet' && s.project.materials.some((m) => m.name === want)) next = { ...next, material: want };
    // The first members of an empty part: bring the whole frame into view.
    if (!getBuilt({ ...part, features: part.features.filter((f) => f.id !== draft.id) })?.shape) setTimeout(() => viewBus.emit({ t: 'fit' }), 60);
  }
  return next;
}

const toggle = <T>(list: T[], item: T): T[] => (list.some((x) => JSON.stringify(x) === JSON.stringify(item)) ? list.filter((x) => JSON.stringify(x) !== JSON.stringify(item)) : [...list, item]);

/** A click on a sketch (in the view or the tree) while Structural Member is open. */
export function weldTreePick(draft: Feature, f: Feature): Partial<Feature> | null {
  if (draft.type !== 'structuralMember' || f.type !== 'sketch') return null;
  return { sketchIds: draft.sketchIds.includes(f.id) ? draft.sketchIds.filter((x) => x !== f.id) : [...draft.sketchIds, f.id] } as Partial<Feature>;
}

/** A click in the view while a weldment PropertyManager is open. Returns the change to the draft, or null when the click was no use. */
export function weldPick(draft: Feature, slot: string, sel: Sel, face: FaceSig | null, edge: EdgeSig | null): Partial<Feature> | null {
  const part = workPart();
  const at = face?.p ?? edge?.m ?? null;
  switch (draft.type) {
    case 'structuralMember': {
      const f = sel.k === 'feature' ? part?.features.find((x) => x.id === sel.id) : undefined;
      return f ? weldTreePick(draft, f) : null;
    }
    case 'trimExtend': {
      if (slot === 'boundaryFace') {
        if (sel.k === 'geo' && sel.ref.t === 'plane' && sel.ref.plane.kind === 'std') {
          const fr = STD_FRAMES[sel.ref.plane.which];
          return { boundary: { t: 'face', sig: { kind: 'plane', p: fr.o, n: fr.n } } } as Partial<Feature>;
        }
        if (face?.kind === 'plane') return { boundary: { t: 'face', sig: face } } as Partial<Feature>;
        toast('Click a flat face or a plane to trim to.');
        return null;
      }
      const m = at ? memberAt(currentMembers(part), at) : null;
      if (!m) {
        toast('Click a structural member.');
        return null;
      }
      if (slot === 'boundary') return { boundary: { t: 'body', key: m.key }, bodies: draft.bodies.filter((k) => k !== m.key) } as Partial<Feature>;
      if (draft.boundary?.t === 'body' && draft.boundary.key === m.key) return null;
      return { bodies: toggle(draft.bodies, m.key) } as Partial<Feature>;
    }
    case 'endCap': {
      const hit = face ? memberEndAt(currentMembers(part), face) : null;
      if (!hit) {
        toast('Click the flat end of a structural member.');
        return null;
      }
      return { ends: toggle(draft.ends, { key: hit.item.key, end: hit.end }) } as Partial<Feature>;
    }
    case 'gusset': {
      if (face?.kind !== 'plane') return null;
      const has = draft.faces.some((x) => JSON.stringify(x) === JSON.stringify(face));
      return { faces: has ? draft.faces.filter((x) => JSON.stringify(x) !== JSON.stringify(face)) : [...draft.faces, face].slice(-2) } as Partial<Feature>;
    }
    default:
      return null;
  }
}

/** Faces the open weldment command has picked, to light up in the view. */
export function weldMarks(d: Feature, path: Id[]): Sel[] {
  const faces = (list: FaceSig[]): Sel[] => list.map((sig) => ({ k: 'geo', path, ref: { t: 'face', sig } }));
  if (d.type === 'gusset') return faces(d.faces);
  if (d.type === 'trimExtend' && d.boundary?.t === 'face') return faces([d.boundary.sig]);
  return [];
}

/** Weldment commands that want flat faces: thin members make faces hard to hit between their edges, so edges and corners are left out. */
export function weldFilter(cmd: { t: string; draft?: Feature; slot?: string } | null): 'face' | undefined {
  if (cmd?.t !== 'feature' || !cmd.draft) return undefined;
  const t = cmd.draft.type;
  return t === 'gusset' || t === 'endCap' || t === 'trimExtend' ? 'face' : undefined;
}

export const isWeldDraft = (f: Feature): f is WeldFeature => (WELD_KINDS as string[]).includes(f.type);

/** The weldment cut list of a part: identical pieces grouped, with length and end angles. */
export function weldRows(part: PartDoc | null): WeldCutRow[] {
  if (!part) return [];
  const unit = getState().unit;
  return weldCutList(weldPieces(getBuilt(part)?.weld, (v) => formatLength(v, unit)));
}

export function exportWeldCutList(part: PartDoc): void {
  const unit = getState().unit;
  const csv = weldCutListCsv(weldRows(part), (v) => formatLength(v, unit), part.material);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `${part.name.replace(/[\\/:*?"<>|]+/g, '_')} weldment cut list.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
