// Commands for Draft, Rib, Dome and the Surfaces tab: the drafts their buttons
// open, and what clicks in the view do while their PropertyManager is open.

import { poseApply, poseInverse, resolvePath } from '../lib/assembly';
import { featureName, findAssembly, newId, type FaceSig, type Feature, type Id, type PartDoc, type PlaneRef } from '../lib/doc';
import { isMoreFeature, type MoreFeature, type MoreFeatureType } from '../lib/more';
import type { Vec3 } from '../lib/quat';
import { getState, workPart, type Sel } from './store';

export type MoreKind = MoreFeatureType;

export const MORE_KINDS: MoreKind[] = ['draft', 'rib', 'dome', 'surfaceExtrude', 'surfaceRevolve', 'surfacePlanar', 'surfaceOffset', 'surfaceTrim', 'surfaceKnit', 'thicken'];

/** Kinds that start from a sketch (the button asks for a plane and opens a sketch when none is selected). */
export const SKETCH_MORE: MoreKind[] = ['rib', 'surfaceExtrude', 'surfaceRevolve', 'surfacePlanar'];

/** Which selection box the clicks in the view fill first. */
export const MORE_SLOT: Record<MoreKind, string> = {
  draft: 'neutral',
  rib: 'sketch',
  dome: 'face',
  surfaceExtrude: 'sketch',
  surfaceRevolve: 'sketch',
  surfacePlanar: 'sketch',
  surfaceOffset: 'faces',
  surfaceTrim: 'tool',
  surfaceKnit: 'surfaces',
  thicken: 'surface',
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const toggle = <T>(list: T[], item: T): T[] => (list.some((x) => same(x, item)) ? list.filter((x) => !same(x, item)) : [...list, item]);

function planeOf(sel: Sel, part: PartDoc | null): PlaneRef | null {
  if (sel.k === 'feature') {
    const f = part?.features.find((x) => x.id === sel.id);
    return f?.type === 'plane' ? { kind: 'plane', featureId: f.id } : null;
  }
  if (sel.k !== 'geo') return null;
  if (sel.ref.t === 'plane') return sel.ref.plane;
  if (sel.ref.t === 'face' && sel.ref.sig.kind === 'plane') return { kind: 'face', sig: sel.ref.sig };
  return null;
}

/** The draft a button opens, using whatever is selected. */
export function moreDraft(part: PartDoc, kind: MoreKind, sketchId: Id | null): MoreFeature {
  const s = getState();
  const id = newId('f');
  const name = featureName(part, kind);
  const faces: FaceSig[] = s.sel.flatMap((x) => (x.k === 'geo' && x.ref.t === 'face' ? [x.ref.sig] : []));
  const sk = part.features.find((f) => f.id === sketchId);
  switch (kind) {
    case 'draft': {
      // SolidWorks order: the neutral plane first, then the faces to draft.
      const neutral = s.sel.length ? planeOf(s.sel[0], part) : null;
      return { type: 'draft', id, name, neutral, faces: neutral ? faces.slice(1) : [], angle: 3 };
    }
    case 'rib':
      return { type: 'rib', id, name, sketchId: sketchId ?? '', thickness: 6, side: 'both', dir: 'parallel' };
    case 'dome':
      return { type: 'dome', id, name, face: faces[0] ?? null, distance: 5 };
    case 'surfaceExtrude':
      return { type: 'surfaceExtrude', id, name, sketchId: sketchId ?? '', end: 'blind', depth: 25 };
    case 'surfaceRevolve': {
      const axis = sk?.type === 'sketch' ? (sk.entities.find((e) => e.type === 'line' && e.construction) ?? sk.entities.find((e) => e.type === 'line')) : undefined;
      return { type: 'surfaceRevolve', id, name, sketchId: sketchId ?? '', axisId: axis?.id ?? '', angle: 360 };
    }
    case 'surfacePlanar':
      return { type: 'surfacePlanar', id, name, sketchId: sketchId ?? '' };
    case 'surfaceOffset':
      return { type: 'surfaceOffset', id, name, faces, distance: 5 };
    case 'surfaceTrim':
      return { type: 'surfaceTrim', id, name, toolSketchId: sketchId ?? '', toolPlane: null, target: null, at: null, mode: 'keep' };
    case 'surfaceKnit':
      return { type: 'surfaceKnit', id, name, surfaces: faces };
    case 'thicken':
      return { type: 'thicken', id, name, surface: faces[0] ?? null, thickness: 3, side: 'one' };
  }
}

/** The slot to start in (Trim Surface skips the tool when a sketch was already selected). */
export const moreStartSlot = (d: MoreFeature): string => (d.type === 'surfaceTrim' && d.toolSketchId ? 'target' : d.type === 'draft' && d.neutral ? 'faces' : MORE_SLOT[d.type]);

/** A click point in the space of the part being modelled (clicks arrive in assembly space when editing in context). */
function localPoint(at: Vec3): Vec3 {
  const s = getState();
  if (!s.context) return at;
  const asm = findAssembly(s.project, s.context.asmId);
  const r = asm ? resolvePath(s.project, asm, s.context.path) : null;
  return r ? poseApply(poseInverse(r.pose), at) : at;
}

/**
 * A click in the view or on the tree while one of these PropertyManagers is
 * open. Returns the change to the draft (and the next selection box), or null
 * when the click is not something this feature can use.
 */
export function morePick(draft: Feature, slot: string, sel: Sel): { patch: Partial<Feature>; slot?: string } | null {
  if (!isMoreFeature(draft)) return null;
  const part = workPart();
  const face: FaceSig | null = sel.k === 'geo' && sel.ref.t === 'face' ? sel.ref.sig : null;
  const picked = sel.k === 'feature' ? part?.features.find((f) => f.id === sel.id) : undefined;
  const sketch = picked?.type === 'sketch' ? picked : null;
  const out = (patch: Partial<MoreFeature>, next?: string) => ({ patch: patch as Partial<Feature>, slot: next });
  switch (draft.type) {
    case 'draft': {
      const plane = planeOf(sel, part);
      if (slot === 'neutral' && plane) return out({ neutral: plane }, 'faces');
      if (face) return out({ faces: toggle(draft.faces, face) });
      return null;
    }
    case 'rib':
    case 'surfaceExtrude':
    case 'surfacePlanar':
      return sketch ? out({ sketchId: sketch.id }) : null;
    case 'surfaceRevolve': {
      if (!sketch) return null;
      const axis = sketch.entities.find((e) => e.type === 'line' && e.construction) ?? sketch.entities.find((e) => e.type === 'line');
      return out({ sketchId: sketch.id, axisId: axis?.id ?? '' });
    }
    case 'dome':
      return face ? out({ face }) : null;
    case 'surfaceOffset':
      return face ? out({ faces: toggle(draft.faces, face) }) : null;
    case 'surfaceTrim': {
      if (sketch) return out({ toolSketchId: sketch.id, toolPlane: null }, 'target');
      if (slot === 'tool') {
        const plane = sel.k === 'feature' || (sel.k === 'geo' && sel.ref.t === 'plane') ? planeOf(sel, part) : null;
        if (plane) return out({ toolPlane: plane, toolSketchId: '' }, 'target');
      }
      if (face && sel.k === 'geo') return out({ target: face, at: sel.at ? localPoint(sel.at) : face.p });
      return null;
    }
    case 'surfaceKnit':
      return face ? out({ surfaces: toggle(draft.surfaces, face) }) : null;
    case 'thicken':
      return face ? out({ surface: face }) : null;
  }
}

/** Faces these features have picked, to light up in the view. */
export function moreMarks(d: Feature): FaceSig[] {
  if (!isMoreFeature(d)) return [];
  switch (d.type) {
    case 'draft':
      return [...(d.neutral?.kind === 'face' ? [d.neutral.sig] : []), ...d.faces];
    case 'dome':
      return d.face ? [d.face] : [];
    case 'surfaceOffset':
      return d.faces;
    case 'surfaceTrim':
      return d.target ? [d.target] : [];
    case 'surfaceKnit':
      return d.surfaces;
    case 'thicken':
      return d.surface ? [d.surface] : [];
    default:
      return [];
  }
}
