// Edit Appearance: pick faces, parts or components, choose a look from the
// library and see it on the model straight away. OK keeps it (one undo step),
// the red X puts everything back.

import { applyAppearance, assemblyOverride, compKey, faceAppearances, partAppearance, partAtPath, type Appearance, type AppearancePick, type AppearanceScope } from '../lib/appearance';
import { faceScore } from '../lib/frames';
import { activeDoc, commitFrom, getState, setState, toast, type Command, type Sel } from './store';

type AppCmd = Extract<Command, { t: 'appearance' }>;

const cmdNow = (): AppCmd | null => {
  const c = getState().cmd;
  return c?.t === 'appearance' ? c : null;
};

/** The scopes on offer: a part (or a part edited in place) has faces and itself; an assembly adds components and itself. */
export function appearanceScopes(): AppearanceScope[] {
  const doc = activeDoc();
  return doc?.kind === 'assembly' && !getState().context ? ['face', 'part', 'comp', 'asm'] : ['face', 'part'];
}

function samePick(a: AppearancePick, b: AppearancePick, scope: AppearanceScope): boolean {
  if (scope === 'comp') return a.path[0] === b.path[0];
  if (a.path.join('/') !== b.path.join('/')) return false;
  if (scope !== 'face') return true;
  return !!a.sig && !!b.sig && faceScore(a.sig, b.sig) < 0.5;
}

/** What the picked things look like now, to start the form from. */
function currentLook(scope: AppearanceScope, picks: AppearancePick[]): Appearance | null {
  const s = getState();
  const doc = activeDoc();
  if (!doc || doc.kind === 'drawing') return null;
  const first = picks[0];
  const partId = s.context?.partId ?? (doc.kind === 'part' ? doc.id : first ? partAtPath(s.project, doc, first.path) : null);
  if (scope === 'asm') return s.project.appearances?.asms?.[doc.id] ?? null;
  if (scope === 'comp') return (first && s.project.appearances?.comps?.[compKey(doc.id, first.path[0])]) || null;
  if (!partId) return null;
  if (scope === 'face' && first?.sig) {
    const hit = faceAppearances(s.project, partId).find((f) => faceScore(f.sig, first.sig!) < 0.5);
    if (hit) return hit.app;
  }
  return partAppearance(s.project, partId) ?? null;
}

function preview(c: AppCmd): void {
  const s = getState();
  const doc = s.project.docs.find((d) => d.id === s.active);
  if (!doc || doc.kind === 'drawing') return;
  const before = c.before as typeof s.project;
  const project = c.app ? applyAppearance(before, doc, c.scope, c.picks, c.app, s.context?.partId) : before;
  setState({ cmd: c, project });
}

export function startAppearance(): void {
  const s = getState();
  const doc = activeDoc();
  if (!doc || doc.kind === 'drawing') return;
  if (s.sketch) {
    toast('Exit the sketch first, then Edit Appearance.');
    return;
  }
  const asm = doc.kind === 'assembly' && !s.context;
  const faces: AppearancePick[] = s.sel.flatMap((x) => (x.k === 'geo' && x.ref.t === 'face' ? [{ path: x.path, sig: x.ref.sig }] : []));
  const comps: AppearancePick[] = s.sel.flatMap((x) => (x.k === 'comp' ? [{ path: x.path }] : []));
  const scope: AppearanceScope = faces.length ? 'face' : asm ? 'comp' : 'part';
  const picks = faces.length ? faces : comps;
  setState({ cmd: { t: 'appearance', scope, picks, app: currentLook(scope, picks), before: s.project }, leftTab: 'pm', sel: [] });
}

export function setAppearanceScope(scope: AppearanceScope): void {
  const c = cmdNow();
  if (!c || c.scope === scope) return;
  // Faces already clicked still say which part or component is meant.
  const picks = scope === 'face' ? c.picks.filter((p) => p.sig) : c.picks.filter((p, i, all) => all.findIndex((q) => samePick(p, q, scope)) === i);
  preview({ ...c, scope, picks });
}

export function setAppearance(patch: Partial<Appearance> | null): void {
  const c = cmdNow();
  if (!c) return;
  if (!patch) {
    preview({ ...c, app: null });
    return;
  }
  // A different appearance starts from its own colour; the direction and size carry over.
  const base: Appearance = patch.id && patch.id !== c.app?.id ? { id: patch.id, angle: c.app?.angle, scale: c.app?.scale } : (c.app ?? { id: 'oak' });
  const app: Appearance = { ...base, ...patch };
  if (app.color === undefined) delete app.color;
  if (!app.angle) delete app.angle;
  if (!app.scale || app.scale === 1) delete app.scale;
  preview({ ...c, app });
}

/** A click in the view or on a component in the tree while the command is open. */
export function addAppearancePick(sel: Sel): void {
  const c = cmdNow();
  if (!c || c.scope === 'asm') return;
  let pick: AppearancePick | null = null;
  if (sel.k === 'geo' && sel.ref.t === 'face') pick = { path: sel.path, sig: sel.ref.sig };
  else if (sel.k === 'comp' && c.scope !== 'face') pick = { path: sel.path };
  if (!pick) return;
  const had = c.picks.some((p) => samePick(p, pick, c.scope));
  const picks = had ? c.picks.filter((p) => !samePick(p, pick, c.scope)) : [...c.picks, pick];
  // The first thing picked shows what it already has.
  const app = c.app ?? (picks.length === 1 ? currentLook(c.scope, picks) : null);
  preview({ ...c, picks, app });
}

export function removeAppearancePick(i: number): void {
  const c = cmdNow();
  if (c) preview({ ...c, picks: c.picks.filter((_, k) => k !== i) });
}

const needsPick = (c: AppCmd): boolean => {
  const s = getState();
  const partMode = activeDoc()?.kind === 'part' || !!s.context;
  return c.scope === 'face' || c.scope === 'comp' || (c.scope === 'part' && !partMode);
};

export function okAppearance(): void {
  const c = cmdNow();
  if (!c) return;
  if (c.app && needsPick(c) && !c.picks.length) {
    toast(c.scope === 'face' ? 'Click the faces to put the appearance on.' : 'Click the parts to put the appearance on.');
    return;
  }
  commitFrom(c.before as ReturnType<typeof getState>['project']);
  setState({ cmd: null, leftTab: 'tree' });
}

export function cancelAppearance(): void {
  const c = cmdNow();
  if (!c) return;
  setState({ project: c.before as ReturnType<typeof getState>['project'], cmd: null, leftTab: 'tree' });
}

/** Take the appearance off what is picked, so it shows what is underneath again. */
export function removeAppearance(): void {
  const c = cmdNow();
  const s = getState();
  const doc = activeDoc();
  if (!c || !doc || doc.kind === 'drawing') return;
  if (needsPick(c) && !c.picks.length) {
    toast('Click what to take the appearance off first.');
    return;
  }
  const before = c.before as typeof s.project;
  setState({ project: applyAppearance(before, doc, c.scope, c.picks, null, s.context?.partId) });
  commitFrom(before);
  setState({ cmd: null, leftTab: 'tree' });
}

/** Faces to light up while nothing is chosen yet (afterwards the appearance itself shows what is picked). */
export function appearanceMarks(): Sel[] {
  const c = cmdNow();
  if (!c || c.app || c.scope !== 'face') return [];
  return c.picks.flatMap((p) => (p.sig ? [{ k: 'geo', path: p.path, ref: { t: 'face', sig: p.sig } } as Sel] : []));
}

export { assemblyOverride };
