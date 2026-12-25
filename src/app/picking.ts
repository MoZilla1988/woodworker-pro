// Routes a click in the 3D view (or on the feature tree) to whatever is
// waiting for it: the open PropertyManager's selection box, or plain selection.

import { picksOf } from '../lib/mateSpecs';
import { featureName, findAssembly, newId, type EdgeSig, type FaceSig, type Feature, type Id, type PlaneRef } from '../lib/doc';
import { frameFor, to2 } from '../lib/frames';
import { poseApply, poseInverse, resolvePath } from '../lib/assembly';
import { addPoint, emptySketch } from '../lib/sketch/edit';
import { featureOf, insertFeature, startSketch } from './actions';
import { getBuilt } from './built';
import { addMatePick } from './assemblyActions';
import { sheetPick } from './sheetActions';
import { addJointPick } from './joineryActions';
import { addAppearancePick, appearanceMarks } from './appearanceActions';
import { openingPick } from './roomActions';
import { moreMarks, morePick } from './moreActions';
import { isWeldDraft, weldMarks, weldPick, weldTreePick } from './weldActions';
import { getState, replaceDoc, sameSel, select, setState, toast, workPart, type Sel } from './store';

const sameSig = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const toggle = <T>(list: T[], item: T): T[] => (list.some((x) => sameSig(x, item)) ? list.filter((x) => !sameSig(x, item)) : [...list, item]);

function planeOf(sel: Sel): PlaneRef | null {
  if (sel.k === 'feature') {
    const f = featureOf(workPart(), sel.id);
    return f?.type === 'plane' ? { kind: 'plane', featureId: f.id } : null;
  }
  if (sel.k !== 'geo') return null;
  if (sel.ref.t === 'plane') return sel.ref.plane;
  if (sel.ref.t === 'face' && sel.ref.sig.kind === 'plane') return { kind: 'face', sig: sel.ref.sig };
  return null;
}

/** Is this selection on the part being modelled (not on another component)? */
function onWorkPart(sel: Sel): boolean {
  if (sel.k !== 'geo') return true;
  const s = getState();
  if (!s.context) return sel.path.length === 0;
  return sel.path.join('/') === s.context.path.join('/');
}

function setDraft(patch: Partial<Feature>, slot?: string): void {
  const s = getState();
  if (s.cmd?.t !== 'feature') return;
  setState({ cmd: { ...s.cmd, draft: { ...s.cmd.draft, ...patch } as Feature, slot: slot ?? s.cmd.slot } });
}

/** A click on a face while placing Hole Wizard holes: start the position sketch there, or add a point to it. */
function holeClick(sel: Extract<Sel, { k: 'geo' }>): void {
  const s = getState();
  const part = workPart();
  if (s.cmd?.t !== 'feature' || (s.cmd.draft.type !== 'hole' && s.cmd.draft.type !== 'formTool') || !part || sel.ref.t !== 'face' || sel.ref.sig.kind !== 'plane' || !sel.at) {
    toast(s.cmd?.t === 'feature' && s.cmd.draft.type === 'formTool' ? 'Click a flat face of the sheet where the forming tool should go.' : 'Click a flat face where the hole should go.');
    return;
  }
  const draft = s.cmd.draft;
  // The click is in assembly space when a part is edited in context.
  let at = sel.at;
  if (s.context) {
    const asm = findAssembly(s.project, s.context.asmId);
    const r = asm ? resolvePath(s.project, asm, s.context.path) : null;
    if (r) at = poseApply(poseInverse(r.pose), at);
  }
  const frame = frameFor(sel.ref.sig.p, sel.ref.sig.n);
  const [x, y] = to2(frame, at);
  const existing = featureOf(part, draft.sketchId);
  if (existing?.type === 'sketch') {
    const [sk] = addPoint(existing, { x, y });
    setState({ project: replaceDoc(s.project, { ...part, features: part.features.map((f) => (f.id === sk.id ? sk : f)) }) });
    return;
  }
  let sk = emptySketch(newId('f'), featureName(part, 'sketch'), { kind: 'face', sig: sel.ref.sig });
  [sk] = addPoint(sk, { x, y });
  setState({ project: replaceDoc(s.project, insertFeature(part, sk)) });
  setDraft({ sketchId: sk.id });
}

