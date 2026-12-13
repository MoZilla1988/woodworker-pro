// The project file (.wwp.json): writing it, and reading it back safely.
//
// The marker `app: 'woodworker-pro'` and the file ending keep the app's first
// name on purpose, so files saved before the rename to Liquidworks still open.
//
// Reading is forgiving. A file may come from an older build (missing lists
// that were added later) or a newer one (feature types this build has never
// heard of). Missing lists are filled in, and anything unknown is kept exactly
// as it is, so opening and saving a file never throws part of it away.

import { convertV1, isV1Project } from './convertV1';
import { DEFAULT_MATERIALS, newId, newSheet, type Doc, type Id, type Project } from './doc';

export const FILE_EXT = '.wwp.json';
export const FILE_APP = 'woodworker-pro';
/** The project layout this build writes. */
export const FILE_VERSION = 2;

export interface ProjectFileInfo {
  /** Stays the same for a project however often it is saved, so the app knows two files are the same project. */
  id?: string;
  savedAt?: number;
}

export function serializeProject(project: Project, info: ProjectFileInfo = {}): string {
  return JSON.stringify({ app: FILE_APP, format: FILE_VERSION, ...(info.id ? { id: info.id } : {}), savedAt: new Date(info.savedAt ?? Date.now()).toISOString(), project });
}

export type ParsedProject =
  | { ok: true; project: Project; id?: string; openId?: Id | null; /** Set when the file came from the first version of the app and was converted. */ converted?: string[] }
  | { ok: false; reason: string };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const KINDS = ['part', 'assembly', 'drawing'];

/**
 * Make a loaded project safe to work with: every list the app walks is there
 * and every document has what the screen needs. Unknown feature types and
 * unknown fields are left alone.
 */
export function normalizeProject(raw: Obj): Project {
  const docs: Doc[] = [];
  const seen = new Set<string>();
  for (const d0 of list<unknown>(raw.docs)) {
    if (!isObj(d0) || typeof d0.id !== 'string' || !KINDS.includes(d0.kind as string) || seen.has(d0.id)) continue;
    seen.add(d0.id);
    const d: Obj = { ...d0, name: typeof d0.name === 'string' && d0.name ? d0.name : 'Untitled' };
    if (d.kind === 'part') {
      d.features = list<unknown>(d.features).filter((f) => isObj(f) && typeof f.id === 'string' && typeof f.type === 'string').map((f) => ((f as Obj).name ? f : { ...(f as Obj), name: String((f as Obj).type) }));
      let configs = list<Obj>(d.configs).filter((c) => isObj(c) && typeof c.id === 'string');
      configs = configs.map((c) => ({ ...c, name: typeof c.name === 'string' ? c.name : 'Default', dims: isObj(c.dims) ? c.dims : {}, suppressed: isObj(c.suppressed) ? c.suppressed : {} }));
      if (!configs.length) configs = [{ id: newId('c'), name: 'Default', dims: {}, suppressed: {} }];
      d.configs = configs;
      if (!configs.some((c) => c.id === d.activeConfig)) d.activeConfig = configs[0].id;
      if (typeof d.material !== 'string') d.material = 'Pine';
      if (typeof d.rollback === 'number') d.rollback = Math.max(0, Math.min(d.rollback, (d.features as unknown[]).length));
    } else if (d.kind === 'assembly') {
      d.components = list<Obj>(d.components)
        .filter((c) => isObj(c) && typeof c.id === 'string' && typeof c.ref === 'string')
        .map((c) => ({ ...c, pos: Array.isArray(c.pos) && c.pos.length === 3 ? c.pos : [0, 0, 0], quat: Array.isArray(c.quat) && c.quat.length === 4 ? c.quat : [0, 0, 0, 1] }));
      d.mates = list<Obj>(d.mates).filter((m) => isObj(m) && typeof m.id === 'string' && isObj(m.a) && isObj(m.b));
      d.explode = list<Obj>(d.explode).filter((s) => isObj(s) && typeof s.id === 'string' && Array.isArray(s.components) && Array.isArray(s.move));
    } else {
      let sheets = list<Obj>(d.sheets).filter((s) => isObj(s) && typeof s.id === 'string');
      sheets = sheets.map((s) => ({ ...s, views: list<Obj>(s.views).map((v) => ({ ...v, dims: list(v.dims) })), annotations: list(s.annotations), tables: list(s.tables) }));
      if (!sheets.length) sheets = [newSheet(1) as unknown as Obj];
      d.sheets = sheets;
      if (!sheets.some((s) => s.id === d.activeSheet)) d.activeSheet = sheets[0].id;
      d.title = { company: '', drawnBy: '', description: '', number: '', revision: 'A', ...(isObj(d.title) ? d.title : {}) };
      if (d.standard !== 'ISO' && d.standard !== 'ANSI') d.standard = 'ISO';
    }
    docs.push(d as unknown as Doc);
  }
  const materials = list<Obj>(raw.materials).filter((m) => isObj(m) && typeof m.name === 'string');
  return {
    ...(raw as unknown as Project),
    version: 2,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : 'Untitled project',
    materials: materials.length ? (materials as unknown as Project['materials']) : DEFAULT_MATERIALS,
    docs,
  };
}

/** Read anything that claims to be a project: a saved file's contents, or the wrapper around one. */
export function readProject(data: unknown): ParsedProject {
  if (!isObj(data)) return { ok: false, reason: 'That file is not a Liquidworks project.' };
  const inner = isObj(data.project) ? data.project : data;
  const id = typeof data.id === 'string' && data.id ? data.id : undefined;
  if (isV1Project(inner)) {
    try {
      const c = convertV1(inner);
      return { ok: true, project: normalizeProject(c.project as unknown as Obj), openId: c.openId, converted: c.notes };
    } catch {
      return { ok: false, reason: 'That file is from the earlier version of the app and could not be converted.' };
    }
  }
  if (!Array.isArray(inner.docs)) return { ok: false, reason: 'That file is not a Liquidworks project.' };
  if (typeof inner.version === 'number' && inner.version > FILE_VERSION) return { ok: false, reason: 'That project was saved by a newer version of Liquidworks. Reload this page to get the latest version, then open it again.' };
  return { ok: true, project: normalizeProject(inner), id };
}

export function parseProjectFile(text: string): ParsedProject {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'That file could not be read. It may be damaged or not a Liquidworks project.' };
  }
  return readProject(data);
}

/** "Cabinet.wwp.json" -> "Cabinet". */
export const nameFromFile = (fileName: string): string => fileName.replace(/(\.wwp)?\.json$/i, '').trim() || 'Untitled project';

/** A file name that is safe on both Mac and Windows. */
export const fileNameFor = (projectName: string): string => `${(projectName.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/[. ]+$/, '').trim() || 'Untitled project').slice(0, 120)}${FILE_EXT}`;
