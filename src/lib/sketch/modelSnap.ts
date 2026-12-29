// Snapping a sketch to the model: while drawing on a face (or a plane), the
// pointer catches the corners, middles and edges of the part, the way
// SolidWorks does. What is caught becomes a faint reference edge in the
// sketch, so the new geometry keeps following the model when it changes.

import type { EdgeSig, Frame, Id, SketchFeature } from '../doc';
import { to2 } from '../frames';
import type { Vec3 } from '../quat';
import { addArc, addCircle, addLine } from './edit';
import { arcMidpoint, arcSweep } from './profiles';

type P2 = [number, number];

/** What the snapping needs to know about one model edge. */
export interface ModelEdge {
  sig: EdgeSig;
  circle?: { c: Vec3; n: Vec3; r: number };
}

/** A model edge laid onto the sketch plane. */
export type SnapTarget = ({ type: 'line'; a: P2; b: P2 } | { type: 'circle'; c: P2; r: number } | { type: 'arc'; c: P2; r: number; /** Counter-clockwise from a to b. */ a: P2; b: P2 }) & {
  sig: EdgeSig;
  /** The edge lies in the sketch plane (it is part of the face being sketched on). */
  flat: boolean;
};

export interface ModelSnap {
  x: number;
  y: number;
  target: SnapTarget;
  /** A corner (end of an edge), the middle of an edge, a circle's centre, or somewhere along the edge. */
  at: 'a' | 'b' | 'mid' | 'centre' | 'on';
}

const height = (f: Frame, p: Vec3): number => (p[0] - f.o[0]) * f.n[0] + (p[1] - f.o[1]) * f.n[1] + (p[2] - f.o[2]) * f.n[2];
const same = (a: P2, b: P2): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;

/**
 * The edges a sketch on this plane can snap to. Edges lying in the plane come
 * first (the outline of the face being sketched on); straight edges elsewhere
 * are dropped onto the plane, so a sketch on a plane through the middle of a
 * part still catches its outline. Edges that land on top of each other count once.
 */
export function snapTargets(frame: Frame, edges: ModelEdge[]): SnapTarget[] {
  const flat = (e: ModelEdge) => [e.sig.a, e.sig.b, e.sig.m].every((p) => Math.abs(height(frame, p)) < 1e-4);
  const out: SnapTarget[] = [];
  for (const e of [...edges.filter(flat), ...edges.filter((x) => !flat(x))]) {
    if (e.sig.kind === 'line') {
      const a = to2(frame, e.sig.a);
      const b = to2(frame, e.sig.b);
      if (same(a, b)) continue;
      if (out.some((t) => t.type === 'line' && ((same(t.a, a) && same(t.b, b)) || (same(t.a, b) && same(t.b, a))))) continue;
      out.push({ sig: e.sig, type: 'line', a, b, flat: flat(e) });
    } else if (e.circle && flat(e) && Math.hypot(e.sig.a[0] - e.sig.b[0], e.sig.a[1] - e.sig.b[1], e.sig.a[2] - e.sig.b[2]) < 1e-6) {
      // A full circle in the sketch plane (the rim of a hole).
      const c = to2(frame, e.circle.c);
      if (out.some((t) => t.type === 'circle' && same(t.c, c) && Math.abs(t.r - e.circle!.r) < 1e-6)) continue;
      out.push({ sig: e.sig, type: 'circle', c, r: e.circle.r, flat: true });
    } else if (e.circle && flat(e)) {
      // Part of a circle in the sketch plane (a rounded corner, an arched rail).
      const c = to2(frame, e.circle.c);
      const [a, b] = arcEnds(c, to2(frame, e.sig.a), to2(frame, e.sig.b), to2(frame, e.sig.m));
      if (out.some((t) => t.type === 'arc' && same(t.c, c) && same(t.a, a) && same(t.b, b))) continue;
      out.push({ sig: e.sig, type: 'arc', c, r: e.circle.r, a, b, flat: true });
    }
  }
  return out;
}

/** The two ends of an arc in the order that runs counter-clockwise through `m`, a point on the arc. */
export function arcEnds(c: P2, a: P2, b: P2, m: P2): [P2, P2] {
  const mid = arcMidpoint(c, a, b);
  const other = arcMidpoint(c, b, a);
  return Math.hypot(mid[0] - m[0], mid[1] - m[1]) <= Math.hypot(other[0] - m[0], other[1] - m[1]) ? [a, b] : [b, a];
}

/** Points along an arc target, for drawing it. */
export function arcTargetPoints(t: { c: P2; r: number; a: P2; b: P2 }, n = 32): P2[] {
  const a0 = Math.atan2(t.a[1] - t.c[1], t.a[0] - t.c[0]);
  const sweep = arcSweep(t.c, t.a, t.b);
  return Array.from({ length: n + 1 }, (_, i) => [t.c[0] + t.r * Math.cos(a0 + (sweep * i) / n), t.c[1] + t.r * Math.sin(a0 + (sweep * i) / n)] as P2);
}

/**
 * The nearest thing on the model to snap to: corners and circle centres win
 * (within `tolPoint`), then middles of edges, then the edge itself (within `tolLine`).
 */
