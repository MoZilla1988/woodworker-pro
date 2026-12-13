// Where a sketch dimension's lines and number go, for drawing it on screen.

import type { Id, SkDim, SkEntity, SkPoint } from '../doc';
import type { P2 } from './profiles';

export interface DimDrawing {
  /** Witness (extension) lines and the dimension line, as polylines. */
  lines: P2[][];
  /** Arrow heads: tip and the direction the arrow points. */
  arrows: { tip: P2; dir: P2 }[];
  /** Where the number sits. */
  text: P2;
}

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: P2, b: P2): P2 => [a[0] + b[0], a[1] + b[1]];
const mul = (a: P2, k: number): P2 => [a[0] * k, a[1] * k];
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const norm = (a: P2): P2 => {
  const l = Math.hypot(a[0], a[1]) || 1;
  return [a[0] / l, a[1] / l];
};

interface Lookup {
  point: (id: Id) => P2 | null;
  entity: (id: Id) => SkEntity | undefined;
}

const lookup = (points: SkPoint[], entities: SkEntity[]): Lookup => {
  const pm = new Map(points.map((p) => [p.id, [p.x, p.y] as P2]));
  const em = new Map(entities.map((e) => [e.id, e]));
  return { point: (id) => pm.get(id) ?? null, entity: (id) => em.get(id) };
};

/** The two points a linear dimension measures between. */
export function dimAnchors(points: SkPoint[], entities: SkEntity[], d: SkDim): [P2, P2] | null {
  const L = lookup(points, entities);
  const [i0, i1] = d.items;
  const e0 = L.entity(i0);
  const e1 = i1 ? L.entity(i1) : undefined;
  const centre = (id: Id): P2 | null => {
    const e = L.entity(id);
    if (!e) return L.point(id);
    return e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse' ? L.point(e.c) : null;
  };
  const foot = (p: P2, a: P2, b: P2): P2 => {
    const ab = sub(b, a);
    const t = dot(sub(p, a), ab) / (dot(ab, ab) || 1);
    return add(a, mul(ab, t));
  };
  if (e0?.type === 'line' && !i1) {
    const a = L.point(e0.a);
    const b = L.point(e0.b);
    return a && b ? [a, b] : null;
  }
  if (d.type === 'distance' && (e0?.type === 'line' || e1?.type === 'line')) {
    const line = (e0?.type === 'line' ? e0 : e1) as Extract<SkEntity, { type: 'line' }>;
    const otherId = e0?.type === 'line' ? i1 : i0;
    const other = L.entity(otherId);
    const a = L.point(line.a);
    const b = L.point(line.b);
    let p = other?.type === 'line' ? L.point(other.a) : centre(otherId);
    if (!a || !b || !p) return null;
    if (other?.type === 'line') {
      // Measure from the middle of the second line so the dimension sits between them.
      const q = L.point(other.b);
      if (q) p = mul(add(p, q), 0.5);
    }
    return [foot(p, a, b), p];
  }
  const a = e0?.type === 'line' ? L.point(e0.a) : centre(i0);
  const b = e1?.type === 'line' ? L.point(e1.a) : i1 ? centre(i1) : null;
  return a && b ? [a, b] : null;
}

/** Lines, arrows and text position for a dimension. `gap` is the default stand-off in mm. */
export function dimDrawing(points: SkPoint[], entities: SkEntity[], d: SkDim, gap: number): DimDrawing | null {
  const L = lookup(points, entities);
  const e0 = L.entity(d.items[0]);
  if (d.type === 'radius' || d.type === 'diameter') {
    if (!e0 || (e0.type !== 'circle' && e0.type !== 'arc')) return null;
    const c = L.point(e0.c);
    if (!c) return null;
    const r = e0.type === 'circle' ? e0.r : Math.hypot(...sub(L.point(e0.a) ?? c, c));
    const text = d.pos ?? add(c, mul(norm([1, 1]), r + gap));
    const dir = norm(sub(text, c));
    const edge = add(c, mul(dir, r));
    const from = d.type === 'diameter' ? add(c, mul(dir, -r)) : c;
    return { lines: [[from, text]], arrows: [{ tip: edge, dir: Math.hypot(...sub(text, c)) > r ? mul(dir, -1) : dir }], text };
  }
  if (d.type === 'angle') {
    const e1 = L.entity(d.items[1]);
    if (e0?.type !== 'line' || e1?.type !== 'line') return null;
    const a1 = L.point(e0.a);
    const b1 = L.point(e0.b);
    const a2 = L.point(e1.a);
    const b2 = L.point(e1.b);
    if (!a1 || !b1 || !a2 || !b2) return null;
    const d1 = sub(b1, a1);
    const d2 = sub(b2, a2);
    const den = d1[0] * d2[1] - d1[1] * d2[0];
    // Where the two lines cross (or the first line's start if they never do).
    const t = Math.abs(den) > 1e-9 ? ((a2[0] - a1[0]) * d2[1] - (a2[1] - a1[1]) * d2[0]) / den : 0;
    const x = add(a1, mul(d1, t));
    const text = d.pos ?? add(x, mul(norm(add(norm(d1), norm(d2))), gap * 3));
    const r = Math.hypot(...sub(text, x));
    const ang = (v: P2) => Math.atan2(v[1], v[0]);
    // Pick the ray of each line that is nearest the text, and sweep between them.
    const ray = (dv: P2): number => {
      const a = ang(dv);
      const tt = ang(sub(text, x));
      const diff = Math.abs(((a - tt + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
      return diff <= Math.PI / 2 ? a : a + Math.PI;
    };
    let s = ray(d1);
    let e = ray(d2);
    let sweep = ((e - s + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
    if (sweep < 0) {
      [s, e] = [e, s];
      sweep = -sweep;
    }
    const arc: P2[] = [];
    for (let i = 0; i <= 24; i++) arc.push(add(x, [r * Math.cos(s + (sweep * i) / 24), r * Math.sin(s + (sweep * i) / 24)]));
    return { lines: [arc], arrows: [], text };
  }
  const anchors = dimAnchors(points, entities, d);
  if (!anchors) return null;
  const [a, b] = anchors;
  let along: P2;
  if (d.type === 'hdistance') along = [1, 0];
  else if (d.type === 'vdistance') along = [0, 1];
  else along = norm(sub(b, a));
  if (Math.hypot(...sub(b, a)) < 1e-9) along = [1, 0];
  const perp: P2 = [-along[1], along[0]];
  const mid = mul(add(a, b), 0.5);
  const text = d.pos ?? add(mid, mul(perp, gap * 2));
  // The dimension line goes through the text, parallel to what is measured.
  const off = dot(sub(text, a), perp);
  const pa = add(a, mul(perp, off));
  const pb = add(a, add(mul(along, dot(sub(b, a), along)), mul(perp, off)));
  const ext = (from: P2, to: P2): P2[] => {
    const dir = norm(sub(to, from));
    return [add(from, mul(dir, gap * 0.25)), add(to, mul(dir, gap * 0.4))];
  };
  const lines: P2[][] = [[pa, pb]];
  if (Math.hypot(...sub(pa, a)) > 1e-6) lines.push(ext(a, pa));
  if (Math.hypot(...sub(pb, b)) > 1e-6) lines.push(ext(b, pb));
  const dir = norm(sub(pb, pa));
  return {
    lines,
    arrows: [
      { tip: pa, dir: mul(dir, -1) },
      { tip: pb, dir },
    ],
    text,
  };
}
