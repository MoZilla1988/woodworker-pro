// Turns a sketch's lines, arcs and circles into closed outlines (regions with
// holes) that features can extrude, and open chains that a sweep can follow.

import type { Id, SkEntity, SkPoint } from '../doc';

export type P2 = [number, number];

export type Seg =
  | { type: 'line'; a: P2; b: P2; id: Id }
  | { type: 'arc'; a: P2; b: P2; mid: P2; c: P2; r: number; id: Id }
  | { type: 'circle'; c: P2; r: number; id: Id }
  | { type: 'ellipse'; c: P2; rx: number; ry: number; rot: number; id: Id }
  | { type: 'spline'; pts: P2[]; closed: boolean; id: Id };

/** A chain of segments, end to end. */
export interface Loop {
  segs: Seg[];
  closed: boolean;
}

export interface Region {
  outer: Loop;
  holes: Loop[];
}

export interface Profiles {
  regions: Region[];
  open: Loop[];
}

const TAU = Math.PI * 2;
/** Line ends closer than this (mm) are the same corner. */
const JOIN = 1e-5;

/** Middle point of the arc from a to b, counter-clockwise about c. */
export function arcMidpoint(c: P2, a: P2, b: P2): P2 {
  const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  let a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
  while (a1 <= a0 + 1e-12) a1 += TAU;
  const m = (a0 + a1) / 2;
  return [c[0] + r * Math.cos(m), c[1] + r * Math.sin(m)];
}

/** Sweep of an arc from a to b counter-clockwise about c, in radians (0..2pi]. */
export function arcSweep(c: P2, a: P2, b: P2): number {
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  let a1 = Math.atan2(b[1] - c[1], b[0] - c[0]);
  while (a1 <= a0 + 1e-12) a1 += TAU;
  return a1 - a0;
}