/** A click in the 3D view. */
export function handlePick(sel: Sel | null, additive: boolean): void {
  const s = getState();
  const cmd = s.cmd;
  if (!cmd) {
    select(sel, additive);
    return;
  }
  if (!sel) {
    if (!additive && (cmd.t === 'place' || cmd.t === 'clearance' || cmd.t === 'scenes')) select(null);
    return;
  }
  switch (cmd.t) {
    case 'sketchPlane': {
      const plane = onWorkPart(sel) ? planeOf(sel) : null;
      if (plane) startSketch(plane, cmd.tool, cmd.then);
      else toast('Pick a plane or a flat face to sketch on.');
      return;
    }
    case 'mate':
      if (sel.k === 'geo') addMatePick(sel);
      return;
    case 'joint':
      if (sel.k === 'geo' || sel.k === 'comp') addJointPick(sel.path);
      return;
    case 'appearance':
      addAppearancePick(sel);
      return;
    case 'opening':
      openingPick(sel);
      return;
    case 'place':
    case 'clearance':
    case 'scenes':
      // These stay open while pieces are picked and moved.
      select(sel, additive);
      return;
    case 'measure':
      if (sel.k === 'geo') {
        const picks = cmd.picks.some((p) => sameSel(p, sel)) ? cmd.picks.filter((p) => !sameSel(p, sel)) : [...cmd.picks.slice(-1), sel];
        setState({ cmd: { ...cmd, picks } });
      }
      return;
    case 'feature': {
      const d = cmd.draft;
      const face: FaceSig | null = sel.k === 'geo' && sel.ref.t === 'face' && onWorkPart(sel) ? sel.ref.sig : null;
      const edge: EdgeSig | null = sel.k === 'geo' && sel.ref.t === 'edge' && onWorkPart(sel) ? sel.ref.sig : null;
      const sketch = sel.k === 'feature' ? featureOf(workPart(), sel.id) : undefined;
      const more = onWorkPart(sel) ? morePick(d, cmd.slot, sel) : null;
      if (more) {
        setDraft(more.patch, more.slot);
        return;
      }
      if (isWeldDraft(d)) {
        const patch = weldPick(d, cmd.slot, sel, face, edge);
        if (patch) setDraft(patch);
        return;
      }
      const sheet = sheetPick(d, cmd.slot, face, edge);
      if (sheet) {
        // Unfold: after the fixed face, clicks pick bends.
        setDraft(sheet, 'fixed' in sheet ? (d.type === 'unfold' || d.type === 'convertSheet' ? 'bends' : d.type === 'flattenBends' ? 'rips' : undefined) : undefined);
        return;
      }
      if (d.type === 'loftedBend' && sketch?.type === 'sketch') {
        treePick(sketch.id);
        return;
      }
      if ((d.type === 'baseFlange' || d.type === 'miterFlange' || d.type === 'sketchedBend' || d.type === 'jog') && sketch?.type === 'sketch') {
        treePick(sketch.id);
        return;
      }
      switch (d.type) {
        case 'shell':
          if (face) setDraft({ faces: toggle(d.faces, face) });
          return;
        case 'fillet':
        case 'chamfer':
          if (edge) setDraft({ edges: toggle(d.edges, edge) });
          else if (face) {
            // A face adds every edge around it.
            const built = getBuilt(workPart()!);
            const around =
              built?.edges.filter((e) => {
                if (face.kind !== 'plane') return false;
                const on = (p: [number, number, number]) => Math.abs((p[0] - face.p[0]) * face.n[0] + (p[1] - face.p[1]) * face.n[1] + (p[2] - face.p[2]) * face.n[2]) < 1e-6;
                return on(e.sig.a) && on(e.sig.b) && on(e.sig.m);
              }) ?? [];
            let edges = d.edges;
            for (const e of around) if (!edges.some((x) => sameSig(x, e.sig))) edges = [...edges, e.sig];
            setDraft({ edges });
          }
          return;
        case 'mirror': {
          const plane = planeOf(sel);
          if (cmd.slot === 'plane' && plane) setDraft({ plane }, 'features');
          else if (sel.k === 'feature') treePick(sel.id);
          return;
        }
        case 'plane': {
          const plane = planeOf(sel);
          if (plane) setDraft({ base: plane });
          return;
        }
        case 'coordSys':
          if (sel.k === 'geo' && sel.ref.t === 'vertex') setDraft({ origin: sel.ref.p }, 'x');
          else if (sel.k === 'geo' && sel.ref.t === 'origin') setDraft({ origin: null }, 'x');
          else if (edge?.kind === 'line') {
            if (cmd.slot === 'y') setDraft({ y: edge }, 'origin');
            else setDraft({ x: edge }, 'y');
          }
          return;
        case 'linearPattern':
          if (cmd.slot === 'dir' && edge?.kind === 'line') setDraft({ dir: edge }, 'features');
          else if (sel.k === 'feature') treePick(sel.id);
          return;
        case 'circularPattern':
          if (cmd.slot === 'axis' && (edge || (face && face.kind === 'cylinder'))) setDraft({ axis: (edge ?? face)! }, 'features');
          else if (sel.k === 'feature') treePick(sel.id);
          return;
        case 'hole':
        case 'formTool':
          if (sel.k === 'geo') holeClick(sel);
          return;
        case 'extrude':
        case 'revolve':
        case 'sweep':
        case 'loft':
          if (sketch?.type === 'sketch') treePick(sketch.id);
          return;
        default:
          return;
      }
    }
    default:
      select(sel, additive);
  }
}

