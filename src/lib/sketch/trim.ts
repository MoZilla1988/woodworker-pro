// Trim Entities: remove the piece of a line, circle or arc that was clicked,
// back to where it crosses the rest of the sketch (like SolidWorks' trim to
// closest). A piece that crosses nothing is deleted whole. Ellipses and
// splines cut lines, circles and arcs too (they are not trimmed themselves).

import { newId, type Id, type SkEntity, type SketchFeature, type SkPoint } from '../doc';
import { addRelation, deleteItems, entityPoints, ORIGIN } from './edit';
import type { P2 } from './profiles';

type Sk = SketchFeature;
type Line = Extract<SkEntity, { type: 'line' }>;
type Arc = Extract<SkEntity, { type: 'arc' }>;
type Circle = Extract<SkEntity, { type: 'circle' }>;

/** A straight piece, or a round one running counter-clockwise for `sweep` radians from angle `a0` (a full circle when sweep is 2π). */
type Geo = { k: 'seg'; a: P2; b: P2 } | { k: 'round'; c: P2; r: number; a0: number; sweep: number };

const TAU = Math.PI * 2;
const EPS = 1e-6;
const norm = (t: number): number => ((t % TAU) + TAU) % TAU;

function geoOf(sk: Sk, e: SkEntity): Geo | null {
  const P = (id: Id): P2 => {
    const p = sk.points.find((q) => q.id === id) as SkPoint;
    return [p.x, p.y];
  };
  if (e.type === 'line') return { k: 'seg', a: P(e.a), b: P(e.b) };
  if (e.type === 'circle') return { k: 'round', c: P(e.c), r: e.r, a0: 0, sweep: TAU };
  if (e.type === 'arc') {
    const c = P(e.c);
    const a = P(e.a);
    const b = P(e.b);
    const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
    const sweep = norm(Math.atan2(b[1] - c[1], b[0] - c[0]) - a0) || TAU;
    return { k: 'round', c, r: Math.hypot(a[0] - c[0], a[1] - c[1]), a0, sweep };
  }
  return null;
}

/** An ellipse or a spline as something to cut against: a point for every t from 0 to 1. */
interface Curve {
  at: (t: number) => P2;
  /** How many steps to look for crossings in. */
  steps: number;
}

