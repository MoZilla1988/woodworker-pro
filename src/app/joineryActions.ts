// What the Joinery buttons do: pick two parts, choose a joint, set its sizes.
// While the PropertyManager is open the joint is shown live; OK keeps it as
// one undo step.

import { resolvePath } from '../lib/assembly';
import { findAssembly, newId, type AssemblyDoc, type Id, type JointFeature, type PartDoc, type Project } from '../lib/doc';
import { evalJoint, jointName, shouldSwap, syncJoints, type Joint, type JointKind, type JointParams } from '../lib/joinery';
import { getBuiltBase } from './built';
import { commit, commitFrom, getState, replaceDoc, samePath, setState, toast, transient, type Command } from './store';

type JointCmd = Extract<Command, { t: 'joint' }>;

/** The project to go back to on Cancel (and the start of the undo step). */
let undoBase: Project | null = null;
/** The project the joint being made is applied to. */
let before: Project | null = null;
let draftId: Id | null = null;

const asmOf = (p: Project = getState().project): AssemblyDoc | null => findAssembly(p, getState().active) ?? null;

/** The id of the joint the open PropertyManager is making or editing. */
export const currentJointId = (): Id | null => {
  const c = getState().cmd;
  return c?.t === 'joint' ? (c.editing ?? draftId) : null;
};

function reset(): void {
  undoBase = null;
  before = null;
  draftId = null;
}

/** Show the joint as set in the PropertyManager right now. */
function apply(cmd: JointCmd): void {
  const s = getState();
  const base = before ?? s.project;
  const asm = asmOf(base);
  if (!asm) return;
  if (cmd.picks.length < 2) {
    // Not enough picked: show the assembly without the joint being made.
    if (undoBase && !cmd.editing) {
      transient(undoBase);
      reset();
    }
    return;
  }
  before = base;
  undoBase ??= base;
  const id = cmd.editing ?? (draftId ??= newId('j'));
  const joints = asm.joints ?? [];
  const old = joints.find((j) => j.id === id);
  const others = joints.filter((j) => j.id !== id);
  const joint: Joint = {
    id,
    name: old && old.kind === cmd.kind ? old.name : jointName({ ...asm, joints: others }, cmd.kind),
    kind: cmd.kind,
    a: cmd.picks[0],
    b: cmd.picks[1],
    params: cmd.params,
    ...(cmd.flip ? { flip: true } : {}),
    ...(old?.suppressed ? { suppressed: true } : {}),
  };
  const next = replaceDoc(base, { ...asm, joints: old ? joints.map((j) => (j.id === id ? joint : j)) : [...joints, joint] });
  transient(syncJoints(next, getBuiltBase));
}

const show = (cmd: JointCmd): void => {
  setState({ cmd, sel: cmd.picks.map((p) => ({ k: 'comp' as const, path: p })) });
  apply(cmd);
};

/** Joinery button: starts with whatever parts are already selected. */
export function startJoint(kind: JointKind = 'dado'): void {
  const s = getState();
  if (!asmOf() || s.context) {
    toast('Joints are made in an assembly. Open the assembly, then pick two parts.');
    return;
  }
  const pre: Id[][] = [];
  for (const x of s.sel) if ((x.k === 'comp' || x.k === 'geo') && x.path.length && !pre.some((p) => samePath(p, x.path))) pre.push(x.path);
  reset();
  setState({ cmd: { t: 'joint', picks: [], kind, params: {}, flip: false }, leftTab: 'pm', sel: [] });
  for (const p of pre.slice(0, 2)) addJointPick(p);
}

/** A click on a part while the Joint PropertyManager is open. */
export function addJointPick(path: Id[]): void {
  const s = getState();
  const cmd = s.cmd;
  const asm = asmOf();
  if (cmd?.t !== 'joint' || !asm || !path.length) return;
  if (cmd.picks.some((p) => samePath(p, path))) {
    removeJointPick(cmd.picks.findIndex((p) => samePath(p, path)));
    return;
  }
  if (cmd.picks.length >= 2) {
    toast('Two parts are already picked. Click the × beside one to change it.');
    return;
  }
  if (!resolvePath(s.project, asm, path)) {
    toast('Pick a part (open a sub-assembly in the tree to pick a part inside it).');
    return;
  }
  let picks = [...cmd.picks, path];
  // The part that butts into the other is the one that gets the tenon or tongue.
  if (picks.length === 2 && cmd.kind !== 'cut' && shouldSwap(before ?? s.project, asmOf(before ?? s.project) ?? asm, picks[0], picks[1], getBuiltBase)) picks = [picks[1], picks[0]];
  show({ ...cmd, picks });
}

export function removeJointPick(i: number): void {
  const cmd = getState().cmd;
  if (cmd?.t !== 'joint') return;
  show({ ...cmd, picks: cmd.picks.filter((_, j) => j !== i) });
}

