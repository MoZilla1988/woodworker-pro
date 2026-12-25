// What the Assembly tab's buttons do: insert components, mates, fix/float,
// hide/show, exploded views.

import { arrangeWidthPicks, instanceLabels, instances, mateEndGeo, mateName, oppositeFace, poseApply, resolvePath, suggestMate, widthFaceLookingAway, wouldLoop } from '../lib/assembly';
import { findAssembly, findDoc, newId, type AssemblyDoc, type Component, type ExplodeStep, type Id, type Mate, type MateEnd, type MateType, type Project } from '../lib/doc';
import { collides } from '../lib/interference';
import type { Quat, Vec3 } from '../lib/quat';
import { getBuilt } from './built';
import { checkPick, endsFromPicks, MATE_SPECS, needsRef, picksOf } from '../lib/mateSpecs';
import { roomInsertPose } from './roomActions';
import { commit, commitDoc, commitFrom, DEFAULT_MATE_OPTS, getState, replaceDoc, setSolveDriver, setState, toast, transient, type MateOpts, type Sel } from './store';

const asmOf = (): AssemblyDoc | null => {
  const s = getState();
  return findAssembly(s.project, s.context?.asmId ?? s.active) ?? null;
};

/** World-space box around everything in an assembly. */
export function assemblyBox(project: Project, asm: AssemblyDoc, explode = 0): { min: Vec3; max: Vec3 } | null {
  let min: Vec3 | null = null;
  let max: Vec3 | null = null;
  for (const inst of instances(project, asm, explode)) {
    const b = getBuilt(inst.part, inst.configId)?.bbox;
    if (!b) continue;
    for (const x of [b.min[0], b.max[0]])
      for (const y of [b.min[1], b.max[1]])
        for (const z of [b.min[2], b.max[2]]) {
          const w = poseApply(inst.pose, [x, y, z]);
          min = min ? [Math.min(min[0], w[0]), Math.min(min[1], w[1]), Math.min(min[2], w[2])] : w;
          max = max ? [Math.max(max[0], w[0]), Math.max(max[1], w[1]), Math.max(max[2], w[2])] : w;
        }
  }
  return min && max ? { min, max } : null;
}

/** Insert Components: the first one is fixed at the origin; later ones land beside what is there. */
export function insertComponent(refId: Id, configId?: Id): void {
  const s = getState();
  const asm = asmOf();
  const doc = findDoc(s.project, refId);
  if (!asm || !doc || doc.kind === 'drawing') return;
  if (wouldLoop(s.project, asm.id, refId)) {
    toast('An assembly cannot be put inside itself.');
    return;
  }
  const first = asm.components.length === 0;
  let pos: Vec3 = [0, 0, 0];
  if (!first) {
    const box = assemblyBox(s.project, asm);
    const own = doc.kind === 'part' ? getBuilt(doc, configId)?.bbox : assemblyBox(s.project, doc);
    const gap = 40;
    pos = [(box?.max[0] ?? 100) + gap - (own?.min[0] ?? 0), 0, 0];
  }
  const comp: Component = { id: newId('c'), ref: refId, pos, quat: [0, 0, 0, 1], ...(configId ? { config: configId } : {}), ...(first ? { fixed: true } : {}) };
  if (asm.room) {
    // In a room a new piece lands in the middle of the floor, ready to be slid to a wall.
    const next = { ...asm, components: [...asm.components, comp] };
    const at = roomInsertPose(replaceDoc(s.project, next), next, comp);
    if (at) comp.pos = at;
  }
  commitDoc({ ...asm, components: [...asm.components, comp] }, { sel: [{ k: 'comp', path: [comp.id] }] });
}