function curveOf(sk: Sk, e: SkEntity): Curve | null {
  const P = (id: Id): P2 => {
    const p = sk.points.find((q) => q.id === id) as SkPoint;
    return [p.x, p.y];
  };
  if (e.type === 'ellipse') {
    const c = P(e.c);
    const cr = Math.cos(e.rot);
    const sr = Math.sin(e.rot);
    return {
      steps: 720,
      at: (t) => {
        const x = e.rx * Math.cos(TAU * t);
        const y = e.ry * Math.sin(TAU * t);
        return [c[0] + x * cr - y * sr, c[1] + x * sr + y * cr];
      },
    };
  }
  if (e.type === 'spline') {
    const pts = e.pts.map(P);
    const n = pts.length;
    if (n < 2) return null;
    const closed = !!e.closed && n >= 3;
    const spans = closed ? n : n - 1;
    const get = (i: number): P2 => (closed ? pts[((i % n) + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
    return {
      steps: spans * 64,
      at: (t) => {
        const u = Math.min(spans, Math.max(0, t * spans));
        const i = Math.min(spans - 1, Math.floor(u));
        const s = u - i;
        if (n < 3) return [pts[0][0] + (pts[1][0] - pts[0][0]) * s, pts[0][1] + (pts[1][1] - pts[0][1]) * s];
        // The same curve through the points that is drawn and built (see splinePoints).
        const p0 = get(i - 1);
        const p1 = get(i);
        const p2 = get(i + 1);
        const p3 = get(i + 2);
        const s2 = s * s;
        const s3 = s2 * s;
        const f = (k: 0 | 1) => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * s + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * s2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * s3);
        return [f(0), f(1)];
      },
    };
  }
  return null;
}

/** Points where the full line or circle of a piece crosses an ellipse or a spline. */
function meetCurve(g: Geo, h: Curve): P2[] {
  // How far a point is off the piece's line or circle; it changes sign at a crossing.
  let off: (p: P2) => number;
  if (g.k === 'seg') {
    const dx = g.b[0] - g.a[0];
    const dy = g.b[1] - g.a[1];
    const l = Math.hypot(dx, dy);
    if (l < 1e-12) return [];
    off = (p) => ((p[0] - g.a[0]) * dy - (p[1] - g.a[1]) * dx) / l;
  } else off = (p) => Math.hypot(p[0] - g.c[0], p[1] - g.c[1]) - g.r;
  const out: P2[] = [];
  let t0 = 0;
  let f0 = off(h.at(0));
  for (let i = 1; i <= h.steps; i++) {
    const t1 = i / h.steps;
    const f1 = off(h.at(t1));
    if (f0 === 0) out.push(h.at(t0));
    else if (f0 * f1 < 0) {
      let lo = t0;
      let hi = t1;
      let flo = f0;
      for (let k = 0; k < 60; k++) {
        const mid = (lo + hi) / 2;
        const fm = off(h.at(mid));
        if (flo * fm <= 0) hi = mid;
        else {
          lo = mid;
          flo = fm;
        }
      }
      out.push(h.at((lo + hi) / 2));
    }
    t0 = t1;
    f0 = f1;
  }
  return out;
}

/** Is the point (known to be on the geometry's line or circle) within its extent? */
function within(g: Geo, p: P2): boolean {
  if (g.k === 'seg') {
    const dx = g.b[0] - g.a[0];
    const dy = g.b[1] - g.a[1];
    const l2 = dx * dx + dy * dy || 1;
    const t = ((p[0] - g.a[0]) * dx + (p[1] - g.a[1]) * dy) / l2;
    const tol = EPS / Math.sqrt(l2);
    return t >= -tol && t <= 1 + tol;
  }
  if (g.sweep >= TAU - 1e-12) return true;
  const s = norm(Math.atan2(p[1] - g.c[1], p[0] - g.c[0]) - g.a0);
  const tol = EPS / (g.r || 1);
  return s <= g.sweep + tol || s >= TAU - tol;
}

/** Points where the full line of one piece and the full line/circle of the other meet. */
function meet(g: Geo, h: Geo): P2[] {
  if (g.k === 'seg' && h.k === 'seg') {
    const d1: P2 = [g.b[0] - g.a[0], g.b[1] - g.a[1]];
    const d2: P2 = [h.b[0] - h.a[0], h.b[1] - h.a[1]];
    const den = d1[0] * d2[1] - d1[1] * d2[0];
    if (Math.abs(den) < 1e-12) return [];
    const t = ((h.a[0] - g.a[0]) * d2[1] - (h.a[1] - g.a[1]) * d2[0]) / den;
    return [[g.a[0] + d1[0] * t, g.a[1] + d1[1] * t]];
  }
  if (g.k === 'seg' && h.k === 'round') {
    const dx = g.b[0] - g.a[0];
    const dy = g.b[1] - g.a[1];
    const l = Math.hypot(dx, dy);
    if (l < 1e-12) return [];
    const ux = dx / l;
    const uy = dy / l;
    // Foot of the centre on the line, then along the line by the half chord.
    const along = (h.c[0] - g.a[0]) * ux + (h.c[1] - g.a[1]) * uy;
    const fx = g.a[0] + ux * along;
    const fy = g.a[1] + uy * along;
    const d2 = h.r * h.r - ((h.c[0] - fx) ** 2 + (h.c[1] - fy) ** 2);
    if (d2 < -EPS) return [];
    const half = Math.sqrt(Math.max(0, d2));
    if (half < 1e-7) return [[fx, fy]];
    return [
      [fx - ux * half, fy - uy * half],
      [fx + ux * half, fy + uy * half],
    ];
  }
  if (g.k === 'round' && h.k === 'seg') return meet(h, g);
  if (g.k === 'round' && h.k === 'round') {
    const dx = h.c[0] - g.c[0];
    const dy = h.c[1] - g.c[1];
    const d = Math.hypot(dx, dy);
    if (d < 1e-9 || d > g.r + h.r + EPS || d < Math.abs(g.r - h.r) - EPS) return [];
    const a = (d * d + g.r * g.r - h.r * h.r) / (2 * d);
    const half = Math.sqrt(Math.max(0, g.r * g.r - a * a));
    const mx = g.c[0] + (dx / d) * a;
    const my = g.c[1] + (dy / d) * a;
    if (half < 1e-7) return [[mx, my]];
    return [
      [mx - (dy / d) * half, my + (dx / d) * half],
      [mx + (dy / d) * half, my - (dx / d) * half],
    ];
  }
  return [];
}

/** Where along the piece a point is: 0..1 on a line, radians from the start on an arc or circle. */
function paramOf(g: Geo, p: P2): number {
  if (g.k === 'seg') {
    const dx = g.b[0] - g.a[0];
    const dy = g.b[1] - g.a[1];
    return ((p[0] - g.a[0]) * dx + (p[1] - g.a[1]) * dy) / (dx * dx + dy * dy || 1);
  }
  return norm(Math.atan2(p[1] - g.c[1], p[0] - g.c[0]) - g.a0);
}

function pointAtParam(g: Geo, t: number): P2 {
  if (g.k === 'seg') return [g.a[0] + (g.b[0] - g.a[0]) * t, g.a[1] + (g.b[1] - g.a[1]) * t];
  return [g.c[0] + g.r * Math.cos(g.a0 + t), g.c[1] + g.r * Math.sin(g.a0 + t)];
}

interface Cut {
  t: number;
  /** The entity that crosses there. */
  by: Id;
}

/** Sizes and relations that fixed the old length or middle no longer make sense once a piece is gone. */
function dropSizes(sk: Sk, id: Id, movedPoints: Id[]): Sk {
  const stale = new Set([id, ...movedPoints]);
  return {
    ...sk,
    dims: sk.dims.filter((d) => !d.items.some((i) => stale.has(i))),
    relations: sk.relations.filter((r) => !(r.items.includes(id) && (r.type === 'equal' || r.type === 'midpoint' || r.type === 'symmetric')) && !r.items.some((i) => movedPoints.includes(i))),
  };
}

/** Remove points that nothing is drawn on any more (ends left behind by a trim). */
function dropLoosePoints(sk: Sk, candidates: Id[]): Sk {
  const used = new Set(sk.entities.flatMap(entityPoints));
  const loose = candidates.filter((p) => p !== ORIGIN && !used.has(p));
  if (!loose.length) return sk;
  return {
    ...sk,
    points: sk.points.filter((p) => !loose.includes(p.id)),
    relations: sk.relations.filter((r) => !r.items.some((i) => loose.includes(i))),
    dims: sk.dims.filter((d) => !d.items.some((i) => loose.includes(i))),
  };
}

/**
 * Trim the entity `id` where it was clicked (`at`, sketch coordinates): the
 * piece between the two nearest crossings goes; the rest stays, with its
 * new ends tied to what they were cut against.
 */
export function trimEntity(sk0: Sk, id: Id, at: P2): Sk {
  const target = sk0.entities.find((e) => e.id === id);
  const g = target ? geoOf(sk0, target) : null;
  if (!target || !g || target.ext) return deleteItems(sk0, [id]);

  const full = g.k === 'round' && g.sweep >= TAU - 1e-12;
  const end = g.k === 'seg' ? 1 : g.sweep;
  const tol = g.k === 'seg' ? 1e-6 / (Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]) || 1) : 1e-6 / (g.r || 1);
  const cuts: Cut[] = [];
  for (const other of sk0.entities) {
    if (other.id === id) continue;
    const h = geoOf(sk0, other);
    const curve = h ? null : curveOf(sk0, other);
    if (!h && !curve) continue;
    for (const p of h ? meet(g, h) : meetCurve(g, curve!)) {
      if (!within(g, p) || (h && !within(h, p))) continue;
      const t = paramOf(g, p);
      // Crossings at the very ends of a line or arc are not cuts.
      if (!full && (t <= tol * 10 || t >= end - tol * 10)) continue;
      if (!cuts.some((c) => Math.abs(c.t - t) < tol * 10)) cuts.push({ t, by: other.id });
    }
  }
  cuts.sort((a, b) => a.t - b.t);
  const tc = paramOf(g, at);

  let sk = sk0;
  const ownPoints = new Set(entityPoints(target));
  /** The point for a new end: one that is already at the crossing (so outlines join up and close), or a new one. */
  const addPt = (t: number): Id => {
    const [x, y] = pointAtParam(g, t);
    const there = sk.points.find((q) => !ownPoints.has(q.id) && Math.hypot(q.x - x, q.y - y) < 1e-6);
    if (there) return there.id;
    const pid = newId('k');
    sk = { ...sk, points: [...sk.points, { id: pid, x, y }] };
    return pid;
  };
  /** Keep a new end on the thing it was cut against, unless it already is one of that thing's own points. */
  const tie = (pid: Id, by: Id) => {
    const cutter = sk.entities.find((x) => x.id === by);
    if (cutter && entityPoints(cutter).includes(pid)) return;
    // There is no "on the curve" relation for ellipses and splines: the end is left where it was cut.
    if (cutter?.type === 'ellipse' || cutter?.type === 'spline') return;
    sk = addRelation(sk, 'coincident', [pid, by]);
  };
  const replace = (e: SkEntity) => {
    sk = { ...sk, entities: sk.entities.map((x) => (x.id === e.id ? e : x)) };
  };

  if (full) {
    // A circle needs two crossings to leave an arc behind.
    if (cuts.length < 2) return deleteItems(sk0, [id]);
    const c = target as Circle;
    let i = cuts.findIndex((x) => x.t > tc);
    if (i < 0) i = 0;
    const hi = cuts[i];
    const lo = cuts[(i - 1 + cuts.length) % cuts.length];
    // What stays runs counter-clockwise from the crossing after the click round to the one before it.
    const a = addPt(hi.t);
    const b = addPt(lo.t);
    const { r: _r, ...rest } = c;
    void _r;
    replace({ ...rest, type: 'arc', a, b } as Arc);
    sk = { ...sk, dims: sk.dims.filter((d) => !d.items.includes(id) || d.type === 'radius' || d.type === 'diameter') };
    tie(a, hi.by);
    tie(b, lo.by);
    return sk;
  }

  if (!cuts.length) return deleteItems(sk0, [id]);
  const after = cuts.find((x) => x.t > tc) ?? null;
  const before = [...cuts].reverse().find((x) => x.t <= tc) ?? null;
  const e = target as Line | Arc;
  if (!before && after) {
    // The clicked piece runs from the start to the first crossing.
    const old = e.a;
    sk = dropSizes(sk, id, []);
    const p = addPt(after.t);
    replace({ ...e, a: p });
    tie(p, after.by);
    return dropLoosePoints(sk, [old]);
  }
  if (before && !after) {
    const old = e.b;
    sk = dropSizes(sk, id, []);
    const p = addPt(before.t);
    replace({ ...e, b: p });
    tie(p, before.by);
    return dropLoosePoints(sk, [old]);
  }
  if (before && after) {
    // A piece out of the middle: the entity keeps its first part and a new one takes the last part.
    sk = dropSizes(sk, id, []);
    const p1 = addPt(before.t);
    const p2 = addPt(after.t);
    const oldB = e.b;
    replace({ ...e, b: p1 });
    const nid = newId('e');
    const second: SkEntity = e.type === 'line' ? { type: 'line', id: nid, a: p2, b: oldB, ...(e.construction ? { construction: true } : {}) } : { type: 'arc', id: nid, c: e.c, a: p2, b: oldB, ...(e.construction ? { construction: true } : {}) };
    sk = { ...sk, entities: [...sk.entities, second] };
    // The far part keeps the direction of the original.
    for (const r of sk0.relations) if (r.items.length === 1 && r.items[0] === id && (r.type === 'horizontal' || r.type === 'vertical')) sk = addRelation(sk, r.type, [nid]);
    if (e.type === 'line' && !sk0.relations.some((r) => r.items.length === 1 && r.items[0] === id && (r.type === 'horizontal' || r.type === 'vertical'))) sk = addRelation(sk, 'collinear', [id, nid]);
    tie(p1, before.by);
    tie(p2, after.by);
    return sk;
  }
  return deleteItems(sk0, [id]);
}
