// Lofted Bend, made the "Bent" way: two open profiles on two planes are
// joined by flat facets with a real press-brake bend between each pair.
// Straight lines of the profiles give flat faces; arcs are split into a
// number of short facets (the Faceting Options). The result is ordinary
// flanges and bends, so it flattens exactly.

import type { Shape3D } from 'replicad';
import type { Frame, Id, SheetMetalParams } from './doc';
import { to3 } from './frames';
import { kernel } from './kernel';
import { cross, dot, len, normalize, scale, sub, type Vec3 } from './quat';
import { bendAllowance, childFrame, fCompose, fitBends, fLocal, place, type SmBend, type SmPanel, type SmState } from './sheetmetal';
import { arcMidpoint, arcSweep, type Loop, type P2, type Seg } from './sketch/profiles';

const RAD = Math.PI / 180;
const TAU = Math.PI * 2;
const Z: Vec3 = [0, 0, 1];

export type FacetBy = 'count' | 'chord' | 'length' | 'angle';

/** Signed sweep of an arc segment, from a to b. */
function sweepOf(s: Extract<Seg, { type: 'arc' }>): number {
  const ccwSweep = arcSweep(s.c, s.a, s.b);
  const m = arcMidpoint(s.c, s.a, s.b);
  const ccw = Math.hypot(m[0] - s.mid[0], m[1] - s.mid[1]) < Math.hypot(2 * s.c[0] - m[0] - s.mid[0], 2 * s.c[1] - m[1] - s.mid[1]);
  return ccw ? ccwSweep : ccwSweep - TAU;
}

/** How many facets an arc is split into. */
export function facetCount(r: number, sweep: number, by: FacetBy, value: number): number {
  const a = Math.abs(sweep);
  let n: number;
  switch (by) {
    case 'chord':
      n = value > 0 && value < r ? a / (2 * Math.acos(1 - value / r)) : 1;
      break;
    case 'length':
      n = value > 0 ? (a * r) / value : 1;
      break;
    case 'angle':
      n = value > 0 ? a / (value * RAD) : 1;
      break;
    default:
      n = value;
  }
  return Math.max(1, Math.min(64, Math.ceil(n - 1e-9)));
}

function pieces(s: Seg, n: number): P2[] {
  if (s.type === 'line') return Array.from({ length: n }, (_, i) => [s.a[0] + ((s.b[0] - s.a[0]) * (i + 1)) / n, s.a[1] + ((s.b[1] - s.a[1]) * (i + 1)) / n] as P2);
  if (s.type !== 'arc') throw new Error('Lofted Bend profiles are made of lines and arcs.');
  const a0 = Math.atan2(s.a[1] - s.c[1], s.a[0] - s.c[0]);
  const sw = sweepOf(s);
  return Array.from({ length: n }, (_, i) => {
    const t = a0 + (sw * (i + 1)) / n;
    return [s.c[0] + s.r * Math.cos(t), s.c[1] + s.r * Math.sin(t)] as P2;
  });
}

const startOf = (s: Seg): P2 => {
  if (s.type === 'line' || s.type === 'arc') return s.a;
  throw new Error('Lofted Bend profiles are made of lines and arcs.');
};

const reversed = (c: Loop): Loop => ({
  closed: c.closed,
  segs: [...c.segs].reverse().map((s) => {
    if (s.type === 'line') return { ...s, a: s.b, b: s.a };
    if (s.type === 'arc') return { ...s, a: s.b, b: s.a };
    return s;
  }),
});

/**
 * The two profiles as rows of points in space. When both have the same
 * number of lines and arcs, each pair is split into the same number of
 * pieces, so the facets run straight across from one profile to the other.
 */