export function setJointDraft(patch: { kind?: JointKind; params?: JointParams; flip?: boolean; swap?: boolean }): void {
  const cmd = getState().cmd;
  if (cmd?.t !== 'joint') return;
  const next: JointCmd = { ...cmd, kind: patch.kind ?? cmd.kind, flip: patch.flip ?? cmd.flip, params: patch.kind && patch.kind !== cmd.kind ? {} : (patch.params ?? cmd.params) };
  if (patch.swap && next.picks.length === 2) next.picks = [next.picks[1], next.picks[0]];
  show(next);
}

/** Why the joint in the PropertyManager cannot be made, if it cannot. */
export function jointDraftError(): string | null {
  const s = getState();
  const asm = asmOf();
  const j = asm?.joints?.find((x) => x.id === currentJointId());
  if (!asm || !j) return null;
  return evalJoint(s.project, asm, j, getBuiltBase).error ?? null;
}

/** The green check: keep the joint and stay ready for the next pair of parts. */
export function okJoint(close = false): void {
  const s = getState();
  const cmd = s.cmd;
  if (cmd?.t !== 'joint') return;
  if (cmd.picks.length === 2) {
    const err = jointDraftError();
    if (err) {
      toast(err);
      return;
    }
    if (undoBase) commitFrom(undoBase);
  } else if (undoBase) transient(undoBase);
  const done = cmd.picks.length < 2 || !!cmd.editing || close;
  reset();
  if (done) setState({ cmd: null, leftTab: 'tree', sel: [] });
  else setState({ cmd: { t: 'joint', picks: [], kind: cmd.kind, params: {}, flip: false }, sel: [] });
}

export function cancelJoint(): void {
  if (undoBase) transient(undoBase);
  reset();
  setState({ cmd: null, leftTab: 'tree', sel: [] });
}

export function editJoint(id: Id): void {
  const s = getState();
  const j = asmOf()?.joints?.find((x) => x.id === id);
  if (!j || s.cmd) return;
  reset();
  undoBase = s.project;
  before = s.project;
  setState({ cmd: { t: 'joint', picks: [j.a, j.b], kind: j.kind, params: j.params, flip: !!j.flip, editing: id }, leftTab: 'pm', sel: [j.a, j.b].map((p) => ({ k: 'comp' as const, path: p })) });
}

function removeJoint(project: Project, asmId: Id, jointId: Id): Project {
  const asm = findAssembly(project, asmId);
  if (!asm?.joints?.some((j) => j.id === jointId)) return project;
  return replaceDoc(project, { ...asm, joints: asm.joints.filter((j) => j.id !== jointId) });
}

export function deleteJoint(id: Id): void {
  const asm = asmOf();
  if (!asm) return;
  commit(removeJoint(getState().project, asm.id, id), { sel: [] });
}

/** Deleting a joint's feature from a part deletes the joint (both halves). */
export function deleteJointOfFeature(f: JointFeature): void {
  const s = getState();
  const next = removeJoint(s.project, f.asmId, f.jointId);
  if (next === s.project) {
    toast('This comes from a joint in an assembly. Delete the joint there.');
    return;
  }
  commit(next, { sel: [] });
  toast('The joint was deleted from both parts.');
}

export function patchJoint(id: Id, patch: Partial<Joint>): void {
  const asm = asmOf();
  if (!asm) return;
  commit(replaceDoc(getState().project, { ...asm, joints: (asm.joints ?? []).map((j) => (j.id === id ? { ...j, ...patch } : j)) }));
}

/**
 * Give one component its own copy of its part, so a joint cut on it does not
 * show up on the other components that used the same part.
 */
export function makeIndependent(compId: Id): void {
  const s = getState();
  const cmd = s.cmd;
  const base = before ?? s.project;
  const asm = asmOf(base);
  const comp = asm?.components.find((c) => c.id === compId);
  const part = base.docs.find((d) => d.id === comp?.ref);
  if (!asm || !comp || part?.kind !== 'part') return;
  let name = `${part.name} (2)`;
  for (let n = 3; base.docs.some((d) => d.name === name); n++) name = `${part.name} (${n})`;
  const copy: PartDoc = { ...structuredClone(part), id: newId('p'), name };
  const withCopy: Project = { ...base, docs: [...base.docs.map((d) => (d.id === asm.id ? { ...asm, components: asm.components.map((c) => (c.id === compId ? { ...c, ref: copy.id, config: undefined } : c)) } : d)), copy] };
  if (cmd?.t === 'joint') {
    undoBase ??= base;
    before = withCopy;
    if (cmd.picks.length < 2) transient(syncJoints(withCopy, getBuiltBase));
    else apply(cmd);
  } else commit(withCopy);
  toast(`This one is now its own part, ${name}.`);
}
