// Appearances: how a face, a part, a component or a whole assembly looks on
// screen (oak, walnut, plywood, paint, brushed steel, chrome, drywall ...).
// The SolidWorks rule for which one wins: a component's appearance in an
// assembly beats the assembly's own, which beats a face's, which beats the
// part's, which beats the look that comes with the part's material.
//
// Appearances are kept in one table on the project (not on the parts), so
// changing how something looks never rebuilds its solid.

import type { AssemblyDoc, Component, Doc, FaceSig, Id, Project } from './doc';
import { faceScore } from './frames';

export type TextureKind = 'oak' | 'walnut' | 'fine' | 'pine' | 'plywood' | 'paintedPly' | 'brushed' | 'drywall' | 'granite' | 'blackGranite';

export const APPEARANCE_GROUPS = ['Wood', 'Painted', 'Metal', 'Stone', 'Wall', 'Generic'] as const;
export type AppearanceGroup = (typeof APPEARANCE_GROUPS)[number];

export interface AppearanceDef {
  id: string;
  name: string;
  group: AppearanceGroup;
  /** Colour when none is chosen. */
  color: string;
  texture?: TextureKind;
  /** How many mm one repeat of the texture covers at scale 1. */
  tile: number;
  roughness: number;
  metalness: number;
  /** Shows the paint colour swatches. */
  paint?: boolean;
  /** Has a grain or brush direction worth turning. */
  grain?: boolean;
}

export const APPEARANCES: AppearanceDef[] = [
  { id: 'oak', name: 'Oak', group: 'Wood', color: '#c9a66b', texture: 'oak', tile: 320, roughness: 0.72, metalness: 0, grain: true },
  { id: 'walnut', name: 'Walnut', group: 'Wood', color: '#7a5434', texture: 'walnut', tile: 360, roughness: 0.68, metalness: 0, grain: true },
  { id: 'maple', name: 'Maple', group: 'Wood', color: '#ecd9b0', texture: 'fine', tile: 300, roughness: 0.7, metalness: 0, grain: true },
  { id: 'cherry', name: 'Cherry', group: 'Wood', color: '#b36f45', texture: 'fine', tile: 300, roughness: 0.68, metalness: 0, grain: true },
  { id: 'pine', name: 'Pine', group: 'Wood', color: '#e9cf8f', texture: 'pine', tile: 340, roughness: 0.75, metalness: 0, grain: true },
  { id: 'plywood', name: 'Plywood', group: 'Wood', color: '#e3c99a', texture: 'plywood', tile: 600, roughness: 0.78, metalness: 0, grain: true },
  { id: 'painted', name: 'Painted (satin)', group: 'Painted', color: '#f4f2ec', tile: 100, roughness: 0.45, metalness: 0, paint: true },
  { id: 'paintedGloss', name: 'Painted (gloss)', group: 'Painted', color: '#f4f2ec', tile: 100, roughness: 0.12, metalness: 0, paint: true },
  { id: 'paintedPlywood', name: 'Painted Plywood', group: 'Painted', color: '#f4f2ec', texture: 'paintedPly', tile: 600, roughness: 0.5, metalness: 0, paint: true, grain: true },
  { id: 'brushedSteel', name: 'Brushed Steel', group: 'Metal', color: '#c9ccd1', texture: 'brushed', tile: 140, roughness: 0.38, metalness: 0.92, grain: true },
  { id: 'chrome', name: 'Chrome (mirror)', group: 'Metal', color: '#ffffff', tile: 100, roughness: 0.02, metalness: 1 },
  { id: 'granite', name: 'Granite', group: 'Stone', color: '#d8d2cb', texture: 'granite', tile: 260, roughness: 0.16, metalness: 0 },
  { id: 'blackGranite', name: 'Black Granite', group: 'Stone', color: '#a3a5ab', texture: 'blackGranite', tile: 260, roughness: 0.12, metalness: 0 },
  { id: 'drywall', name: 'Drywall', group: 'Wall', color: '#f1efe8', texture: 'drywall', tile: 220, roughness: 0.96, metalness: 0, paint: true },
  { id: 'generic', name: 'Generic (any color)', group: 'Generic', color: '#9fb4c7', tile: 100, roughness: 0.6, metalness: 0, paint: true },
];

