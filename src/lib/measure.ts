// The Measure tool: sizes of one thing, or the distance and angle between two.

import { geoToWorld, localGeo, type Geo, type Pose } from './assembly';
import type { BuiltPart } from './build';
import type { GeoRef } from './doc';
import { bestMatch, edgeScore, faceScore } from './frames';
import { cross, dot, len, normalize, sub, type Vec3 } from './quat';

export interface Reading {
  label: string;
  /** mm, degrees, mm² or plain text, by `kind`. */
  value: number;
  kind: 'length' | 'angle' | 'area';
}

/** Area of one face of a built part, from its triangles. */
export function faceArea(built: BuiltPart, faceIndex: number): number {
  const f = built.faces[faceIndex];
  if (!f) return 0;
  let area = 0;
  const p = built.positions;
  const v = (i: number): Vec3 => [p[i * 3], p[i * 3 + 1], p[i * 3 + 2]];
  for (let i = f.start; i < f.start + f.count; i += 3) {
    const a = v(built.indices[i]);
    const b = v(built.indices[i + 1]);
    const c = v(built.indices[i + 2]);
    area += len(cross(sub(b, a), sub(c, a))) / 2;
  }
  return area;
}

export function edgeLength(pts: number[]): number {
  let l = 0;
  for (let i = 3; i < pts.length; i += 3) l += Math.hypot(pts[i] - pts[i - 3], pts[i + 1] - pts[i - 2], pts[i + 2] - pts[i - 1]);
  return l;
}

/** What Measure shows for a single face, edge or corner. */
export function measureOne(built: BuiltPart | null, ref: GeoRef, pose: Pose): Reading[] {
  const out: Reading[] = [];
  if (!built) return out;
  if (ref.t === 'face') {
    const i = bestMatch(built.faces, (f) => faceScore(ref.sig, f.sig));
    if (i < 0) return out;
    out.push({ label: 'Area', value: faceArea(built, i), kind: 'area' });
    const f = built.faces[i];
    if (f.sig.kind === 'cylinder' && f.sig.r) out.push({ label: 'Diameter', value: f.sig.r * 2, kind: 'length' });
  } else if (ref.t === 'edge') {
    const i = bestMatch(built.edges, (e) => edgeScore(ref.sig, e.sig));
    if (i < 0) return out;
    const e = built.edges[i];
    out.push({ label: e.circle ? 'Arc length' : 'Length', value: edgeLength(e.pts), kind: 'length' });
    if (e.circle) {
      out.push({ label: 'Diameter', value: e.circle.r * 2, kind: 'length' });
      out.push({ label: 'Radius', value: e.circle.r, kind: 'length' });
    }
  } else {
    const g = localGeo(built, ref);
    if (g?.t === 'point') {
      const w = geoToWorld(g, pose) as Extract<Geo, { t: 'point' }>;
      out.push({ label: 'X', value: w.p[0], kind: 'length' }, { label: 'Y', value: w.p[1], kind: 'length' }, { label: 'Z', value: w.p[2], kind: 'length' });
    }
  }
  return out;
}

const pointLine = (p: Vec3, l: Extract<Geo, { t: 'line' }>): number => len(cross(sub(p, l.p), l.d));
const pointPlane = (p: Vec3, pl: Extract<Geo, { t: 'plane' }>): number => Math.abs(dot(sub(p, pl.p), pl.n));
const acuteDeg = (a: Vec3, b: Vec3): number => {
  const c = Math.min(1, Math.abs(dot(normalize(a), normalize(b))));
  return (Math.acos(c) * 180) / Math.PI;
};

/** Distance and angle between two things in the same space. */
export function measureTwo(a: Geo, b: Geo): Reading[] {
  const out: Reading[] = [];
  const dist = (v: number) => out.push({ label: 'Distance', value: v, kind: 'length' });
  const angle = (v: number) => out.push({ label: 'Angle', value: v, kind: 'angle' });
  const [g, h] = a.t === 'point' || (a.t === 'line' && b.t === 'plane') ? [a, b] : [b, a];
  if (g.t === 'point' && h.t === 'point') dist(len(sub(g.p, h.p)));
  else if (g.t === 'point' && h.t === 'line') dist(pointLine(g.p, h));
  else if (g.t === 'point' && h.t === 'plane') dist(pointPlane(g.p, h));
  else if (g.t === 'line' && h.t === 'plane') {
    const ang = 90 - acuteDeg(g.d, h.n);
    if (ang < 1e-6) dist(pointPlane(g.p, h));
    else angle(ang);
  } else if (g.t === 'line' && h.t === 'line') {
    const n = cross(g.d, h.d);
    if (len(n) < 1e-9) dist(pointLine(g.p, h));
    else {
      dist(Math.abs(dot(sub(h.p, g.p), normalize(n))));
      angle(acuteDeg(g.d, h.d));
    }
  } else if (g.t === 'plane' && h.t === 'plane') {
    const ang = acuteDeg(g.n, h.n);
    if (ang < 1e-6) dist(pointPlane(g.p, h));
    else angle(ang);
  }
  const d = sub(b.p, a.p);
  out.push({ label: 'Delta X', value: Math.abs(d[0]), kind: 'length' }, { label: 'Delta Y', value: Math.abs(d[1]), kind: 'length' }, { label: 'Delta Z', value: Math.abs(d[2]), kind: 'length' });
  return out;
}

/**
 * Volume and centre of mass of a closed triangle mesh (signed tetrahedra from
 * the origin), in the mesh's own units.
 */
export function meshMass(positions: ArrayLike<number>, indices: ArrayLike<number>): { volume: number; centre: [number, number, number] } {
  let v = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = indices[t] * 3;
    const b = indices[t + 1] * 3;
    const c = indices[t + 2] * 3;
    const ax = positions[a], ay = positions[a + 1], az = positions[a + 2];
    const bx = positions[b], by = positions[b + 1], bz = positions[b + 2];
    const qx = positions[c], qy = positions[c + 1], qz = positions[c + 2];
    const d = (ax * (by * qz - bz * qy) - ay * (bx * qz - bz * qx) + az * (bx * qy - by * qx)) / 6;
    v += d;
    cx += (d * (ax + bx + qx)) / 4;
    cy += (d * (ay + by + qy)) / 4;
    cz += (d * (az + bz + qz)) / 4;
  }
  return Math.abs(v) < 1e-12 ? { volume: 0, centre: [0, 0, 0] } : { volume: Math.abs(v), centre: [cx / v, cy / v, cz / v] };
}