/** Catmull-Rom points through a spline's control points, for drawing and area tests. */
export function splinePoints(pts: P2[], closed: boolean, per = 12): P2[] {
  const n = pts.length;
  if (n < 3) return pts.slice();
  const out: P2[] = [];
  const at = (i: number): P2 => (closed ? pts[((i % n) + n) % n] : pts[Math.max(0, Math.min(n - 1, i))]);
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    for (let s = 0; s < per; s++) {
      const t = s / per;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  if (!closed) out.push(pts[n - 1]);
  return out;
}

/** Points along one segment, for drawing, picking and area tests. */
export function segPoints(s: Seg, per = 24): P2[] {
  switch (s.type) {
    case 'line':
      return [s.a, s.b];
    case 'arc': {
      const a0 = Math.atan2(s.a[1] - s.c[1], s.a[0] - s.c[0]);
      const sweepCcw = arcSweep(s.c, s.a, s.b);
      // The segment may run either way round; `mid` says which.
      const mccw = arcMidpoint(s.c, s.a, s.b);
      const ccw = Math.hypot(mccw[0] - s.mid[0], mccw[1] - s.mid[1]) < Math.hypot(2 * s.c[0] - mccw[0] - s.mid[0], 2 * s.c[1] - mccw[1] - s.mid[1]);
      const sweep = ccw ? sweepCcw : sweepCcw - TAU;
      const n = Math.max(4, Math.ceil((Math.abs(sweep) / TAU) * per * 2));
      const out: P2[] = [];
      for (let i = 0; i <= n; i++) {
        const t = a0 + (sweep * i) / n;
        out.push([s.c[0] + s.r * Math.cos(t), s.c[1] + s.r * Math.sin(t)]);
      }
      return out;
    }
    case 'circle': {
      const out: P2[] = [];
      for (let i = 0; i < per * 2; i++) out.push([s.c[0] + s.r * Math.cos((TAU * i) / (per * 2)), s.c[1] + s.r * Math.sin((TAU * i) / (per * 2))]);
      return out;
    }
    case 'ellipse': {
      const out: P2[] = [];
      const cr = Math.cos(s.rot);
      const sr = Math.sin(s.rot);
      for (let i = 0; i < per * 2; i++) {
        const t = (TAU * i) / (per * 2);
        const x = s.rx * Math.cos(t);
        const y = s.ry * Math.sin(t);
        out.push([s.c[0] + x * cr - y * sr, s.c[1] + x * sr + y * cr]);
      }
      return out;
    }
    case 'spline':
      return splinePoints(s.pts, s.closed);
  }
}

export function loopPoints(l: Loop): P2[] {
  const out: P2[] = [];
  for (const s of l.segs) {
    const pts = segPoints(s);
    for (const p of pts) {
      const q = out[out.length - 1];
      if (!q || Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-9) out.push(p);
    }
  }
  return out;
}

export function polygonArea(pts: P2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function pointInPolygon(p: P2, poly: P2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function reverseSeg(s: Seg): Seg {
  if (s.type === 'line') return { ...s, a: s.b, b: s.a };
  if (s.type === 'arc') return { ...s, a: s.b, b: s.a };
  if (s.type === 'spline') return { ...s, pts: [...s.pts].reverse() };
  return s;
}

const ends = (s: Seg): [P2, P2] | null => (s.type === 'line' || s.type === 'arc' ? [s.a, s.b] : s.type === 'spline' && !s.closed ? [s.pts[0], s.pts[s.pts.length - 1]] : null);

/**
 * Find the closed regions and open chains in a sketch. Construction geometry
 * and reference-only edges are left out. `only` limits it to chosen entities.
 */
export function sketchProfiles(points: SkPoint[], entities: SkEntity[], only?: Id[]): Profiles {
  const pt = new Map(points.map((p) => [p.id, [p.x, p.y] as P2]));
  const P = (id: Id): P2 => pt.get(id) ?? [0, 0];
  const closedLoops: Loop[] = [];
  // Open pieces, with the ids of their end points for chaining.
  const pieces: { seg: Seg; a: Id; b: Id }[] = [];
  for (const e of entities) {
    if (e.construction || e.refOnly) continue;
    if (only && !only.includes(e.id)) continue;
    switch (e.type) {
      case 'line':
        if (e.a !== e.b) pieces.push({ seg: { type: 'line', a: P(e.a), b: P(e.b), id: e.id }, a: e.a, b: e.b });
        break;
      case 'arc': {
        const c = P(e.c);
        const a = P(e.a);
        const b = P(e.b);
        pieces.push({ seg: { type: 'arc', a, b, c, mid: arcMidpoint(c, a, b), r: Math.hypot(a[0] - c[0], a[1] - c[1]), id: e.id }, a: e.a, b: e.b });
        break;
      }
      case 'circle':
        if (e.r > 1e-9) closedLoops.push({ closed: true, segs: [{ type: 'circle', c: P(e.c), r: e.r, id: e.id }] });
        break;
      case 'ellipse':
        if (e.rx > 1e-9 && e.ry > 1e-9) closedLoops.push({ closed: true, segs: [{ type: 'ellipse', c: P(e.c), rx: e.rx, ry: e.ry, rot: e.rot, id: e.id }] });
        break;
      case 'spline': {
        const pts = e.pts.map(P);
        if (e.closed && pts.length >= 3) closedLoops.push({ closed: true, segs: [{ type: 'spline', pts, closed: true, id: e.id }] });
        else if (pts.length >= 2) pieces.push({ seg: { type: 'spline', pts, closed: false, id: e.id }, a: e.pts[0], b: e.pts[e.pts.length - 1] });
        break;
      }
    }
  }
  // Ends that lie on the same spot are one corner, whether the lines share the point or two points were
  // brought together (a Coincident relation, a snap, an imported outline).
  const corner = new Map<Id, Id>();
  const cells = new Map<string, Id[]>();
  for (const p of pieces)
    for (const id of [p.a, p.b]) {
      if (corner.has(id)) continue;
      const [x, y] = P(id);
      const cx = Math.round(x / JOIN);
      const cy = Math.round(y / JOIN);
      let found: Id | undefined;
      for (let dx = -1; dx <= 1 && !found; dx++)
        for (let dy = -1; dy <= 1 && !found; dy++)
          found = (cells.get(`${cx + dx},${cy + dy}`) ?? []).find((o) => Math.hypot(P(o)[0] - x, P(o)[1] - y) <= JOIN);
      corner.set(id, found ?? id);
      if (!found) cells.set(`${cx},${cy}`, [...(cells.get(`${cx},${cy}`) ?? []), id]);
    }
  for (let i = pieces.length - 1; i >= 0; i--) {
    const p = pieces[i];
    const a = corner.get(p.a) ?? p.a;
    const b = corner.get(p.b) ?? p.b;
    if (a === p.a && b === p.b) continue;
    // The joined ends meet exactly, so the kernel can make one wire of them.
    const seg = p.seg;
    if (seg.type === 'line' || seg.type === 'arc') pieces[i] = { seg: { ...seg, a: P(a), b: P(b) }, a, b };
    else if (seg.type === 'spline') pieces[i] = { seg: { ...seg, pts: [P(a), ...seg.pts.slice(1, -1), P(b)] }, a, b };
    if (seg.type === 'line' && a === b) pieces.splice(i, 1);
  }
  // Chain pieces through shared end points.
  const at = new Map<Id, number[]>();
  pieces.forEach((p, i) => {
    for (const id of [p.a, p.b]) at.set(id, [...(at.get(id) ?? []), i]);
  });
  const used = new Array<boolean>(pieces.length).fill(false);
  const open: Loop[] = [];
  const walk = (startPiece: number, startAt: Id): { segs: Seg[]; end: Id } => {
    const segs: Seg[] = [];
    let cur = startPiece;
    let from = startAt;
    for (;;) {
      used[cur] = true;
      const p = pieces[cur];
      const forward = p.a === from;
      segs.push(forward ? p.seg : reverseSeg(p.seg));
      const to = forward ? p.b : p.a;
      const nexts = (at.get(to) ?? []).filter((i) => !used[i]);
      // Stop at a free end, a fork, or when the chain comes back round.
      if ((at.get(to) ?? []).length !== 2 || !nexts.length) return { segs, end: to };
      cur = nexts[0];
      from = to;
    }
  };
  // Start open chains from free ends and forks first, then what is left are rings.
  for (let i = 0; i < pieces.length; i++) {
    if (used[i]) continue;
    for (const end of [pieces[i].a, pieces[i].b]) {
      if (used[i]) break;
      if ((at.get(end) ?? []).length !== 2) {
        const { segs } = walk(i, end);
        open.push({ segs, closed: false });
      }
    }
  }
  for (let i = 0; i < pieces.length; i++) {
    if (used[i]) continue;
    const { segs, end } = walk(i, pieces[i].a);
    if (end === pieces[i].a) closedLoops.push({ segs, closed: true });
    else open.push({ segs, closed: false });
  }
  // A single spline or arc chain that ends where it began also counts as closed above.
  // Nest: a loop inside an odd number of others is a hole of the closest one.
  const polys = closedLoops.map(loopPoints);
  const areas = polys.map((p) => Math.abs(polygonArea(p)));
  const parents = closedLoops.map((_, i) => {
    const inside: number[] = [];
    for (let j = 0; j < closedLoops.length; j++) if (j !== i && areas[j] > areas[i] && pointInPolygon(polys[i][0], polys[j])) inside.push(j);
    return inside;
  });
  const regions: Region[] = [];
  const regionOf = new Map<number, Region>();
  closedLoops.forEach((l, i) => {
    if (parents[i].length % 2 === 0) {
      const r: Region = { outer: l, holes: [] };
      regions.push(r);
      regionOf.set(i, r);
    }
  });
  closedLoops.forEach((l, i) => {
    if (parents[i].length % 2 === 1) {
      // The smallest loop that holds it is its parent.
      const parent = parents[i].reduce((best, j) => (areas[j] < areas[best] ? j : best));
      regionOf.get(parent)?.holes.push(l);
    }
  });
  return { regions, open };
}

export { ends as segEnds };
