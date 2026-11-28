// 2D outline math for sketches made of lines and arcs. Points are (u, v) in mm.
// See ProfilePoint in model.ts for how `bulge` describes an arc.

import type { ProfilePoint, SketchShape } from './model';

export type P2 = [number, number];

const QUARTER_BULGE = Math.tan(Math.PI / 8); // a 90 degree arc

/** Unit normal pointing to the right of travel from a to b, and the chord length. */
function rightNormal(a: P2, b: P2): { n: P2; len: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  return { n: len === 0 ? [0, 0] : [dy / len, -dx / len], len };
}

/** The middle point of the arc from a to b with the given bulge. */
export function arcMid(a: P2, b: P2, bulge: number): P2 {
  const { n, len } = rightNormal(a, b);
  const s = (bulge * len) / 2;
  return [(a[0] + b[0]) / 2 + n[0] * s, (a[1] + b[1]) / 2 + n[1] * s];
}

/** Bulge of the arc that starts at a, ends at b and passes through q. 0 if they line up. */
export function bulgeThrough(a: P2, b: P2, q: P2): number {
  const { n, len } = rightNormal(a, b);
  if (len === 0) return 0;
  // Signed offset of q from the chord, positive to the right.
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  const off = (q[0] - mx) * n[0] + (q[1] - my) * n[1];
  if (Math.abs(off) < 1e-6) return 0;
  // Circle through a, b, q: its center lies on the chord's perpendicular bisector.
  // Distance along that line from the chord midpoint: t, with |c - a| = |c - q|.
  const half = len / 2;
  const along = (q[0] - mx) * -n[1] + (q[1] - my) * n[0]; // q along the chord
  // In chord coordinates (x along, y = offset to the right) the center is (0, yc).
  const yc = (along * along + off * off - half * half) / (2 * off);
  const r = Math.hypot(half, yc);
  // The arc crosses x = 0 on q's side; that signed height over half the chord is the bulge.
  return (yc + Math.sign(off) * r) / half;
}

/** Radius of the arc from a to b with this bulge (Infinity for a line). */
export function arcRadius(a: P2, b: P2, bulge: number): number {
  if (!bulge) return Infinity;
  const half = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2;
  const s = Math.abs(bulge) * half;
  return (s * s + half * half) / (2 * s);
}

/** Bulge for the shorter arc of radius r between a and b, keeping `sign`'s side. */
export function bulgeForRadius(a: P2, b: P2, r: number, sign: number): number {
  const half = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2;
  if (half === 0) return 0;
  const radius = Math.max(r, half);
  const s = radius - Math.sqrt(radius * radius - half * half);
  return (sign >= 0 ? 1 : -1) * (s / half);
}

/** Points along the closed outline, with arcs split into short segments. */
export function sampleProfile(points: ProfilePoint[], closed = true, perArc = 24): P2[] {
  const out: P2[] = [];
  const count = closed ? points.length : points.length - 1;
  for (let i = 0; i < count; i++) {
    const a: P2 = [points[i].u, points[i].v];
    const nb = points[(i + 1) % points.length];
    const b: P2 = [nb.u, nb.v];
    out.push(a);
    const bulge = points[i].bulge ?? 0;
    if (bulge) {
      for (let k = 1; k < perArc; k++) out.push(arcPoint(a, b, bulge, k / perArc));
    }
  }
  if (closed && points.length) out.push([points[0].u, points[0].v]);
  else if (points.length) out.push([points.at(-1)!.u, points.at(-1)!.v]);
  return out;
}

/** A point a fraction t of the way along the arc from a to b. */
export function arcPoint(a: P2, b: P2, bulge: number, t: number): P2 {
  const { n, len } = rightNormal(a, b);
  const theta = 4 * Math.atan(bulge); // signed included angle
  const r = len / (2 * Math.sin(Math.abs(theta) / 2));
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  // Center sits on the opposite side of the bulge.
  const d = (Math.sign(bulge) * (len / 2)) / Math.tan(Math.abs(theta) / 2);
  const c: P2 = [mx - n[0] * d, my - n[1] * d];
  const a0 = Math.atan2(a[1] - c[1], a[0] - c[0]);
  // Bulging right of travel sweeps counter-clockwise around a center on the left.
  const ang = a0 + theta * t;
  return [c[0] + r * Math.cos(ang), c[1] + r * Math.sin(ang)];
}

export function profileBounds(points: ProfilePoint[]): { min: P2; max: P2 } {
  const pts = sampleProfile(points, true, 64);
  const min: P2 = [Infinity, Infinity];
  const max: P2 = [-Infinity, -Infinity];
  for (const [u, v] of pts) {
    min[0] = Math.min(min[0], u);
    min[1] = Math.min(min[1], v);
    max[0] = Math.max(max[0], u);
    max[1] = Math.max(max[1], v);
  }
  return { min, max };
}

/** Rectangle (optionally with rounded corners) or circle as an outline. */
export function shapeToProfile(s: SketchShape): ProfilePoint[] {
  if (s.kind === 'profile') return s.points;
  if (s.kind === 'circle') {
    const r = s.d / 2;
    return [
      { u: s.u - r, v: s.v, bulge: -1 },
      { u: s.u + r, v: s.v, bulge: -1 },
    ];
  }
  const u0 = Math.min(s.u, s.u + s.w);
  const v0 = Math.min(s.v, s.v + s.h);
  const w = Math.abs(s.w);
  const h = Math.abs(s.h);
  const r = Math.min(Math.max(s.r ?? 0, 0), w / 2, h / 2);
  if (r <= 0) {
    return [
      { u: u0, v: v0 },
      { u: u0 + w, v: v0 },
      { u: u0 + w, v: v0 + h },
      { u: u0, v: v0 + h },
    ];
  }
  // Counter-clockwise with outward (right-bowing) quarter arcs at each corner.
  const pts: ProfilePoint[] = [
    { u: u0 + r, v: v0 },
    { u: u0 + w - r, v: v0, bulge: QUARTER_BULGE },
    { u: u0 + w, v: v0 + r },
    { u: u0 + w, v: v0 + h - r, bulge: QUARTER_BULGE },
    { u: u0 + w - r, v: v0 + h },
    { u: u0 + r, v: v0 + h, bulge: QUARTER_BULGE },
    { u: u0, v: v0 + h - r },
    { u: u0, v: v0 + r, bulge: QUARTER_BULGE },
  ];
  return dropZeroLengthSegments(pts);
}

/** Remove points that sit on top of the next one (e.g. a fully rounded side). */
function dropZeroLengthSegments(points: ProfilePoint[]): ProfilePoint[] {
  return points.filter((p, i) => {
    const n = points[(i + 1) % points.length];
    const zero = Math.hypot(n.u - p.u, n.v - p.v) < 1e-9;
    return !(zero && !p.bulge);
  });
}

/** Move an outline, and optionally swap u and v (a mirror, so arcs flip side). */
export function transformProfile(points: ProfilePoint[], du: number, dv: number, swap: boolean): ProfilePoint[] {
  return points.map((p) => {
    const u = p.u + du;
    const v = p.v + dv;
    const q: ProfilePoint = swap ? { u: v, v: u } : { u, v };
    if (p.bulge) q.bulge = swap ? -p.bulge : p.bulge;
    return q;
  });
}

/** True if the shape needs a real outline (anything but a plain rectangle). */
export function isCurvedOrShaped(s: SketchShape): boolean {
  return s.kind === 'circle' || s.kind === 'profile' || (s.kind === 'rect' && (s.r ?? 0) > 0);
}