export function patchComponent(id: Id, patch: Partial<Component>): void {
  const asm = asmOf();
  if (!asm) return;
  commitDoc({ ...asm, components: asm.components.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
}

export function deleteComponent(id: Id): void {
  const asm = asmOf();
  if (!asm) return;
  if (asm.room?.walls === id) {
    toast('These are the walls of the room. To change them use Edit Floor Plan or Walls on the Room tab.');
    return;
  }
  commitDoc(
    {
      ...asm,
      components: asm.components.filter((c) => c.id !== id),
      // Mates to it go with it.
      mates: asm.mates.filter((m) => !picksOf(m).some((e) => e.path[0] === id)),
      explode: asm.explode.map((e) => ({ ...e, components: e.components.filter((c) => c !== id) })).filter((e) => e.components.length),
    },
    { sel: [] },
  );
}

/** Move or turn a component while dragging (no undo step until the drag ends). */
export function dragComponent(id: Id, pos: Vec3, quat: Quat): void {
  const s = getState();
  const asm = asmOf();
  if (!asm) return;
  // The dragged component leads: what is mated to it follows.
  setSolveDriver(id);
  try {
    transient(replaceDoc(s.project, { ...asm, components: asm.components.map((c) => (c.id === id ? { ...c, pos, quat } : c)) }), true);
  } finally {
    setSolveDriver(null);
  }
}

/** Does this component now run into any other? (Move Component with Collision Detection.) */
export function componentCollides(id: Id): boolean {
  const s = getState();
  const asm = asmOf();
  if (!asm) return false;
  const all = instances(s.project, asm).flatMap((i) => {
    const built = getBuilt(i.part, i.configId);
    return built?.shape && !i.hidden ? [{ id: i.path.join('/'), built, pose: i.pose, top: i.path[0] }] : [];
  });
  return collides(
    all.filter((x) => x.top === id),
    all.filter((x) => x.top !== id),
  );
}

// ---------------------------------------------------------------- mates

let mateBefore: Project | null = null;
let mateDraftId: Id | null = null;
/** The selection filter as it was before a Width mate switched it to faces (undefined = not switched). */
let filterBefore: ReturnType<typeof getState>['filter'] | undefined;

/** Width only takes faces, so while it is chosen only faces can be picked: no slipping onto an edge of a thin board. */
function faceFilterFor(type: MateType | null): void {
  if (type === 'width') {
    if (filterBefore === undefined) {
      filterBefore = getState().filter;
      setState({ filter: 'face' });
    }
  } else if (filterBefore !== undefined) {
    setState({ filter: filterBefore });
    filterBefore = undefined;
  }
}

type MateCmd = Extract<NonNullable<ReturnType<typeof getState>['cmd']>, { t: 'mate' }>;

export function startMate(): void {
  const asm = asmOf();
  if (!asm) return;
  mateBefore = null;
  mateDraftId = null;
  setState({ cmd: { t: 'mate', picks: [], type: null, value: 10, aligned: false, opts: DEFAULT_MATE_OPTS }, leftTab: 'pm', sel: [] });
}

function writeMate(asm: AssemblyDoc, mate: Mate): void {
  const s = getState();
  const exists = asm.mates.some((m) => m.id === mate.id);
  const next = { ...asm, mates: exists ? asm.mates.map((m) => (m.id === mate.id ? mate : m)) : [...asm.mates, mate] };
  // Start again from where the components were, so changing the mate type does not pile moves up.
  const base = mateBefore ? replaceDoc(mateBefore, { ...(findAssembly(mateBefore, asm.id) ?? asm), mates: next.mates }) : replaceDoc(s.project, next);
  transient(base, true);
}

/** The mate the PropertyManager describes right now, or null while it still needs selections. */
function draftMate(cmd: MateCmd, id: Id): Mate | null {
  const s = getState();
  const asm = asmOf();
  const type = cmd.type;
  if (!asm || !type) return null;
  const ends = endsFromPicks(type, cmd.picks);
  if (!ends) return null;
  // The components as they were before this mate started pulling on them.
  const before = (mateBefore && findAssembly(mateBefore, asm.id)) || asm;
  const geo = (e: MateEnd) => mateEndGeo(mateBefore ?? s.project, before, e, getBuilt);
  // A Width mate with one tab selection only makes sense for a round tab; a flat one waits for its second face.
  if (type === 'width' && !ends.b2 && geo(ends.b)?.t === 'plane') return null;
  const cur = asm.mates.find((m) => m.id === id);
  const name = cur && cur.type === type ? cur.name : mateName({ ...asm, mates: asm.mates.filter((m) => m.id !== id) }, type);
  const mate: Mate = { id, name, type, ...ends, aligned: cmd.aligned };
  const o = cmd.opts;
  if (type === 'distance' || type === 'angle') mate.value = cmd.value;
  if (type === 'limitDistance') Object.assign(mate, { min: Math.min(o.minD, o.maxD), max: Math.max(o.minD, o.maxD) });
  if (type === 'limitAngle') Object.assign(mate, { min: Math.min(o.minA, o.maxA), max: Math.max(o.minA, o.maxA) });
  if (type === 'profileCenter') mate.value = o.offset;
  if (type === 'width' || type === 'slot') {
    const how = o.constraint ?? (type === 'width' ? 'centered' : 'free');
    mate.constraint = how;
    if (how === 'dimension') mate.value = o.amount;
    if (how === 'percent') mate.value = o.percent;
  }
  const ga = geo(ends.a);
  const gb = geo(ends.b);
  const dia = (g: typeof ga) => (g?.t === 'line' && g.r ? Math.round(g.r * 2 * 1000) / 1000 : null);
  if (type === 'gear') mate.ratio = o.ratio ?? [dia(ga) ?? 1, dia(gb) ?? 1];
  if (type === 'linearCoupler') mate.ratio = o.ratio ?? [1, 1];
  if (type === 'rackPinion') mate.value = o.pitchDia ?? dia(gb) ?? 20;
  if (type === 'screw') mate.value = o.pitch;
  if (type === 'gear' || type === 'linearCoupler' || type === 'rackPinion' || type === 'screw') mate.reverse = o.reverse;
  if (needsRef(type)) {
    const pose = (e: MateEnd) => {
      const c = before.components.find((x) => x.id === e.path[0]);
      return { pos: c?.pos ?? ([0, 0, 0] as Vec3), quat: c?.quat ?? ([0, 0, 0, 1] as Quat) };
    };
    const samePicks = cur && cur.a.path[0] === ends.a.path[0] && cur.b.path[0] === ends.b.path[0];
    mate.ref = (samePicks && cur.ref) || { a: pose(ends.a), b: pose(ends.b) };
  }
  return mate;
}

/** Show the mate being made (or put things back while it has too few selections). */
function refreshDraft(cmd: MateCmd): void {
  const asm = asmOf();
  if (!asm) return;
  const s = getState();
  const id = mateDraftId ?? cmd.editing ?? newId('m');
  if (!mateBefore) {
    const mate = draftMate(cmd, id);
    if (!mate) return;
    mateBefore = s.project;
    mateDraftId = id;
    writeMate(asm, mate);
    return;
  }
  const mate = draftMate(cmd, id);
  if (mate) {
    mateDraftId = id;
    writeMate(asm, mate);
  } else transient(mateBefore, true);
}

/** Say so straight away when the new mate cannot hold: an older mate is already keeping this component in place. */
function warnIfConflict(asm: AssemblyDoc, picks: MateEnd[]): void {
  const now = getState();
  const made = mateDraftId ? asmOf()?.mates.find((m) => m.id === mateDraftId) : null;
  if (made && now.mateStatus[asm.id]?.[made.id] === 'conflict') {
    const comps = new Set(picks.map((p) => p.path[0]));
    const rivals = (asmOf()?.mates ?? []).filter((m) => m.id !== made.id && !m.suppressed && picksOf(m).some((e) => comps.has(e.path[0]) && !asm.components.find((c) => c.id === e.path[0])?.fixed));
    toast(`${made.name} cannot hold together with the mates already on these components${rivals.length ? ` (${rivals.slice(0, 4).map((m) => m.name).join(', ')}${rivals.length > 4 ? ' ...' : ''})` : ''}. Delete or suppress the one that holds it in place.`);
  }
}

export function addMatePick(sel: Extract<Sel, { k: 'geo' }>): void {
  const s = getState();
  const asm = asmOf();
  const cmd = s.cmd;
  if (!asm || cmd?.t !== 'mate') return;
  if (!sel.path.length) return;
  const end: MateEnd = { path: sel.path, ref: sel.ref };
  if (cmd.type === 'width') {
    addWidthPick(asm, cmd, end);
    return;
  }
  const problem = checkPick(cmd.type, cmd.picks, end);
  if (problem) {
    toast(problem);
    return;
  }
  const picks = [...cmd.picks, end];
  const geo = (e: MateEnd) => mateEndGeo(s.project, asm, e, getBuilt);
  let type: MateType | null = cmd.type;
  if (!type && picks.length === 2) {
    const ga = geo(picks[0]);
    const gb = geo(picks[1]);
    type = ga && gb ? suggestMate(ga, gb) : 'coincident';
  }
  const spec = type ? MATE_SPECS[type] : null;
  if (spec && picks.length >= spec.min && picks.every((p) => asm.components.find((c) => c.id === p.path[0])?.fixed)) {
    toast('All of these components are fixed, so a mate cannot move any of them. Right-click one and choose Float.');
    setState({ cmd: { ...cmd, picks: cmd.picks } });
    return;
  }
  // Faces that already look the same way are mated aligned; otherwise face to face.
  let aligned = cmd.aligned;
  const pair = type === 'hinge' ? [picks[2], picks[3]] : [picks[0], picks[1]];
  const justPaired = picks.length === (type === 'hinge' ? 4 : 2);
  if (justPaired && pair[0] && pair[1]) {
    const ga = geo(pair[0]);
    const gb = geo(pair[1]);
    aligned = ga?.t === 'plane' && gb?.t === 'plane' ? ga.n[0] * gb.n[0] + ga.n[1] * gb.n[1] + ga.n[2] * gb.n[2] > 0.3 : false;
  }
  const next: MateCmd = { ...cmd, picks, type, aligned };
  setState({ cmd: next });
  refreshDraft(next);
  warnIfConflict(asm, picks);
}

/**
 * Width takes its faces in any order: the drawer's two outside faces then the panels, or the panels first.
 * Each click is kept as it was made; as soon as the faces can be told apart they are sorted into
 * width selections (the opening) and tab selections (the part in the middle), and the mate is shown.
 */
function addWidthPick(asm: AssemblyDoc, cmd: MateCmd, end: MateEnd): void {
  const s = getState();
  const geo = (e: MateEnd) => mateEndGeo(s.project, asm, e, getBuilt);
  // After the faces have sorted themselves out, a further click starts from what was clicked before.
  const before = cmd.loose ?? cmd.picks;
  const same = (a: MateEnd, b: MateEnd) => a.path.join('/') === b.path.join('/') && JSON.stringify(a.ref) === JSON.stringify(b.ref);
  let added = end;
  if (before.some((e) => same(e, end))) {
    // Clicking a face a second time means "and this part's far side too": the way to center on a slab
    // (a countertop) without turning the view to reach its hidden end.
    const r = resolvePath(s.project, asm, end.path);
    const ref = r ? oppositeFace(getBuilt(r.part, r.configId), end.ref) : null;
    if (!ref || before.filter((e) => e.path[0] === end.path[0]).length > 1) return;
    added = { path: end.path, ref };
  }
  const loose = [...before, added];
  const geos = loose.map(geo);
  if (geos.some((g) => !g)) return;
  const plan = arrangeWidthPicks(loose.map((e, i) => ({ comp: e.path[0], geo: geos[i]! })));
  if (!plan.ok && plan.bad) {
    toast(plan.bad);
    return;
  }
  let picks: MateEnd[] = [];
  if (plan.ok) {
    const labels = instanceLabels(s.project, asm);
    const otherSide = (e: MateEnd): MateEnd | null => {
      const r = resolvePath(s.project, asm, e.path);
      const ref = r ? oppositeFace(getBuilt(r.part, r.configId), e.ref) : null;
      return ref ? { path: e.path, ref } : null;
    };
    const width = plan.width.map((i) => loose[i]);
    const name = (e: MateEnd) => labels.get(e.path[0]) ?? 'component';
    // Say what was understood, so a mix-up shows at once.
    toast(plan.on ? `Width: ${name(loose[plan.tab[0]])} is centered on ${name(width[0])}.` : `Width: ${name(loose[plan.tab[0]])} goes between ${width[0].path[0] === width[1].path[0] ? `the two faces of ${name(width[0])}` : `${name(width[0])} and ${name(width[1])}`}.`);
    if (width[0].path[0] !== width[1].path[0]) {
      // The inside face of a panel is often hidden behind the panel itself. If the two faces look the same way,
      // one of them is an outside face: use that panel's other side, so the width is the opening between the two.
      const wrong = widthFaceLookingAway(geo(width[0])!, geo(width[1])!);
      const swap = wrong === null ? null : otherSide(width[wrong]);
      if (wrong !== null && swap) {
        width[wrong] = swap;
        toast(`Used the inside face of ${labels.get(swap.path[0]) ?? 'that component'} (the side that looks at the other one), so the width is the opening between them.`);
      }
    }
    const tab = plan.tab.map((i) => loose[i]);
    // One flat tab face: its other side (usually hidden) is the second one.
    if (tab.length === 1 && geo(tab[0])?.t === 'plane') {
      const far = otherSide(tab[0]);
      if (far) tab.push(far);
    }
    picks = [...width, ...tab];
    if (picks.every((p) => asm.components.find((c) => c.id === p.path[0])?.fixed)) {
      toast('All of these components are fixed, so a mate cannot move any of them. Right-click one and choose Float.');
      return;
    }
  } else if (plan.more) toast(plan.more);
  const next: MateCmd = { ...cmd, picks, loose, aligned: false };
  setState({ cmd: next });
  if (picks.length || mateBefore) refreshDraft(next);
  warnIfConflict(asm, picks);
}

/** Change the mate being made: its type, distance, alignment or any of its other settings. */
export function setMateDraft(patch: { type?: MateType; value?: number; aligned?: boolean; opts?: Partial<MateOpts> }): void {
  const s = getState();
  const cmd = s.cmd;
  if (!asmOf() || cmd?.t !== 'mate') return;
  const next: MateCmd = { ...cmd, ...patch, opts: { ...cmd.opts, ...patch.opts } };
  if (patch.type && patch.type !== cmd.type) {
    // Width, Slot, Hinge and Symmetric each ask for their own set of selections, so start those again.
    const layout = (t: MateType | null) => MATE_SPECS[t ?? 'coincident'].picks.map((p) => p.key).join();
    if (layout(patch.type) !== layout(cmd.type) || cmd.picks.length > MATE_SPECS[patch.type].picks.length) next.picks = [];
    next.loose = undefined;
    // Each mate has its own usual placement and ratio.
    next.opts = { ...next.opts, constraint: undefined, ratio: undefined, pitchDia: undefined };
  }
  setState({ cmd: next });
  if (patch.type) faceFilterFor(patch.type);
  if (!mateBefore && next.picks.length < 2) return;
  refreshDraft(next);
}

/** Take the last selection out of the box again. */
export function removeMatePick(): void {
  const cmd = getState().cmd;
  if (cmd?.t !== 'mate' || !(cmd.picks.length || cmd.loose?.length)) return;
  // Width sorts its faces itself, so there is no "last" one to take back: clear them and pick again.
  const next: MateCmd = cmd.type === 'width' ? { ...cmd, picks: [], loose: [] } : { ...cmd, picks: cmd.picks.slice(0, -1) };
  setState({ cmd: next });
  if (mateBefore) refreshDraft(next);
}

/** The green check: keep the mate and stay in the Mate PropertyManager for the next one. */
export function okMate(close = false): void {
  const s = getState();
  if (s.cmd?.t !== 'mate') return;
  const made = !!mateBefore && mateBefore !== s.project;
  faceFilterFor(null);
  if (mateBefore && mateDraftId) commitFrom(mateBefore);
  mateBefore = null;
  mateDraftId = null;
  if (close || !made) setState({ cmd: null, leftTab: 'tree' });
  else setState({ cmd: { t: 'mate', picks: [], type: null, value: s.cmd.value, aligned: false, opts: { ...s.cmd.opts, constraint: undefined, ratio: undefined, pitchDia: undefined } } });
}

export function cancelMate(): void {
  faceFilterFor(null);
  if (mateBefore) transient(mateBefore, true);
  mateBefore = null;
  mateDraftId = null;
  setState({ cmd: null, leftTab: 'tree' });
}

export function editMate(id: Id): void {
  const asm = asmOf();
  const m = asm?.mates.find((x) => x.id === id);
  if (!asm || !m) return;
  mateBefore = getState().project;
  mateDraftId = id;
  const opts: MateOpts = { ...DEFAULT_MATE_OPTS, constraint: m.constraint, ratio: m.ratio, reverse: !!m.reverse };
  if (m.type === 'limitDistance') Object.assign(opts, { minD: m.min ?? 0, maxD: m.max ?? 0 });
  if (m.type === 'limitAngle') Object.assign(opts, { minA: m.min ?? 0, maxA: m.max ?? 0 });
  if (m.type === 'profileCenter') opts.offset = m.value ?? 0;
  if (m.constraint === 'dimension') opts.amount = m.value ?? 0;
  if (m.constraint === 'percent') opts.percent = m.value ?? 50;
  if (m.type === 'screw') opts.pitch = m.value ?? 1;
  if (m.type === 'rackPinion') opts.pitchDia = m.value;
  const value = m.type === 'distance' || m.type === 'angle' ? (m.value ?? 10) : 10;
  setState({ cmd: { t: 'mate', picks: picksOf(m), type: m.type, value, aligned: !!m.aligned, editing: id, opts }, leftTab: 'pm', sel: [] });
  faceFilterFor(m.type);
}

export function deleteMate(id: Id): void {
  const asm = asmOf();
  if (!asm) return;
  commitDoc({ ...asm, mates: asm.mates.filter((m) => m.id !== id) }, { sel: [] });
}

export function patchMate(id: Id, patch: Partial<Mate>): void {
  const asm = asmOf();
  if (!asm) return;
  commitDoc({ ...asm, mates: asm.mates.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
}

// ---------------------------------------------------------------- exploded view

export function setExplode(steps: ExplodeStep[]): void {
  const asm = asmOf();
  if (!asm) return;
  commitDoc({ ...asm, explode: steps });
}

/** One step per component, each moved straight out from the middle of the assembly. */
export function autoExplode(): void {
  const s = getState();
  const asm = asmOf();
  if (!asm) return;
  const box = assemblyBox(s.project, asm);
  if (!box) return;
  const centre: Vec3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
  const size = Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]);
  const steps: ExplodeStep[] = [];
  asm.components.forEach((c) => {
    if (c.fixed || c.suppressed) return;
    const doc = findDoc(s.project, c.ref);
    const own = doc?.kind === 'part' ? getBuilt(doc, c.config)?.bbox : doc?.kind === 'assembly' ? assemblyBox(s.project, doc) : null;
    if (!own) return;
    const mid = poseApply({ pos: c.pos, quat: c.quat }, [(own.min[0] + own.max[0]) / 2, (own.min[1] + own.max[1]) / 2, (own.min[2] + own.max[2]) / 2]);
    const d: Vec3 = [mid[0] - centre[0], mid[1] - centre[1], mid[2] - centre[2]];
    // Move along the axis it is furthest out on (up if it sits dead centre).
    let axis = 1;
    if (Math.abs(d[0]) > Math.abs(d[axis])) axis = 0;
    if (Math.abs(d[2]) > Math.abs(d[axis])) axis = 2;
    const move: Vec3 = [0, 0, 0];
    move[axis] = (d[axis] < 0 ? -1 : 1) * Math.max(60, size * 0.6);
    steps.push({ id: newId('x'), name: `Explode Step${steps.length + 1}`, components: [c.id], move });
  });
  commitDoc({ ...asm, explode: steps });
  animateExplode(1);
}

let explodeAnim: number | null = null;
/** Animate the exploded view open (1) or closed (0). */
export function animateExplode(to: number, ms = 900): void {
  if (explodeAnim !== null) cancelAnimationFrame(explodeAnim);
  const from = getState().explodeT;
  const start = performance.now();
  const step = () => {
    const t = Math.min(1, (performance.now() - start) / ms);
    const e = t * t * (3 - 2 * t);
    setState({ explodeT: from + (to - from) * e });
    explodeAnim = t < 1 ? requestAnimationFrame(step) : null;
  };
  step();
}

export { commit };