/** A click on a feature in the tree while a PropertyManager is open. Returns true when it was used. */
export function treePick(id: Id): boolean {
  const s = getState();
  const cmd = s.cmd;
  const part = workPart();
  const f = featureOf(part, id);
  if (cmd?.t === 'sketchPlane' && f?.type === 'plane') {
    startSketch({ kind: 'plane', featureId: id }, cmd.tool, cmd.then);
    return true;
  }
  if (cmd?.t !== 'feature' || !f) return false;
  const d = cmd.draft;
  const more = morePick(d, cmd.slot, { k: 'feature', id });
  if (more) {
    setDraft(more.patch, more.slot);
    return true;
  }
  if (isWeldDraft(d)) {
    const patch = weldTreePick(d, f);
    if (patch) setDraft(patch);
    return !!patch;
  }
  const isSketch = f.type === 'sketch';
  const patternable = ['extrude', 'revolve', 'sweep', 'loft', 'hole', 'mirror', 'linearPattern', 'circularPattern', 'import'].includes(f.type);
  switch (d.type) {
    case 'extrude':
    case 'baseFlange':
    case 'miterFlange':
    case 'sketchedBend':
    case 'jog':
      if (isSketch) setDraft({ sketchId: id });
      return isSketch;
    case 'revolve':
      if (isSketch) {
        const axis = f.type === 'sketch' ? (f.entities.find((e) => e.type === 'line' && e.construction) ?? f.entities.find((e) => e.type === 'line')) : undefined;
        setDraft({ sketchId: id, axisId: axis?.id ?? '' });
      }
      return isSketch;
    case 'sweep':
      if (isSketch) {
        if (cmd.slot === 'path') setDraft({ pathId: id });
        else setDraft({ profileId: id }, 'path');
      }
      return isSketch;
    case 'loft':
      if (isSketch) setDraft({ profileIds: d.profileIds.includes(id) ? d.profileIds.filter((x) => x !== id) : [...d.profileIds, id] });
      return isSketch;
    case 'loftedBend':
      if (isSketch) setDraft({ profileIds: d.profileIds.includes(id) ? d.profileIds.filter((x) => x !== id) : [...d.profileIds, id].slice(-2) });
      return isSketch;
    case 'mirror':
      if (f.type === 'plane' && cmd.slot === 'plane') setDraft({ plane: { kind: 'plane', featureId: id } }, 'features');
      else if (patternable) setDraft({ featureIds: d.featureIds.includes(id) ? d.featureIds.filter((x) => x !== id) : [...d.featureIds, id] });
      return true;
    case 'linearPattern':
    case 'circularPattern':
      if (patternable && id !== d.id) setDraft({ featureIds: d.featureIds.includes(id) ? d.featureIds.filter((x) => x !== id) : [...d.featureIds, id] });
      return true;
    case 'plane':
      if (f.type === 'plane') setDraft({ base: { kind: 'plane', featureId: id } });
      return true;
    default:
      return false;
  }
}