export function snapToModel(p: P2, targets: SnapTarget[], tolPoint: number, tolLine: number): ModelSnap | null {
  let best: ModelSnap | null = null;
  let bd = tolPoint;
  const tryPoint = (q: P2, target: SnapTarget, at: ModelSnap['at'], tol: number) => {
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d < Math.min(bd, tol)) {
      bd = d;
      best = { x: q[0], y: q[1], target, at };
    }
  };
  for (const t of targets) {
    if (t.type !== 'circle') {
      tryPoint(t.a, t, 'a', tolPoint);
      tryPoint(t.b, t, 'b', tolPoint);
    }
    if (t.type !== 'line') tryPoint(t.c, t, 'centre', tolPoint);
  }
  if (best) return best;
  bd = tolLine;
  for (const t of targets) {
    if (t.type === 'line') tryPoint([(t.a[0] + t.b[0]) / 2, (t.a[1] + t.b[1]) / 2], t, 'mid', tolLine);
    else if (t.type === 'arc') tryPoint(arcMidpoint(t.c, t.a, t.b), t, 'mid', tolLine);
  }
  if (best) return best;
  bd = tolLine;
  for (const t of targets) {
    if (t.type === 'line') {
      const dx = t.b[0] - t.a[0];
      const dy = t.b[1] - t.a[1];
      const u = Math.max(0, Math.min(1, ((p[0] - t.a[0]) * dx + (p[1] - t.a[1]) * dy) / (dx * dx + dy * dy)));
      tryPoint([t.a[0] + dx * u, t.a[1] + dy * u], t, 'on', tolLine);
    } else {
      const l = Math.hypot(p[0] - t.c[0], p[1] - t.c[1]);
      if (l < 1e-9) continue;
      const q: P2 = [t.c[0] + ((p[0] - t.c[0]) / l) * t.r, t.c[1] + ((p[1] - t.c[1]) / l) * t.r];
      // On an arc, only the part that is really there.
      if (t.type === 'arc' && arcSweep(t.c, t.a, q) > arcSweep(t.c, t.a, t.b) + 1e-9) continue;
      tryPoint(q, t, 'on', tolLine);
    }
  }
  return best;
}

export interface SnapRef {
  sk: SketchFeature;
  /** The reference edge in the sketch. */
  entity: Id;
  /** The sketch point that was caught (a corner or a circle's centre). */
  point?: Id;
}

/**
 * Put the caught model edge into the sketch as a reference edge (once: an edge
 * that is already there, converted or referenced, is reused) and say which of
 * its points was caught.
 */
export function referenceSnap(sk0: SketchFeature, snap: ModelSnap): SnapRef {
  const t = snap.target;
  const key = JSON.stringify(t.sig);
  let sk = sk0;
  let ent = sk.entities.find((e) => e.ext && JSON.stringify(e.ext) === key && e.type === t.type);
  if (!ent) {
    let id: Id;
    if (t.type === 'line') [sk, id] = addLine(sk, { x: t.a[0], y: t.a[1] }, { x: t.b[0], y: t.b[1] }, { infer: false });
    else if (t.type === 'arc') [sk, id] = addArc(sk, { x: t.c[0], y: t.c[1] }, { x: t.a[0], y: t.a[1] }, { x: t.b[0], y: t.b[1] });
    else [sk, id] = addCircle(sk, { x: t.c[0], y: t.c[1] }, t.r);
    sk = { ...sk, entities: sk.entities.map((e) => (e.id === id ? { ...e, ext: t.sig, refOnly: true } : e)) };
    ent = sk.entities.find((e) => e.id === id)!;
  }
  let point: Id | undefined;
  if ((ent.type === 'circle' || ent.type === 'arc') && snap.at === 'centre') point = ent.c;
  if ((ent.type === 'line' || ent.type === 'arc') && (snap.at === 'a' || snap.at === 'b')) {
    // The sketch line may run the other way from the model edge: take the end that is nearer.
    const d = (id: Id) => {
      const q = sk.points.find((x) => x.id === id);
      return q ? Math.hypot(q.x - snap.x, q.y - snap.y) : Infinity;
    };
    point = d(ent.a) <= d(ent.b) ? ent.a : ent.b;
  }
  return { sk, entity: ent.id, point };
}

/**
 * Put every model edge lying in the sketch plane into the sketch as a
 * reference edge: the outline of the face being sketched on, ready to be
 * picked (Offset Entities). `ids` are all of them, `made` the ones that were
 * not in the sketch before.
 */
export function referenceOutline(sk0: SketchFeature, targets: SnapTarget[]): { sk: SketchFeature; ids: Id[]; made: Id[] } {
  let sk = sk0;
  const ids: Id[] = [];
  const made: Id[] = [];
  for (const t of targets) {
    if (!t.flat) continue;
    const at: P2 = t.type === 'circle' ? [t.c[0] + t.r, t.c[1]] : t.a;
    const r = referenceSnap(sk, { x: at[0], y: at[1], target: t, at: 'on' });
    if (r.sk !== sk) made.push(r.entity);
    sk = r.sk;
    if (!ids.includes(r.entity)) ids.push(r.entity);
  }
  return { sk, ids, made };
}