export function facetProfiles(c1: Loop, f1: Frame, c2in: Loop, f2: Frame, by: FacetBy, value: number): { P: Vec3[]; Q: Vec3[] } {
  if (c1.closed || c2in.closed) throw new Error('Lofted Bend needs open profiles: leave a small gap in each sketch so the part can be unrolled.');
  if (!c1.segs.length || !c2in.segs.length) throw new Error('Both profile sketches need an open outline of lines and arcs.');
  const end = (c: Loop, f: Frame, last: boolean): Vec3 => {
    const s = c.segs[last ? c.segs.length - 1 : 0];
    if (s.type !== 'line' && s.type !== 'arc') throw new Error('Lofted Bend profiles are made of lines and arcs.');
    const p = last ? s.b : s.a;
    return to3(f, p[0], p[1]);
  };
  // Run the second profile the same way round as the first.
  const straight = len(sub(end(c1, f1, false), end(c2in, f2, false))) + len(sub(end(c1, f1, true), end(c2in, f2, true)));
  const crossed = len(sub(end(c1, f1, false), end(c2in, f2, true))) + len(sub(end(c1, f1, true), end(c2in, f2, false)));
  const c2 = crossed < straight - 1e-9 ? reversed(c2in) : c2in;
  const count = (s: Seg): number => (s.type === 'arc' ? facetCount(s.r, sweepOf(s), by, value) : 1);
  const row = (c: Loop, f: Frame, ns: number[]): Vec3[] => {
    const a = startOf(c.segs[0]);
    const out: Vec3[] = [to3(f, a[0], a[1])];
    c.segs.forEach((s, i) => pieces(s, ns[i]).forEach((p) => out.push(to3(f, p[0], p[1]))));
    return out;
  };
  if (c1.segs.length === c2.segs.length) {
    const ns = c1.segs.map((s, i) => Math.max(count(s), count(c2.segs[i])));
    return { P: row(c1, f1, ns), Q: row(c2, f2, ns) };
  }
  return { P: row(c1, f1, c1.segs.map(count)), Q: row(c2, f2, c2.segs.map(count)) };
}

interface Tri {
  pts: [Vec3, Vec3, Vec3];
  n: Vec3;
  /** Index ranges on the two rows this triangle touches. */
  i0: number;
  i1: number;
  j0: number;
  j1: number;
}

export interface LoftSpec {
  P: Vec3[];
  Q: Vec3[];
  params: SheetMetalParams;
  radius: number;
  /** Thickness on the other side of the profiles. */
  reverse?: boolean;
  id: Id;
}

