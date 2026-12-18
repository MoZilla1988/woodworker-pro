// Sketch tab buttons that act on the open sketch: relations, mirror, offset,
// convert entities, construction geometry.

import type { Id, RelationType, SketchFeature, SkEntity } from '../lib/doc';
import { to2 } from '../lib/frames';
import { addCircle, addLine, addRelation, deleteItems, mirrorEntities, offsetEntities, setConstruction, type OffsetOptions } from '../lib/sketch/edit';
import { currentSketch, planeFromSelection, setSketch, startSketch } from './actions';
import { getBuiltWith } from './built';
import { getState, setState, toast, workPart } from './store';

export const selectedSketchIds = (): Id[] => getState().sel.flatMap((s) => (s.k === 'sk' ? [s.id] : []));

export interface SketchPick {
  points: Id[];
  lines: Extract<SkEntity, { type: 'line' }>[];
  rounds: SkEntity[];
  others: SkEntity[];
}

export function classify(sk: SketchFeature, ids: Id[]): SketchPick {
  const out: SketchPick = { points: [], lines: [], rounds: [], others: [] };
  for (const id of ids) {
    const e = sk.entities.find((x) => x.id === id);
    if (!e) {
      if (sk.points.some((p) => p.id === id)) out.points.push(id);
    } else if (e.type === 'line') out.lines.push(e);
    else if (e.type === 'circle' || e.type === 'arc') out.rounds.push(e);
    else out.others.push(e);
  }
  return out;
}

/** The relations SolidWorks would offer for what is selected, with the items in the order the solver wants. */
export function possibleRelations(sk: SketchFeature, ids: Id[]): { type: RelationType; items: Id[] }[] {
  const { points: P, lines: L, rounds: C } = classify(sk, ids);
  const out: { type: RelationType; items: Id[] }[] = [];
  const add = (type: RelationType, items: Id[]) => out.push({ type, items });
  const n = P.length + L.length + C.length;
  if (n === 1 && L.length === 1) {
    add('horizontal', [L[0].id]);
    add('vertical', [L[0].id]);
  }
  if (n === 1) add('fix', [ids[0]]);
  if (n === 2 && P.length === 2) {
    add('horizontal', P);
    add('vertical', P);
    add('coincident', P);
  }
  if (n === 2 && L.length === 2) {
    add('parallel', [L[0].id, L[1].id]);
    add('perpendicular', [L[0].id, L[1].id]);
    add('equal', [L[0].id, L[1].id]);
    add('collinear', [L[0].id, L[1].id]);
  }
  if (n === 2 && P.length === 1 && L.length === 1) {
    add('coincident', [P[0], L[0].id]);
    add('midpoint', [P[0], L[0].id]);
  }
  if (n === 2 && P.length === 1 && C.length === 1) {
    add('coincident', [P[0], C[0].id]);
    add('concentric', [P[0], C[0].id]);
  }
  if (n === 2 && L.length === 1 && C.length === 1) add('tangent', [L[0].id, C[0].id]);
  if (n === 2 && C.length === 2) {
    add('tangent', [C[0].id, C[1].id]);
    add('concentric', [C[0].id, C[1].id]);
    add('equal', [C[0].id, C[1].id]);
  }
  if (n === 3 && P.length === 2 && L.length === 1) add('symmetric', [P[0], P[1], L[0].id]);
  return out;
}

export function addRelationToSelection(type: RelationType, items: Id[]): void {
  const sk = currentSketch();
  if (!sk) return;
  setSketch(addRelation(sk, type, items));
}

export function deleteRelation(id: Id): void {
  const sk = currentSketch();
  if (sk) setSketch({ ...sk, relations: sk.relations.filter((r) => r.id !== id) });
}

export function deleteSelected(): void {
  const sk = currentSketch();
  const ids = selectedSketchIds();
  if (!sk || !ids.length) return;
  setSketch({ ...deleteItems(sk, ids), relations: deleteItems(sk, ids).relations.filter((r) => !ids.includes(r.id)), dims: deleteItems(sk, ids).dims.filter((d) => !ids.includes(d.id)) });
  setState({ sel: [] });
}

export function toggleConstruction(): void {
  const sk = currentSketch();
  const ids = selectedSketchIds();
  if (!sk || !ids.length) {
    toast('Select the lines to turn into construction geometry first.');
    return;
  }
  const all = sk.entities.filter((e) => ids.includes(e.id)).every((e) => e.construction);
  setSketch(setConstruction(sk, ids, !all));
}

/** Mirror Entities: the selected centerline is the mirror line, everything else selected is copied across it. */
export function mirrorSelected(): void {
  const sk = currentSketch();
  const ids = selectedSketchIds();
  if (!sk) return;
  const pick = classify(sk, ids);
  const axis = pick.lines.find((l) => l.construction) ?? pick.lines[pick.lines.length - 1];
  const rest = ids.filter((i) => i !== axis?.id && sk.entities.some((e) => e.id === i));
  if (!axis || !rest.length) {
    toast('Select what to mirror and a centerline to mirror about, then click Mirror Entities.');
    return;
  }
  setSketch(mirrorEntities(sk, rest, axis.id));
  setState({ sel: [] });
}

/** Dynamic Mirror: with a centerline selected, everything drawn from now on is mirrored about it. */
export function toggleDynamicMirror(): void {
  const s = getState();
  const sk = currentSketch();
  if (!s.sketch || !sk) return;
  if (s.sketch.mirrorLine) {
    setState({ sketch: { ...s.sketch, mirrorLine: undefined } });
    return;
  }
  const axis = classify(sk, selectedSketchIds()).lines[0];
  if (!axis) {
    toast('Select a centerline first, then click Dynamic Mirror.');
    return;
  }
  setState({ sketch: { ...s.sketch, mirrorLine: axis.id }, sel: [] });
  toast('Dynamic Mirror is on: what you draw is mirrored about the centerline.');
}

