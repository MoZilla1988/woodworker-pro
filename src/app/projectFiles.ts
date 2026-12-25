// Keeping projects safe: Save, Save As, Open, New Project, the list of recent
// projects, and whether the open project has changes that are not in its file.
//
// Two things happen side by side:
//  - A copy of every project is kept in this browser as you work (IndexedDB),
//    so nothing is lost by closing the tab, and File > Open Recent can bring
//    any of them back.
//  - Save writes the project to a real file on the computer (.wwp.json). In
//    Chrome and Edge the app can write over the same file each time; Safari
//    and Firefox cannot do that, so there every save downloads a fresh copy.
//
// The names 'woodworker-pro' below are the app's first name and are kept on
// purpose so earlier work is still found.

import { useSyncExternalStore } from 'react';
import { isProject, newId, newProject, type Id, type Project } from '../lib/doc';
import { fileNameFor, nameFromFile, normalizeProject, parseProjectFile, readProject, serializeProject } from '../lib/projectFile';
import { download, pickFile } from './files';
import { autosaveOverflowed, getState, loadProject, setState, subscribe, toast } from './store';

// ---------------------------------------------------------------- browser file access (Chrome, Edge)

interface Writable {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}
export interface FileHandle {
  name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<Writable>;
  queryPermission?(o: { mode: 'readwrite' }): Promise<string>;
  requestPermission?(o: { mode: 'readwrite' }): Promise<string>;
}
interface PickerOptions {
  suggestedName?: string;
  types: { description: string; accept: Record<string, string[]> }[];
}
interface PickerWindow {
  showSaveFilePicker?(o: PickerOptions): Promise<FileHandle>;
  showOpenFilePicker?(o: PickerOptions): Promise<FileHandle[]>;
}
const pickers = (): PickerWindow => (typeof window === 'undefined' ? {} : (window as unknown as PickerWindow));
const TYPES: PickerOptions['types'] = [{ description: 'Liquidworks project', accept: { 'application/json': ['.json'] } }];
const aborted = (e: unknown): boolean => (e as { name?: string })?.name === 'AbortError';

/** True where Save can write over the same file (Chrome, Edge). Elsewhere each save is a download. */
export const canSaveInPlace = (): boolean => !!pickers().showSaveFilePicker;

// ---------------------------------------------------------------- what the screen shows

export interface RecentProject {
  id: string;
  name: string;
  /** When it last changed in this browser. */
  updatedAt: number;
  /** When it was last saved to a file (null = never). */
  savedAt: number | null;
  fileName: string | null;
  /** Has changes that are not in its file. */
  dirty: boolean;
  docs: number;
}

export type FilePrompt =
  | { kind: 'unsaved'; what: string; then: () => void }
  | { kind: 'saveName'; name: string; done: (name: string | null) => void }
  | { kind: 'converted'; notes: string[]; fileName: string | null }
  | { kind: 'recent' };

export interface FileStatus {
  id: string;
  /** The file on the computer this project was last saved to or opened from. */
  fileName: string | null;
  savedAt: number | null;
  /** The project has parts in it and changes that are not in a file yet. */
  dirty: boolean;
  recents: RecentProject[];
  prompt: FilePrompt | null;
}

const SESSION_KEY = 'woodworker-pro:session';
const V1_KEY = 'woodworker-pro:autosave';
const V1_DONE_KEY = 'woodworker-pro:v1-converted';

let status: FileStatus = { id: newId('proj'), fileName: null, savedAt: null, dirty: false, recents: [], prompt: null };
/** The file to write over on Save, when the browser allows it. */
let handle: FileHandle | null = null;
/** The project exactly as it is in its file. Anything else on screen counts as unsaved changes. */
let savedRef: Project | null = null;

const listeners = new Set<() => void>();
function set(patch: Partial<FileStatus>): void {
  status = { ...status, ...patch };
  listeners.forEach((l) => l());
}
export const fileStatus = (): FileStatus => status;
export function useFiles<T>(selector: (s: FileStatus) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => selector(status),
  );
}
export const setFilePrompt = (prompt: FilePrompt | null): void => set({ prompt });

const isDirty = (): boolean => getState().project.docs.length > 0 && getState().project !== savedRef;
function refresh(): void {
  const dirty = isDirty();
  if (dirty !== status.dirty) set({ dirty });
}

