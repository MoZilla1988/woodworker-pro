// Sketch planes as frames in part space, and matching remembered faces and
// edges ("signatures") to the faces and edges of a rebuilt part.

import type { EdgeSig, FaceSig, Frame } from './doc';
import { add, cross, dot, len, normalize, scale, sub, type Vec3 } from './quat';

/** The three standard planes, laid out like SolidWorks (Y is up). */
export const STD_FRAMES: Record<'front' | 'top' | 'right', Frame> = {
  front: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
  top: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 0, -1], n: [0, 1, 0] },
  right: { o: [0, 0, 0], x: [0, 0, -1], y: [0, 1, 0], n: [1, 0, 0] },
};

export const STD_NAMES = { front: 'Front Plane', top: 'Top Plane', right: 'Right Plane' } as const;

const tidy = (v: Vec3): Vec3 => v.map((c) => (Math.abs(c) < 1e-9 ? 0 : Math.abs(c - Math.round(c)) < 1e-9 ? Math.round(c) : c)) as Vec3;

/**
 * The sketch frame for a flat face (or any plane) through `p` with outward
 * normal `n`. Its origin is the part origin dropped onto the plane, so sketch
 * coordinates stay put when the face changes size.
 */
export function frameFor(p: Vec3, n0: Vec3): Frame {
  const n = tidy(normalize(n0));
  let x: Vec3;
  if (Math.abs(n[1]) > 0.999) x = [1, 0, 0];
  else x = tidy(normalize(cross([0, 1, 0], n)));
  const y = tidy(normalize(cross(n, x)));
  const o = tidy(scale(n, dot(p, n)));
  return { o, x, y, n };
}

export const offsetFrame = (f: Frame, d: number): Frame => ({ ...f, o: add(f.o, scale(f.n, d)) });

export const to3 = (f: Frame, x: number, y: number): Vec3 => [f.o[0] + f.x[0] * x + f.y[0] * y, f.o[1] + f.x[1] * x + f.y[1] * y, f.o[2] + f.x[2] * x + f.y[2] * y];

/** A 3D point dropped onto the frame, in sketch coordinates. */
export const to2 = (f: Frame, p: Vec3): [number, number] => {
  const d = sub(p, f.o);
  return [dot(d, f.x), dot(d, f.y)];
};

const dist = (a: Vec3, b: Vec3) => len(sub(a, b));

/** How badly a face matches a remembered one (0 = the same; Infinity = cannot be it). */
export function faceScore(sig: FaceSig, f: FaceSig): number {
  if (sig.kind !== f.kind) return Infinity;
  if (sig.kind === 'plane') {
    const al = dot(sig.n, f.n);
    if (al < 0.99) return Infinity;
    // Distance between the planes counts most, then how far the middles are apart.
    return Math.abs(dot(sub(f.p, sig.p), sig.n)) * 10 + dist(sig.p, f.p);
  }
  if (sig.kind === 'cylinder') {
    if (Math.abs(dot(sig.n, f.n)) < 0.99) return Infinity;
    const d = sub(f.p, sig.p);
    const off = len(sub(d, scale(sig.n, dot(d, sig.n))));
    return off * 10 + Math.abs((sig.r ?? 0) - (f.r ?? 0)) * 5 + dist(sig.p, f.p) * 0.1;
  }
  return dist(sig.p, f.p);
}

export function edgeScore(sig: EdgeSig, e: EdgeSig): number {
  if (sig.kind !== e.kind) return Infinity;
  const same = dist(sig.a, e.a) + dist(sig.b, e.b);
  const swapped = dist(sig.a, e.b) + dist(sig.b, e.a);
  return Math.min(same, swapped) + dist(sig.m, e.m);
}

export function bestMatch<T>(items: T[], score: (t: T) => number): number {
  let best = -1;
  let bestScore = Infinity;
  items.forEach((t, i) => {
    const s = score(t);
    if (s < bestScore) {
      bestScore = s;
      best = i;
    }
  });
  return best;
}

/** Centre, normal and radius of the circle through three points. */
export function circleFrom3(a: Vec3, b: Vec3, c: Vec3): { c: Vec3; n: Vec3; r: number } | null {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const n = cross(ab, ac);
  const n2 = dot(n, n);
  if (n2 < 1e-12) return null;
  const toC = scale(add(scale(cross(n, ab), dot(ac, ac)), scale(cross(ac, n), dot(ab, ab))), 1 / (2 * n2));
  return { c: add(a, toC), n: normalize(n), r: len(toC) };
}