/** Wall and trim paint colours offered for painted finishes and drywall. */
export const PAINT_COLORS: { name: string; color: string }[] = [
  { name: 'White', color: '#ffffff' },
  { name: 'Off-white', color: '#f1efe8' },
  { name: 'Cream', color: '#f3e9cf' },
  { name: 'Beige', color: '#dccfb4' },
  { name: 'Greige', color: '#c9c2b4' },
  { name: 'Light gray', color: '#cfd2d4' },
  { name: 'Charcoal', color: '#4a4e53' },
  { name: 'Black', color: '#1f2022' },
  { name: 'Navy', color: '#27364f' },
  { name: 'Sky blue', color: '#a9c7dd' },
  { name: 'Sage green', color: '#a9b89b' },
  { name: 'Forest green', color: '#2f5a43' },
  { name: 'Terracotta', color: '#c0704d' },
  { name: 'Barn red', color: '#8e2f2a' },
  { name: 'Mustard', color: '#d2a63c' },
  { name: 'Blush', color: '#e6c3bd' },
];

/** An appearance as applied: which one from the library, and what was changed on it. */
export interface Appearance {
  id: string;
  /** Paint or stain colour; missing = the appearance's own colour. */
  color?: string;
  /** Grain direction, degrees turned from along the part's length. */
  angle?: number;
  /** Texture size: 1 = real size, 2 = twice as coarse. */
  scale?: number;
}

export interface FaceAppearance {
  sig: FaceSig;
  app: Appearance;
}

export interface AppearanceTable {
  /** By part id: the whole part, wherever it is used. */
  parts?: Record<Id, Appearance>;
  /** By part id: single faces of the part. */
  faces?: Record<Id, FaceAppearance[]>;
  /** By "assembly id:component id": one component in one assembly. */
  comps?: Record<string, Appearance>;
  /** By assembly id: everything in the assembly. */
  asms?: Record<Id, Appearance>;
}

export type AppearanceScope = 'face' | 'part' | 'comp' | 'asm';

/** Something clicked for the Appearances command: a component path, and the face if one was hit. */
export interface AppearancePick {
  path: Id[];
  sig?: FaceSig;
}

export const appearanceDef = (id: string): AppearanceDef => APPEARANCES.find((a) => a.id === id) ?? APPEARANCES[0];

const WOODS: [RegExp, string][] = [
  [/plywood|birch|mdf/i, 'plywood'],
  [/oak/i, 'oak'],
  [/walnut/i, 'walnut'],
  [/maple/i, 'maple'],
  [/cherry/i, 'cherry'],
  [/pine|fir|spruce|cedar/i, 'pine'],
];

/** The look that comes with a material: woods and plywood show their grain in the material's colour; others stay a plain colour. */
export function materialAppearance(name: string, color: string): Appearance | undefined {
  const hit = WOODS.find(([re]) => re.test(name));
  return hit ? { id: hit[1], color } : undefined;
}

const table = (p: Project): AppearanceTable => p.appearances ?? {};
export const compKey = (asmId: Id, compId: Id) => `${asmId}:${compId}`;

/** The appearance put on the part itself (not counting its material). */
export const partAppearance = (p: Project, partId: Id): Appearance | undefined => table(p).parts?.[partId];
export const faceAppearances = (p: Project, partId: Id): FaceAppearance[] => table(p).faces?.[partId] ?? [];

const sameFace = (a: FaceSig, b: FaceSig) => faceScore(a, b) < 0.5;

/**
 * The appearance an assembly forces on the part at the end of `path`, if any.
 * The top assembly wins over sub-assemblies, and at each level a component's
 * own appearance wins over the whole assembly's.
 */
export function assemblyOverride(p: Project, asm: AssemblyDoc, path: Id[]): Appearance | undefined {
  const t = table(p);
  let cur: AssemblyDoc | undefined = asm;
  for (const id of path) {
    if (!cur) break;
    const hit = t.comps?.[compKey(cur.id, id)] ?? t.asms?.[cur.id];
    if (hit) return hit;
    const comp: Component | undefined = cur.components.find((c) => c.id === id);
    const next: Doc | undefined = p.docs.find((d) => d.id === comp?.ref);
    cur = next?.kind === 'assembly' ? next : undefined;
  }
  return undefined;
}

