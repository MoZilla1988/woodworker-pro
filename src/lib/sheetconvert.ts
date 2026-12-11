// Turning a solid into sheet metal, the SolidWorks way:
//  - Convert to Sheet Metal: pick a fixed face and the edges to bend; the
//    faces of the solid become flanges of a set thickness, the other corners
//    are ripped open with a gap.
//  - Rip: open a gap along the corner of a thin-walled (shelled) part.
//  - Insert Bends: a thin-walled part with sharp corners becomes sheet metal,
//    every corner a bend, laid flat (Flatten-Bends) and bent back (Process-Bends).
//
// All of them walk the flat faces of the solid outward from the fixed face,
// across the bend edges, and build the same flanges-and-bends model the other
// sheet metal features use, so the result unfolds like any other part.

import type { Face, Shape3D } from 'replicad';
import type { EdgeSig, FaceSig, Frame, Id, SheetMetalParams } from './doc';
import { frameFor } from './frames';
import { kernel } from './kernel';
import { add, cross, dot, len, normalize, scale, sub, type Vec3 } from './quat';
import { bendAllowance, childFrame, fCompose, fDir, fInverse, fitBends, fLocal, frameBox, lapWalls, miterWalls, place, type SmBend, type SmPanel, type SmState } from './sheetmetal';

const RAD = Math.PI / 180;
const Z: Vec3 = [0, 0, 1];
const tup = (v: { x: number; y: number; z: number }): Vec3 => [v.x, v.y, v.z];

interface FlatFace {
  face: Face;
  n: Vec3;
  c: Vec3;
  bb: number[][];
  lines: { a: Vec3; b: Vec3 }[];
}

interface Link {
  f1: number;
  f2: number;
  a: Vec3;
  b: Vec3;
}

const same = (p: Vec3, q: Vec3, tol = 1e-3) => len(sub(p, q)) < tol;
const sameEdge = (a1: Vec3, b1: Vec3, a2: Vec3, b2: Vec3, tol = 1e-3) => (same(a1, a2, tol) && same(b1, b2, tol)) || (same(a1, b2, tol) && same(b1, a2, tol));

/** The flat faces of a solid and the straight edges where two of them meet. */
export function flatFaces(body: Shape3D): { faces: FlatFace[]; links: Link[] } {
  const faces: FlatFace[] = [];
  for (const face of body.faces) {
    if (face.geomType !== 'PLANE') continue;
    const c = face.center;
    const lines: FlatFace['lines'] = [];
    for (const e of face.edges) {
      if (e.geomType !== 'LINE') continue;
      lines.push({ a: tup(e.startPoint), b: tup(e.endPoint) });
    }
    faces.push({ face, n: normalize(tup(face.normalAt(c))), c: tup(c), bb: face.boundingBox.bounds, lines });
  }
  const links: Link[] = [];
  for (let i = 0; i < faces.length; i++)
    for (const l of faces[i].lines)
      for (let j = i + 1; j < faces.length; j++) if (faces[j].lines.some((m) => sameEdge(l.a, l.b, m.a, m.b))) links.push({ f1: i, f2: j, a: l.a, b: l.b });
  return { faces, links };
}

/** How thick the wall under a flat face is: the distance to the nearest face on the other side of the metal. */
export function wallThickness(faces: FlatFace[], i: number): number | null {
  const f = faces[i];
  let best: number | null = null;
  for (const g of faces) {
    if (g === f || dot(g.n, f.n) > -0.9999) continue;
    const d = dot(sub(f.c, g.c), f.n);
    if (d < 1e-6) continue;
    const q = sub(f.c, scale(f.n, d));
    const tol = 1e-3;
    if (q.some((v, k) => v < g.bb[0][k] - tol || v > g.bb[1][k] + tol)) continue;
    if (best === null || d < best) best = d;
  }
  return best;
}