/** Faces, edges and planes the open command has picked, to light up in the view. */
export function commandMarks(): Sel[] {
  const s = getState();
  const cmd = s.cmd;
  const path = s.context?.path ?? [];
  if (cmd?.t === 'mate') return (cmd.picks.length ? cmd.picks : (cmd.loose ?? [])).map((p) => ({ k: 'geo', path: p.path, ref: p.ref }));
  if (!cmd) {
    // A mate selected in the tree lights up the faces and edges it ties together.
    const asm = findAssembly(s.project, s.context?.asmId ?? s.active);
    const ids = s.sel.flatMap((x) => (x.k === 'mate' ? [x.id] : []));
    if (!asm || !ids.length) return [];
    return asm.mates.filter((m) => ids.includes(m.id)).flatMap((m) => picksOf(m).map((p): Sel => ({ k: 'geo', path: p.path, ref: p.ref })));
  }
  if (cmd?.t === 'measure') return cmd.picks;
  if (cmd?.t === 'appearance') return appearanceMarks();
  if (cmd?.t !== 'feature') return [];
  const d = cmd.draft;
  const faces = (list: FaceSig[]): Sel[] => list.map((sig) => ({ k: 'geo', path, ref: { t: 'face', sig } }));
  const edges = (list: EdgeSig[]): Sel[] => list.map((sig) => ({ k: 'geo', path, ref: { t: 'edge', sig } }));
  switch (d.type) {
    case 'shell':
      return faces(d.faces);
    case 'fillet':
    case 'chamfer':
      return edges(d.edges);
    case 'linearPattern':
      return typeof d.dir === 'string' ? [] : edges([d.dir]);
    case 'circularPattern':
      return typeof d.axis === 'string' ? [] : 'a' in d.axis ? edges([d.axis]) : faces([d.axis]);
    case 'mirror':
      return d.plane.kind === 'face' ? faces([d.plane.sig]) : [];
    case 'plane':
      return d.base.kind === 'face' ? faces([d.base.sig]) : [];
    case 'edgeFlange':
    case 'hem':
    case 'miterFlange':
    case 'breakCorner':
      return edges(d.edges);
    case 'closedCorner':
      return faces(d.faces);
    case 'rip':
      return edges(d.edges);
    case 'convertSheet':
      return [...(d.fixed ? faces([d.fixed]) : []), ...edges(d.bends)];
    case 'flattenBends':
      return [...(d.fixed ? faces([d.fixed]) : []), ...edges(d.rips)];
    case 'sketchedBend':
    case 'jog':
    case 'unfold':
    case 'flatPattern':
      return d.fixed ? faces([d.fixed]) : [];
    default:
      return isWeldDraft(d) ? weldMarks(d, path) : faces(moreMarks(d));
  }
}