/** The part document at the end of a component path. */
export function partAtPath(p: Project, doc: Doc, path: Id[]): Id | null {
  if (doc.kind === 'part') return doc.id;
  let cur: Doc | undefined = doc;
  for (const id of path) {
    if (cur?.kind !== 'assembly') return null;
    const comp: { ref: Id } | undefined = cur.components.find((c) => c.id === id);
    cur = p.docs.find((d) => d.id === comp?.ref);
  }
  return cur?.kind === 'part' ? cur.id : null;
}

const put = <T>(rec: Record<string, T> | undefined, key: string, value: T | null): Record<string, T> => {
  const next = { ...(rec ?? {}) };
  if (value === null) delete next[key];
  else next[key] = value;
  return next;
};

/**
 * Put an appearance on what was picked (or take it off with `app` = null).
 * `doc` is the open part or assembly; in a part, `partId` may name the part
 * being edited in place.
 */
export function applyAppearance(p: Project, doc: Doc, scope: AppearanceScope, picks: AppearancePick[], app: Appearance | null, partId?: Id): Project {
  let t: AppearanceTable = { ...table(p) };
  const partOf = (pick: AppearancePick) => partId ?? partAtPath(p, doc, pick.path);
  if (scope === 'asm') {
    if (doc.kind === 'assembly') t = { ...t, asms: put(t.asms, doc.id, app) };
  } else if (scope === 'comp') {
    if (doc.kind === 'assembly') for (const pick of picks) if (pick.path.length) t = { ...t, comps: put(t.comps, compKey(doc.id, pick.path[0]), app) };
  } else if (scope === 'part') {
    const ids = doc.kind === 'part' || partId ? [partId ?? doc.id] : picks.map(partOf);
    for (const id of ids) if (id) t = { ...t, parts: put(t.parts, id, app) };
  } else {
    for (const pick of picks) {
      const id = partOf(pick);
      const sig = pick.sig;
      if (!id || !sig) continue;
      const rest = (t.faces?.[id] ?? []).filter((f) => !sameFace(f.sig, sig));
      const list = app ? [...rest, { sig, app }] : rest;
      t = { ...t, faces: put(t.faces, id, list.length ? list : null) };
    }
  }
  return { ...p, appearances: t };
}

/** Which appearance each face of a built part gets from the face list: face index -> appearance. */
export function matchFaces(faces: { sig: FaceSig }[], list: FaceAppearance[]): Map<number, Appearance> {
  const out = new Map<number, Appearance>();
  for (const fa of list) {
    let best = -1;
    let bestScore = Infinity;
    faces.forEach((f, i) => {
      const s = faceScore(fa.sig, f.sig);
      if (s < bestScore) {
        bestScore = s;
        best = i;
      }
    });
    if (best >= 0 && Number.isFinite(bestScore)) out.set(best, fa.app);
  }
  return out;
}

/** A copied part keeps the look of the original. */
export function copyPartAppearance(p: Project, fromId: Id, toId: Id): Project {
  const t = table(p);
  const part = t.parts?.[fromId];
  const faces = t.faces?.[fromId];
  if (!part && !faces) return p;
  return { ...p, appearances: { ...t, ...(part ? { parts: { ...t.parts, [toId]: part } } : {}), ...(faces ? { faces: { ...t.faces, [toId]: faces } } : {}) } };
}

/** A short key for caching what was built for an appearance. */
export const appearanceKey = (a: Appearance | undefined): string => (a ? `${a.id}|${a.color ?? ''}|${a.angle ?? 0}|${a.scale ?? 1}` : '-');

export function describeAppearance(a: Appearance | undefined): string {
  if (!a) return 'None';
  const def = appearanceDef(a.id);
  const paint = a.color && def.paint ? PAINT_COLORS.find((c) => c.color.toLowerCase() === a.color!.toLowerCase())?.name : undefined;
  return paint ? `${def.name}, ${paint}` : def.name;
}