// ---------------------------------------------------------------- the copy kept in this browser

let dbPromise: Promise<IDBDatabase | null> | null = null;
function db(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open('woodworker-pro', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('meta', { keyPath: 'id' });
        req.result.createObjectStore('data', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

const done = <T>(req: IDBRequest<T>): Promise<T | undefined> =>
  new Promise((resolve) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(undefined);
  });

async function loadRecents(): Promise<void> {
  const d = await db();
  if (!d) return;
  const all = (await done(d.transaction('meta').objectStore('meta').getAll())) as RecentProject[] | undefined;
  set({ recents: (all ?? []).sort((a, b) => b.updatedAt - a.updatedAt) });
}

function writeSession(): void {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ id: status.id, fileName: status.fileName, savedAt: status.savedAt, dirty: isDirty() }));
  } catch {
    // storage blocked: the project is still on screen and Save still works
  }
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let warnedNoBackup = false;
/** Store the open project in this browser's project list now. */
export async function persistNow(): Promise<void> {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = null;
  writeSession();
  const project = getState().project;
  if (!project.docs.length) return;
  const d = await db();
  if (!d) {
    // No project list in this browser and the quick autosave is full: only a saved file keeps the work.
    if (autosaveOverflowed() && !warnedNoBackup) {
      warnedNoBackup = true;
      toast('This project is too big for the automatic backup in this browser. Use File > Save to keep your work.');
    }
    return;
  }
  const meta: RecentProject = { id: status.id, name: project.name, updatedAt: Date.now(), savedAt: status.savedAt, fileName: status.fileName, dirty: isDirty(), docs: project.docs.length };
  const put = async (withHandle: boolean): Promise<boolean> =>
    new Promise((resolve) => {
      try {
        const tx = d.transaction(['meta', 'data'], 'readwrite');
        tx.objectStore('meta').put(meta);
        tx.objectStore('data').put({ id: meta.id, project, handle: withHandle ? handle : null });
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  // Some browsers cannot store the link to the file; the project itself still goes in.
  if (!(await put(true))) await put(false);
  set({ recents: [meta, ...status.recents.filter((r) => r.id !== meta.id)] });
}
function persistSoon(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => void persistNow(), 700);
}

// ---------------------------------------------------------------- loading a project into the app

interface Adopt {
  id?: string;
  handle?: FileHandle | null;
  fileName?: string | null;
  savedAt?: number | null;
  /** The project matches its file exactly. */
  clean: boolean;
  openId?: Id | null;
}

async function adopt(project: Project, a: Adopt): Promise<void> {
  // Keep the browser copy of whatever was open before it is replaced.
  await persistNow();
  loadProject(project);
  const first = a.openId ? getState().project.docs.find((d) => d.id === a.openId) : null;
  if (first) setState({ open: [first.id], active: first.id, tab: first.kind === 'assembly' ? 'Assembly' : first.kind === 'drawing' ? 'Drawing' : 'Features' });
  handle = a.handle ?? null;
  savedRef = a.clean ? getState().project : null;
  set({ id: a.id ?? newId('proj'), fileName: a.fileName ?? null, savedAt: a.savedAt ?? null, dirty: isDirty(), prompt: null });
  await persistNow();
}

/** Run `then` straight away, or after asking what to do with unsaved changes. */
export function guardUnsaved(what: string, then: () => void): void {
  if (!isDirty()) then();
  else set({ prompt: { kind: 'unsaved', what, then } });
}

// ---------------------------------------------------------------- save

function markSaved(h: FileHandle | null, fileName: string): void {
  handle = h;
  savedRef = getState().project;
  set({ fileName, savedAt: Date.now(), dirty: false });
  void persistNow();
}

/** The project name follows the file name, as a SolidWorks document does. */
function rename(name: string): void {
  const p = getState().project;
  if (name && name !== p.name) setState({ project: { ...p, name } });
}

async function writeTo(h: FileHandle): Promise<boolean> {
  try {
    if (h.queryPermission && (await h.queryPermission({ mode: 'readwrite' })) !== 'granted') {
      if (!h.requestPermission || (await h.requestPermission({ mode: 'readwrite' })) !== 'granted') return false;
    }
    const w = await h.createWritable();
    await w.write(serializeProject(getState().project, { id: status.id }));
    await w.close();
    markSaved(h, h.name);
    toast(`Saved to ${h.name}`);
    return true;
  } catch (err) {
    if (!aborted(err)) console.error(err);
    return false;
  }
}

/** Safari and Firefox: the file goes to the Downloads folder. */
function saveByDownload(fileName: string): boolean {
  download(fileName, serializeProject(getState().project, { id: status.id }), 'application/json');
  markSaved(null, fileName);
  toast(`Saved as ${fileName} in your Downloads folder. This browser saves a new copy each time.`);
  return true;
}

const askName = (): Promise<string | null> => new Promise((resolve) => set({ prompt: { kind: 'saveName', name: getState().project.name, done: resolve } }));

/** File > Save As: choose a name and a place. Returns false if it was cancelled. */
export async function saveProjectAs(): Promise<boolean> {
  if (!getState().project.docs.length) {
    toast('There is nothing to save yet. Start a part, an assembly or a drawing first.');
    return false;
  }
  const pick = pickers().showSaveFilePicker;
  if (pick) {
    let h: FileHandle;
    try {
      h = await pick({ suggestedName: fileNameFor(getState().project.name), types: TYPES });
    } catch (err) {
      if (aborted(err)) return false;
      console.error(err);
      return saveNamed();
    }
    // A second file is a project of its own from here on; the first stays in Open Recent as it was.
    if (status.fileName && status.fileName !== h.name) {
      await persistNow();
      set({ id: newId('proj') });
    }
    rename(nameFromFile(h.name));
    if (await writeTo(h)) return true;
    toast('That file could not be written. Try Save As with another name or folder.');
    return false;
  }
  return saveNamed();
}

async function saveNamed(): Promise<boolean> {
  const name = await askName();
  set({ prompt: null });
  if (!name) return false;
  if (status.fileName && fileNameFor(name) !== status.fileName) {
    await persistNow();
    set({ id: newId('proj') });
  }
  rename(name);
  return saveByDownload(fileNameFor(name));
}

/** File > Save: write over the project's file, or ask where to put it the first time. */
export async function saveProject(): Promise<boolean> {
  if (!getState().project.docs.length) {
    toast('There is nothing to save yet. Start a part, an assembly or a drawing first.');
    return false;
  }
  if (handle && (await writeTo(handle))) return true;
  if (!canSaveInPlace() && status.fileName) return saveByDownload(fileNameFor(getState().project.name));
  return saveProjectAs();
}

// ---------------------------------------------------------------- open and new

/** Open a project file that has already been chosen (or dropped on the window). */
export async function openFile(file: File, h: FileHandle | null = null): Promise<void> {
  let text: string;
  try {
    text = await file.text();
  } catch {
    toast('That file could not be read.');
    return;
  }
  const parsed = parseProjectFile(text);
  if (!parsed.ok) {
    toast(parsed.reason);
    return;
  }
  if (parsed.converted) {
    // The old file is left untouched: the converted project is saved under a name of its own.
    await adopt(parsed.project, { clean: false, openId: parsed.openId });
    set({ prompt: { kind: 'converted', notes: parsed.converted, fileName: file.name } });
    return;
  }
  await adopt(parsed.project, { id: parsed.id, handle: h, fileName: file.name, savedAt: file.lastModified || Date.now(), clean: true });
  toast(`Opened ${file.name}`);
}

async function pickAndOpen(): Promise<void> {
  const pick = pickers().showOpenFilePicker;
  if (pick) {
    try {
      const [h] = await pick({ types: TYPES });
      if (h) await openFile(await h.getFile(), h);
      return;
    } catch (err) {
      if (aborted(err)) return;
      console.error(err);
    }
  }
  const file = await pickFile('.json,application/json');
  if (file) await openFile(file);
}

/** File > Open: pick a project file from the computer. */
export function openProject(): void {
  guardUnsaved('open another project', () => void pickAndOpen());
}

/** File > New Project: put the open project away and start an empty one. */
export function startNewProject(): void {
  guardUnsaved('start a new project', () => void adopt(newProject(), { clean: false }));
}

/** Open one of the projects kept in this browser. */
export function openRecent(id: string): void {
  if (id === status.id) {
    set({ prompt: null });
    return;
  }
  guardUnsaved('open another project', () => {
    void (async () => {
      const d = await db();
      const rec = d ? ((await done(d.transaction('data').objectStore('data').get(id))) as { project: unknown; handle?: FileHandle | null } | undefined) : undefined;
      const meta = status.recents.find((r) => r.id === id);
      const parsed = rec ? readProject(rec.project) : null;
      if (!parsed?.ok) {
        toast('That project could not be found in this browser any more.');
        return;
      }
      await adopt(parsed.project, { id, handle: rec?.handle ?? null, fileName: meta?.fileName ?? null, savedAt: meta?.savedAt ?? null, clean: !!meta && !meta.dirty });
    })();
  });
}

/** Take a project off the recent list and out of this browser. Files on the computer are never touched. */
export async function removeRecent(id: string): Promise<void> {
  const d = await db();
  if (d) {
    await new Promise<void>((resolve) => {
      const tx = d.transaction(['meta', 'data'], 'readwrite');
      tx.objectStore('meta').delete(id);
      tx.objectStore('data').delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    });
  }
  set({ recents: status.recents.filter((r) => r.id !== id) });
}

// ---------------------------------------------------------------- start-up

/** A design left in this browser by the first version of the app: bring it into this one, once. */
function adoptFirstVersionAutosave(): boolean {
  try {
    if (getState().project.docs.length || localStorage.getItem(V1_DONE_KEY)) return false;
    const raw = localStorage.getItem(V1_KEY);
    if (!raw) return false;
    const parsed = parseProjectFile(raw);
    localStorage.setItem(V1_DONE_KEY, new Date().toISOString());
    if (!parsed.ok || !parsed.converted || !parsed.project.docs.length) return false;
    void adopt(parsed.project, { clean: false, openId: parsed.openId }).then(() => set({ prompt: { kind: 'converted', notes: parsed.converted!, fileName: null } }));
    return true;
  } catch {
    return false;
  }
}

let started = false;
/** Call once when the app starts. */
export function initProjectFiles(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  let sessionClean = false;
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as { id?: string; fileName?: string | null; savedAt?: number | null; dirty?: boolean } | null;
    if (s?.id) {
      status = { ...status, id: s.id, fileName: s.fileName ?? null, savedAt: s.savedAt ?? null };
      sessionClean = !s.dirty && !!s.savedAt;
      if (sessionClean) savedRef = getState().project;
    }
  } catch {
    // start fresh
  }
  status = { ...status, dirty: isDirty() };

  let prev = getState();
  subscribe(() => {
    const s = getState();
    if (s.project !== prev.project) {
      // Loading the geometry kernel re-solves the mates; that is not a change the person made.
      if (prev.kernel !== 'ready' && s.kernel === 'ready' && savedRef === prev.project) savedRef = s.project;
      refresh();
      persistSoon();
    }
    prev = s;
  });

  void (async () => {
    await loadRecents();
    // Pick the link to the file back up after a reload, so Save keeps writing to the same file.
    const d = await db();
    const rec = d ? ((await done(d.transaction('data').objectStore('data').get(status.id))) as { handle?: FileHandle | null; project?: unknown } | undefined) : undefined;
    if (rec?.handle && !handle) handle = rec.handle;
    // A project too big for the quick autosave lives only in the project list: bring that copy back,
    // unless work has already started in this window.
    if (autosaveOverflowed() && rec && isProject(rec.project) && rec.project.docs.length && !getState().project.docs.length) {
      loadProject(normalizeProject(rec.project as unknown as Record<string, unknown>));
      if (sessionClean) savedRef = getState().project;
      refresh();
      return;
    }
    if (!adoptFirstVersionAutosave()) void persistNow();
  })();

  window.addEventListener('beforeunload', (e) => {
    writeSession();
    if (isDirty()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  // Drop a project file anywhere on the window to open it.
  const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
  window.addEventListener('dragover', (e) => {
    if (hasFiles(e)) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    const file = Array.from(e.dataTransfer!.files).find((f) => /\.json$/i.test(f.name));
    if (file) guardUnsaved('open another project', () => void openFile(file));
    else toast('Drop a Liquidworks project file (.wwp.json) to open it. Use File > Import STEP for CAD files.');
  });
}