/** The distance used last time, offered again the next time. */
let lastOffset = 10;

/** The signed distance and options Offset Entities passes to the sketch for its PropertyManager settings. */
export function offsetArgs(cmd: { distance: number; reverse: boolean; chain: boolean; side?: [number, number] }): [number, OffsetOptions] {
  return [cmd.reverse ? -cmd.distance : cmd.distance, { chain: cmd.chain, toward: cmd.side }];
}

/** Lines converted from the face just for an offset; they become construction lines afterwards. */
let offsetHelpers: Id[] = [];

/** Offset Entities. With nothing selected in a sketch on a face, the outline of that face is offset (as in the SolidWorks lid lesson). */
export function startOffset(): void {
  offsetHelpers = [];
  if (!currentSketch()) {
    // Not sketching yet: with a flat face (or a plane) picked, open a sketch on it and offset its outline.
    const plane = planeFromSelection(getState().sel);
    if (!plane) {
      toast('Click a flat face of the part first, then click Offset Entities: the outline of that face is offset.');
      return;
    }
    startSketch(plane);
  }
  // Lines picked beforehand are offset on their own; the outline of a face is offset as one closed shape.
  const picked = selectedSketchIds().length > 0;
  if (!picked) {
    const before = currentSketch();
    const made = before ? convertEntities(true) : [];
    if (!made.length) {
      toast('There is nothing to offset yet. Select the sketch lines to offset first, or sketch on a flat face of the part to offset its outline.');
      return;
    }
    offsetHelpers = made;
    setState({ sel: made.map((id) => ({ k: 'sk' as const, id })) });
  }
  const last = lastOffset;
  setState({ cmd: { t: 'offsetEntities', distance: last, reverse: offsetHelpers.length > 0, chain: !picked }, leftTab: 'pm' });
}

export function okOffset(): void {
  const s = getState();
  const sk = currentSketch();
  if (s.cmd?.t !== 'offsetEntities' || !sk) return;
  const ids = selectedSketchIds().filter((id) => sk.entities.some((e) => e.id === id));
  if (!ids.length) {
    toast('Click the sketch line to offset first.');
    return;
  }
  lastOffset = s.cmd.distance;
  let next = offsetEntities(sk, ids, ...offsetArgs(s.cmd));
  if (next === sk) {
    toast('That could not be offset by this much. Try a smaller distance, or the other side.');
    return;
  }
  if (offsetHelpers.length) next = setConstruction(next, offsetHelpers, true);
  offsetHelpers = [];
  setSketch(next);
  setState({ cmd: null, leftTab: 'tree', sel: [] });
}

/** Leave Offset Entities without offsetting: take the helper outline away again. */
export function cancelOffset(): void {
  const sk = currentSketch();
  if (sk && offsetHelpers.length) setSketch(deleteItems(sk, offsetHelpers), false);
  offsetHelpers = [];
  setState({ cmd: null, leftTab: 'tree', sel: [] });
}

/** Convert Entities: copy the outline of the face being sketched on (every model edge lying in the sketch plane) into the sketch. The copies follow the model. */
export function convertEntities(quiet = false): Id[] {
  const s = getState();
  const sk = currentSketch();
  const part = workPart();
  if (!sk || !part || !s.sketch) return [];
  const i = part.features.findIndex((f) => f.id === sk.id);
  const built = getBuiltWith(part, { upTo: i + 1 });
  const placed = built?.sketches[sk.id];
  if (!built || !placed) return [];
  const f = placed.frame;
  const inPlane = (p: [number, number, number]) => Math.abs((p[0] - f.o[0]) * f.n[0] + (p[1] - f.o[1]) * f.n[1] + (p[2] - f.o[2]) * f.n[2]) < 1e-4;
  let next = sk;
  const made: Id[] = [];
  // Converted lines share their corner points, so the outline is one closed loop.
  const corner = new Map<string, Id>();
  const key = (p: [number, number]) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
  for (const e of built.edges) {
    if (!inPlane(e.sig.a) || !inPlane(e.sig.b) || !inPlane(e.sig.m)) continue;
    if (next.entities.some((x) => x.ext && JSON.stringify(x.ext) === JSON.stringify(e.sig))) continue;
    let id: Id | null = null;
    if (e.sig.kind === 'line') {
      const a = to2(f, e.sig.a);
      const b = to2(f, e.sig.b);
      [next, id] = addLine(next, { x: a[0], y: a[1], id: corner.get(key(a)) }, { x: b[0], y: b[1], id: corner.get(key(b)) }, { infer: false });
      const line = next.entities.find((x) => x.id === id);
      if (line?.type === 'line') {
        corner.set(key(a), line.a);
        corner.set(key(b), line.b);
      }
    } else if (e.circle && Math.hypot(e.sig.a[0] - e.sig.b[0], e.sig.a[1] - e.sig.b[1], e.sig.a[2] - e.sig.b[2]) < 1e-6) {
      const c = to2(f, e.circle.c);
      [next, id] = addCircle(next, { x: c[0], y: c[1] }, e.circle.r);
    }
    if (id) {
      const eid = id;
      next = { ...next, entities: next.entities.map((x) => (x.id === eid ? { ...x, ext: e.sig } : x)) };
      made.push(eid);
    }
  }
  if (!made.length) {
    if (!quiet) toast('Convert Entities copies the edges of the face you are sketching on. There are none on this plane.');
    return [];
  }
  setSketch(next, false);
  return made;
}