/** Flanges and bends joining two rows of points. */
export function loftedSheet(spec: LoftSpec): SmState {
  const k = kernel();
  const { P, Q, params } = spec;
  const t = params.thickness;
  const R = spec.radius;
  if (!(t > 0)) throw new Error('The sheet thickness must be more than zero.');
  const n = P.length - 1;
  const m = Q.length - 1;
  if (n < 1 || m < 1) throw new Error('Both profile sketches need an open outline of lines and arcs.');
  // Walk along both rows together, one triangle at a time.
  const tris: Tri[] = [];
  let i = 0;
  let j = 0;
  const flip = spec.reverse ? -1 : 1;
  while (i < n || j < m) {
    const stepP = j >= m || (i < n && (i + 1) / n <= (j + 1) / m + 1e-12);
    const across = sub(Q[j], P[i]);
    if (stepP) {
      const nn = cross(sub(P[i + 1], P[i]), across);
      if (len(nn) > 1e-9) tris.push({ pts: [P[i], P[i + 1], Q[j]], n: scale(normalize(nn), flip), i0: i, i1: i + 1, j0: j, j1: j });
      i++;
    } else {
      const nn = cross(sub(Q[j + 1], Q[j]), across);
      if (len(nn) > 1e-9) tris.push({ pts: [P[i], Q[j + 1], Q[j]], n: scale(normalize(nn), flip), i0: i, i1: i, j0: j, j1: j + 1 });
      j++;
    }
  }
  if (!tris.length) throw new Error('The two profiles are on top of each other. Put them on two planes a distance apart.');
  // Neighbours in the same plane make one flat face.
  const groups: { n: Vec3; i0: number; i1: number; j0: number; j1: number }[] = [];
  for (const tr of tris) {
    const g = groups[groups.length - 1];
    if (g && dot(g.n, tr.n) > 1 - 1e-9) {
      g.i1 = tr.i1;
      g.j1 = tr.j1;
    } else groups.push({ n: tr.n, i0: tr.i0, i1: tr.i1, j0: tr.j0, j1: tr.j1 });
  }
  const outline = (g: (typeof groups)[number]): Vec3[] => [...P.slice(g.i0, g.i1 + 1), ...Q.slice(g.j0, g.j1 + 1).reverse()];
  const centre = (pts: Vec3[]): Vec3 => scale(pts.reduce((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]] as Vec3, [0, 0, 0] as Vec3), 1 / pts.length);
  const slabOf = (pts: Vec3[], frame: Frame): Shape3D => {
    const local = pts.map((p) => fLocal(frame, p));
    if (local.some((p) => Math.abs(p[2]) > 1e-4)) throw new Error('A face of the lofted bend could not be laid out. Check that the profiles are open and do not cross.');
    return k.basicFaceExtrusion(k.makePolygon(local.map((p) => [p[0], p[1], 0] as Vec3)), new k.Vector([0, 0, t])) as Shape3D;
  };
  const pid = (g: number) => `${spec.id}p${g}`;
  const g0 = groups[0];
  const x0 = normalize(sub(Q[g0.j0], P[g0.i0]));
  const rootFrame: Frame = { o: P[g0.i0], x: x0, y: cross(g0.n, x0), n: g0.n };
  const frames: Frame[] = [rootFrame];
  const slabs: Shape3D[] = [slabOf(outline(g0), rootFrame)];
  const bends: SmBend[] = [];
  const BIG = 1e5;
  for (let g = 1; g < groups.length; g++) {
    const prev = groups[g - 1];
    const cur = groups[g];
    const Fp = frames[g - 1];
    // The edge the two faces share.
    const U = fLocal(Fp, P[prev.i1]);
    const V = fLocal(Fp, Q[prev.j1]);
    const e = normalize([V[0] - U[0], V[1] - U[1], 0]);
    let W: Vec3 = [e[1], -e[0], 0];
    const pc = fLocal(Fp, centre(outline(prev)));
    if (dot(sub(pc, U), W) > 0) W = scale(W, -1);
    const E = cross(W, Z);
    const A: Vec3 = [U[0], U[1], 0];
    const xv = dot(sub([V[0], V[1], 0], A), E);
    const angle = Math.acos(Math.max(-1, Math.min(1, dot(prev.n, cur.n)))) / RAD;
    if (angle > 179) throw new Error('The lofted bend folds back on itself.');
    const up = dot(sub(centre(outline(cur)), P[prev.i1]), prev.n) > 0;
    // The profiles run on the z = 0 face of the sheet: outside an upward bend, inside a downward one.
    const sb = (up ? R + t : R) * Math.tan(angle * RAD * 0.5);
    const bend: SmBend = {
      id: `${spec.id}b${g}`,
      parent: pid(g - 1),
      child: pid(g),
      A0: sub(A, scale(W, sb)),
      E,
      W,
      up,
      angle,
      radius: R,
      ba: bendAllowance(angle, R, t, params),
      x0: Math.min(0, xv),
      x1: Math.max(0, xv),
      cuts: [],
      foldedCuts: [],
      feature: spec.id,
    };
    const Fc = fCompose(Fp, childFrame(bend, t, true));
    frames.push(Fc);
    const edgeFrame: Frame = { o: bend.A0, x: E, y: W, n: Z };
    slabs[g - 1] = slabs[g - 1].cut(place(k.makeBox([-BIG, 0, -1], [BIG, BIG, t + 1]) as Shape3D, edgeFrame));
    slabs.push(slabOf(outline(cur), Fc).cut(k.makeBox([-BIG, -BIG, -1], [BIG, 0, t + 1]) as Shape3D));
    bends.push(bend);
  }
  const panels: SmPanel[] = slabs.map((slab, g) => {
    if (!slab.faces.length) throw new Error('A facet is too narrow for the bend radius. Use a smaller bend radius or fewer bends.');
    return { id: pid(g), slab };
  });
  const st: SmState = { params, panels, bends, root: pid(0), rootFrame, flat: [], fixed: null, flatPattern: false, flatFixed: null };
  return fitBends(st);
}