function findFace(faces: FlatFace[], sig: FaceSig): number {
  let best = -1;
  let bestD = Infinity;
  faces.forEach((f, i) => {
    if (dot(f.n, sig.n) < 0.9999 || Math.abs(dot(sub(sig.p, f.c), f.n)) > 1e-2) return;
    const d = len(sub(sig.p, f.c));
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

const findLink = (links: Link[], e: EdgeSig): number => links.findIndex((l) => sameEdge(l.a, l.b, e.a, e.b, 1e-2));

export interface SkinSpec {
  fixed: FaceSig;
  params: SheetMetalParams;
  radius: number;
  /** Edges to bend, or 'all': every corner between walls (Insert Bends). */
  bends: EdgeSig[] | 'all';
  /** Corners to leave open (Insert Bends' Edges to rip). */
  rips: EdgeSig[];
  /** Metal on the outside of the picked faces instead of inside (Reverse thickness). */
  reverse?: boolean;
  /** How ripped corners meet. */
  ripKind: 'butt' | 'overlap' | 'underlap';
  gap: number;
  /** Insert Bends: the walls are the solid itself (take its thickness, keep its holes and cut-outs). */
  thin: boolean;
  id: Id;
}

/** Build the flanges and bends of a sheet metal part from the flat faces of a solid. */
export function skinToSheet(body: Shape3D, spec: SkinSpec): SmState {
  const k = kernel();
  const { faces, links } = flatFaces(body);
  const root = findFace(faces, spec.fixed);
  if (root < 0) throw new Error('Pick a flat face of the part as the fixed face.');
  let t = spec.params.thickness;
  let isWall: (i: number) => boolean = () => true;
  if (spec.thin) {
    const found = wallThickness(faces, root);
    if (!found) throw new Error('The fixed face is not on a thin wall. Insert Bends needs a part with walls of one thickness (use Shell or a Thin Feature first).');
    t = found;
    const cache = new Map<number, boolean>();
    isWall = (i) => {
      if (!cache.has(i)) {
        const w = wallThickness(faces, i);
        cache.set(i, w !== null && Math.abs(w - t) < Math.max(1e-3, t * 1e-3));
      }
      return cache.get(i)!;
    };
  }
  if (!(t > 0)) throw new Error('The sheet thickness must be more than zero.');
  const R = spec.radius;
  const params = { ...spec.params, thickness: t };
  const ripSet = new Set(spec.rips.map((e) => findLink(links, e)).filter((i) => i >= 0));
  let bendLinks: number[];
  if (spec.bends === 'all') bendLinks = links.map((_, i) => i).filter((i) => !ripSet.has(i) && isWall(links[i].f1) && isWall(links[i].f2));
  else {
    bendLinks = spec.bends.map((e) => findLink(links, e));
    if (bendLinks.some((i) => i < 0)) throw new Error('One of the bend edges is not a straight edge between two flat faces of the part.');
  }
  // Walk outward from the fixed face across the bend edges.
  const parentOf = new Map<number, { link: number; parent: number }>();
  const order: number[] = [root];
  const reached = new Set<number>([root]);
  const used = new Set<number>();
  for (let q = 0; q < order.length; q++) {
    const p = order[q];
    for (const li of bendLinks) {
      const l = links[li];
      if (l.f1 !== p && l.f2 !== p) continue;
      const c = l.f1 === p ? l.f2 : l.f1;
      if (reached.has(c)) continue;
      reached.add(c);
      used.add(li);
      parentOf.set(c, { link: li, parent: p });
      order.push(c);
    }
  }
  const loops = bendLinks.filter((li) => !used.has(li) && reached.has(links[li].f1) && reached.has(links[li].f2));
  if (loops.length)
    throw new Error(
      spec.thin
        ? 'The walls close on themselves, so the part cannot be laid flat. Open the corners first with Rip, or pick them under Edges to rip.'
        : 'These bend edges close a loop, so the part cannot be laid flat. Leave one corner out: it becomes a rip.',
    );
  if (spec.bends !== 'all' && bendLinks.some((li) => !used.has(li))) throw new Error('One of the bend edges does not connect to the fixed face. Pick bend edges outward from the fixed face.');

  const skinZ = spec.reverse ? 0 : t;
  const pid = (i: number) => `${spec.id}p${i}`;
  const worldFrame = new Map<number, Frame>();
  const slabs = new Map<number, Shape3D>();
  const slabOf = (i: number, frame: Frame): Shape3D => {
    const f = faces[i];
    let solid = k.basicFaceExtrusion(f.face.clone() as Face, new k.Vector(scale(f.n, spec.reverse ? t : -t))) as Shape3D;
    if (spec.thin) solid = solid.intersect(body);
    return place(solid, fInverse(frame));
  };
  const f0 = frameFor(faces[root].c, faces[root].n);
  const rootFrame: Frame = { ...f0, o: sub(f0.o, scale(f0.n, skinZ)) };
  worldFrame.set(root, rootFrame);
  slabs.set(root, slabOf(root, rootFrame));
  const bends: SmBend[] = [];
  for (const c of order.slice(1)) {
    const { link, parent } = parentOf.get(c)!;
    const l = links[link];
    const Fp = worldFrame.get(parent)!;
    const pSlab = slabs.get(parent)!;
    const a = fLocal(Fp, l.a);
    const b = fLocal(Fp, l.b);
    const A: Vec3 = [a[0], a[1], 0];
    const e = normalize([b[0] - a[0], b[1] - a[1], 0]);
    let W: Vec3 = [e[1], -e[0], 0];
    // W points off the parent: a little box just inside the edge must be in the metal.
    const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, t / 2];
    const d = Math.min(t / 4, len(sub(b, a)) / 8);
    const probe = (w: Vec3): boolean => {
      const o = sub(mid, scale(w, 2 * d));
      try {
        return pSlab.intersect(k.makeBox([o[0] - d / 2, o[1] - d / 2, o[2] - d / 2], [o[0] + d / 2, o[1] + d / 2, o[2] + d / 2]) as Shape3D).faces.length > 0;
      } catch {
        return false;
      }
    };
    if (!probe(W)) W = scale(W, -1);
    const E = cross(W, Z);
    const xb = dot(sub([b[0], b[1], 0], A), E);
    const nP = faces[parent].n;
    const nC = faces[c].n;
    const angle = Math.acos(Math.max(-1, Math.min(1, dot(nP, nC)))) / RAD;
    if (angle < 0.05 || angle > 179) throw new Error('Two faces meet too flat or too sharp to bend there.');
    const convex = dot(nC, fDir(Fp, W)) > 0;
    const up = !convex;
    // The picked faces are the outside of the bend on a convex corner (metal inside), the inside on a concave one.
    const skinOutside = up ? skinZ === 0 : skinZ === t;
    const sb = (skinOutside ? R + t : R) * Math.tan(angle * RAD * 0.5);
    const bend: SmBend = {
      id: `${spec.id}b${c}`,
      parent: pid(parent),
      child: pid(c),
      A0: sub(A, scale(W, sb)),
      E,
      W,
      up,
      angle,
      radius: R,
      ba: bendAllowance(angle, R, t, params),
      x0: Math.min(0, xb),
      x1: Math.max(0, xb),
      cuts: [],
      foldedCuts: [],
      feature: spec.id,
    };
    const Fc = fCompose(Fp, childFrame(bend, t, true));
    if (dot(Fc.n, nC) < 0.999) throw new Error('A bend could not be worked out at one of the edges.');
    worldFrame.set(c, Fc);
    // The parent stops where the bend starts; so does the child.
    const edgeFrame: Frame = { o: bend.A0, x: E, y: W, n: Z };
    slabs.set(parent, pSlab.cut(frameBox(edgeFrame, [bend.x0 - 1e-4, 0, -1], [bend.x1 + 1e-4, sb + t + 1, t + 1])));
    slabs.set(c, slabOf(c, Fc).cut(k.makeBox([bend.x0 - 1e-4, -sb - t - 1, -1], [bend.x1 + 1e-4, 0, t + 1]) as Shape3D));
    bends.push(bend);
  }
  const panels: SmPanel[] = order.map((i) => {
    const slab = slabs.get(i)!;
    if (!slab.faces.length) throw new Error('A face is too small for the bend radius. Use a smaller bend radius.');
    return { id: pid(i), slab };
  });
  let st: SmState = { params, panels, bends, root: pid(root), rootFrame, flat: [], fixed: null, flatPattern: false, flatFixed: null };
  // Corners between two flanges that are not bends are rips: the flanges are trimmed so they meet with a gap.
  if (!spec.thin && !spec.reverse) {
    const gap = Math.max(spec.gap, 0.001);
    for (let li = 0; li < links.length; li++) {
      const l = links[li];
      if (used.has(li) || !reached.has(l.f1) || !reached.has(l.f2)) continue;
      if (spec.ripKind === 'butt') st = miterWalls(st, pid(l.f1), pid(l.f2), gap);
      else st = spec.ripKind === 'overlap' ? lapWalls(st, pid(l.f1), pid(l.f2), gap) : lapWalls(st, pid(l.f2), pid(l.f1), gap);
    }
  }
  return fitBends(st);
}

/** How many corners between the converted faces are left as rips (shown in the PropertyManager). */
export function ripCount(body: Shape3D, fixed: FaceSig, bendEdges: EdgeSig[]): number {
  const { faces, links } = flatFaces(body);
  const root = findFace(faces, fixed);
  if (root < 0) return 0;
  const bl = new Set(bendEdges.map((e) => findLink(links, e)).filter((i) => i >= 0));
  const reached = new Set<number>([root]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const li of bl) {
      const l = links[li];
      if (reached.has(l.f1) !== reached.has(l.f2)) {
        reached.add(l.f1);
        reached.add(l.f2);
        grew = true;
      }
    }
  }
  return links.filter((l, i) => !bl.has(i) && reached.has(l.f1) && reached.has(l.f2)).length;
}

/** Every straight edge around the fixed face (Convert to Sheet Metal's Collect All Bends). */
export function edgesAround(body: Shape3D, fixed: FaceSig): { a: Vec3; b: Vec3 }[] {
  const { faces, links } = flatFaces(body);
  const root = findFace(faces, fixed);
  if (root < 0) return [];
  return links.filter((l) => l.f1 === root || l.f2 === root).map((l) => ({ a: l.a, b: l.b }));
}

// ---------------------------------------------------------------- rip

export type RipDirection = 'both' | 'first' | 'second';

/** The slot a Rip cuts along a corner edge of a thin-walled part. */
export function ripTool(body: Shape3D, edge: EdgeSig, gap: number, direction: RipDirection): Shape3D {
  const { faces, links } = flatFaces(body);
  const li = findLink(links, edge);
  if (li < 0) throw new Error('Pick straight edges where two flat walls meet.');
  const l = links[li];
  const t = wallThickness(faces, l.f1) ?? wallThickness(faces, l.f2);
  if (!t) throw new Error('Rip works on thin-walled parts. Shell the part first.');
  const n1 = faces[l.f1].n;
  const n2 = faces[l.f2].n;
  const L = len(sub(l.b, l.a));
  const e = normalize(sub(l.b, l.a));
  const g = Math.max(gap, 0.01);
  const cosHalf = Math.sqrt(Math.max(0, (1 + dot(n1, n2)) / 2));
  if (cosHalf < 0.05) throw new Error('Pick an edge at a corner, where two walls meet at an angle.');
  // Into the metal, halfway between the two walls.
  const m = normalize(scale(add(n1, n2), -1));
  const square = Math.abs(dot(n1, n2)) < 1e-3;
  if (direction === 'both' || !square) {
    const depth = t / cosHalf + g;
    return frameBox({ o: l.a, x: e, y: cross(m, e), n: m }, [-0.01, -g / 2, -0.01], [L + 0.01, g / 2, depth]);
  }
  // One direction: only one wall is cut back, leaving the gap against the inside of the other wall.
  const [cutN, keepN] = direction === 'first' ? [n1, n2] : [n2, n1];
  // Which side of the corner is metal: on an outside corner the walls are behind the faces.
  const mid = add(l.a, scale(e, L / 2));
  const fCut = direction === 'first' ? faces[l.f1] : faces[l.f2];
  const outside = dot(sub(fCut.c, mid), keepN) < 0;
  const u = scale(keepN, outside ? -1 : 1);
  const v = scale(cutN, -1);
  const u0 = outside ? t : 0;
  let x = e;
  let o = l.a;
  if (dot(cross(x, u), v) < 0) {
    x = scale(e, -1);
    o = l.b;
  }
  return frameBox({ o, x, y: u, n: v }, [-0.01, u0, -0.01], [L + 0.01, u0 + g, t + 0.01]);
}
