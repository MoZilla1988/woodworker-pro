// Woodworking joinery. A joint ties two parts of an assembly together: the
// app works out where they meet and gives each part its half of the joint
// (a tenon on one, a mortise in the other). The halves are stored on the
// parts as "joint" features, so drawings and the cut list see them, and they
// are worked out again whenever a part changes size or moves.
//
// Everything here is plain arithmetic on the parts' bounding boxes, so parts
// are treated as boards: square stock that meets squarely.

import { poseApply, poseDir, poseInverse, poseMul, resolvePath, type GetBuilt, type Pose } from './assembly';
import { findDoc, type AssemblyDoc, type Feature, type Id, type JointFeature, type PartDoc, type Project } from './doc';
import { posedShape } from './interference';
import { add, scale, type Vec3 } from './quat';

export type JointKind = 'cut' | 'dado' | 'tongue' | 'tenon' | 'dowel' | 'biscuit' | 'dovetail' | 'box' | 'halfLap';

/** Sizes the user typed. Anything left out is worked out from the parts and follows them. */
export interface JointParams {
  /** How far the joint goes into the receiving part. */
  depth?: number;
  /** Tenon or tongue thickness. */
  thickness?: number;
  /** Tenon width. */
  width?: number;
  /** Number of dowels, biscuits, tails or fingers. */
  count?: number;
  /** Dowel diameter. */
  diameter?: number;
  /** Dowels: hole depth in the end of the first part. */
  depthA?: number;
  /** Biscuit size: #0, #10 or #20. */
  size?: 0 | 10 | 20;
  /** Dovetail slope as 1:slope (6 for softwood, 8 for hardwood). */
  slope?: number;
  /** Dovetail: width of the narrow end of the pins. */
  pin?: number;
}

export interface Joint {
  id: Id;
  name: string;
  kind: JointKind;
  /** The part that goes into the other one (tenon, tongue, tails), or the part that cuts. Component path. */
  a: Id[];
  /** The part that receives it (mortise, dado, pins), or the part that is cut. */
  b: Id[];
  params: JointParams;
  /** Half lap: swap which part keeps the top half. */
  flip?: boolean;
  suppressed?: boolean;
}

/** A simple solid in a part's own space, added to or cut from the part. */
export type JointSolid = { op: 'add' | 'cut' } & (
  | { t: 'prism'; o: Vec3; x: Vec3; y: Vec3; z: Vec3; pts: [number, number][]; h: number }
  | { t: 'cyl'; o: Vec3; d: Vec3; r: number; h: number }
  | { t: 'brep'; brep: string }
);

export const JOINT_KINDS: { kind: JointKind; label: string; name: string; a: string | null; b: string; hint: string }[] = [
  { kind: 'dado', label: 'Dado / Groove / Rabbet', name: 'Dado', a: 'Housed-End', b: 'Dado', hint: 'The end or edge of the first part is let into a channel in the second. Called a dado across the grain, a groove along it and a rabbet at an edge.' },
  { kind: 'tenon', label: 'Mortise and Tenon', name: 'Mortise-Tenon', a: 'Tenon', b: 'Mortise', hint: 'A tenon on the end of the first part fits a mortise in the second.' },
  { kind: 'dowel', label: 'Dowels', name: 'Dowel', a: 'Dowel-Holes', b: 'Dowel-Holes', hint: 'Matching holes in both parts for loose dowels.' },
  { kind: 'biscuit', label: 'Biscuits', name: 'Biscuit', a: 'Biscuit-Slots', b: 'Biscuit-Slots', hint: 'Matching slots in both parts for biscuits (#0, #10, #20).' },
  { kind: 'dovetail', label: 'Dovetail', name: 'Dovetail', a: 'Tails', b: 'Pins', hint: 'Tails on the end of the first part lock between pins on the second. A depth less than the full thickness gives half-blind dovetails.' },
  { kind: 'box', label: 'Box (Finger) Joint', name: 'Box-Joint', a: 'Fingers', b: 'Fingers', hint: 'Square interlocking fingers at a corner.' },
  { kind: 'halfLap', label: 'Half Lap', name: 'Half-Lap', a: 'Half-Lap', b: 'Half-Lap', hint: 'Each part gives up half its thickness where they cross or meet.' },
  { kind: 'tongue', label: 'Tongue and Groove', name: 'Tongue-Groove', a: 'Tongue', b: 'Groove', hint: 'A thin tongue along the first part fits a groove in the second.' },
  { kind: 'cut', label: 'Cut With Part', name: 'Cut-With-Part', a: null, b: 'Cut-With-Part', hint: 'Wherever the first part runs into the second, the second is cut away to fit it. The first part is not changed.' },
];

export const kindInfo = (kind: JointKind) => JOINT_KINDS.find((k) => k.kind === kind) ?? JOINT_KINDS[0];

/** Biscuit sizes: length, width and the slot each needs (4 mm cutter, 50 mm radius). */
export const BISCUITS: Record<number, { length: number; width: number }> = {
  0: { length: 47, width: 15 },
  10: { length: 53, width: 19 },
  20: { length: 56, width: 23 },
};
const BISCUIT_RADIUS = 50;
const BISCUIT_SLOT = 4;

export interface JointHardware {
  kind: 'dowel' | 'biscuit';
  /** Dowels. */
  diameter?: number;
  length?: number;
  /** Biscuits. */
  size?: number;
  qty: number;
}

export interface JointEval {
  /** The parts at each end; missing when a component is gone. */
  partA?: PartDoc;
  partB?: PartDoc;
  /** Which parts get a feature for this joint. */
  sides: ('a' | 'b')[];
  a: JointSolid[];
  b: JointSolid[];
  /** Plain-language reason the joint cannot be made right now. */
  error?: string;
  /** Every size as used, typed or automatic. */
  resolved: JointParams;
  /** What the cut in the second part is called (Dado, Groove, Rabbet, Mortise ...). */
  labelA: string | null;
  labelB: string;
  /** Size of the meeting area and the receiving part's thickness there. */
  width?: number;
  thickness?: number;
  into?: number;
  /** How much longer the first part gets. */
  grows: number;
  hardware?: JointHardware;
}

type Box = { min: Vec3; max: Vec3 };

const TOL = 0.02;
/** Cuts reach this far past an open side so no paper-thin skin is left behind. */
const OVER = 0.01;
const r6 = (x: number): number => {
  const v = Math.round(x * 1e6) / 1e6;
  return v === 0 ? 0 : v;
};
const v6 = (v: Vec3): Vec3 => [r6(v[0]), r6(v[1]), r6(v[2])];
const axis = (i: number, s = 1): Vec3 => [i === 0 ? s : 0, i === 1 ? s : 0, i === 2 ? s : 0];

/** A box moved by a pose, as a box again, and whether it stayed square to the axes. */
function boxIn(box: Box, pose: Pose): { box: Box; square: boolean } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const x of [box.min[0], box.max[0]])
    for (const y of [box.min[1], box.max[1]])
      for (const z of [box.min[2], box.max[2]]) {
        const w = poseApply(pose, [x, y, z]);
        for (let i = 0; i < 3; i++) {
          min[i] = Math.min(min[i], w[i]);
          max[i] = Math.max(max[i], w[i]);
        }
      }
  const square = [0, 1, 2].every((i) => Math.max(...poseDir(pose, axis(i)).map(Math.abs)) > 1 - 1e-6);
  return { box: { min, max }, square };
}

function moveSolid(s: JointSolid, pose: Pose): JointSolid {
  if (s.t === 'prism') return { ...s, o: v6(poseApply(pose, s.o)), x: v6(poseDir(pose, s.x)), y: v6(poseDir(pose, s.y)), z: v6(poseDir(pose, s.z)) };
  if (s.t === 'cyl') return { ...s, o: v6(poseApply(pose, s.o)), d: v6(poseDir(pose, s.d)) };
  return s;
}

const tidySolid = (s: JointSolid): JointSolid =>
  s.t === 'prism'
    ? { ...s, o: v6(s.o), x: v6(s.x), y: v6(s.y), z: v6(s.z), pts: s.pts.map((p) => [r6(p[0]), r6(p[1])] as [number, number]), h: r6(s.h) }
    : s.t === 'cyl'
      ? { ...s, o: v6(s.o), d: v6(s.d), r: r6(s.r), h: r6(s.h) }
      : s;

const pickStd = (want: number, sizes: number[]): number => sizes.reduce((best, s) => (Math.abs(s - want) < Math.abs(best - want) ? s : best), sizes[0]);

/**
 * Work out a joint: the solids to add to and cut from each part (in that
 * part's own space), or why it cannot be made.
 */
export function evalJoint(project: Project, asm: AssemblyDoc, joint: Joint, getBase: GetBuilt): JointEval {
  const info = kindInfo(joint.kind);
  const sides: ('a' | 'b')[] = info.a ? ['a', 'b'] : ['b'];
  const out: JointEval = { sides, a: [], b: [], resolved: { ...joint.params }, labelA: info.a, labelB: info.b, grows: 0 };
  const fail = (error: string): JointEval => ({ ...out, a: [], b: [], error });
  const ra = resolvePath(project, asm, joint.a);
  const rb = resolvePath(project, asm, joint.b);
  if (!ra || !rb) return fail('One of the parts of this joint is no longer in the assembly.');
  out.partA = ra.part;
  out.partB = rb.part;
  const builtA = getBase(ra.part, ra.configId);
  const builtB = getBase(rb.part, rb.configId);
  if (!builtA?.bbox || !builtB?.bbox) return fail('One of the parts is empty.');
  // Work in the receiving part's own space.
  const toB = poseMul(poseInverse(rb.pose), ra.pose);
  const toA = poseInverse(toB);
  const { box: a, square } = boxIn(builtA.bbox, toB);
  const b: Box = builtB.bbox;
  const lo: Vec3 = [0, 1, 2].map((i) => Math.max(a.min[i], b.min[i])) as Vec3;
  const hi: Vec3 = [0, 1, 2].map((i) => Math.min(a.max[i], b.max[i])) as Vec3;
  const ov = [0, 1, 2].map((i) => hi[i] - lo[i]);
  const overlapping = ov.every((d) => d > TOL);
  const finish = (sa: JointSolid[], sb: JointSolid[]): JointEval => ({ ...out, a: sa.map((s) => tidySolid(moveSolid(s, toA))), b: sb.map(tidySolid) });
  const boxPrism = (op: 'add' | 'cut', mn: Vec3, mx: Vec3): JointSolid => ({
    op,
    t: 'prism',
    o: mn,
    x: axis(0),
    y: axis(1),
    z: axis(2),
    pts: [
      [0, 0],
      [mx[0] - mn[0], 0],
      [mx[0] - mn[0], mx[1] - mn[1]],
      [0, mx[1] - mn[1]],
    ],
    h: mx[2] - mn[2],
  });
  /** Push the sides of a cut that lie on the outside of the receiving part a hair further out. */
  const overcut = (mn: Vec3, mx: Vec3, of: Box = b): [Vec3, Vec3] => [mn.map((v, i) => (v <= of.min[i] + TOL ? v - OVER : v)) as Vec3, mx.map((v, i) => (v >= of.max[i] - TOL ? v + OVER : v)) as Vec3];

  if (joint.kind === 'cut') {
    if (square && !overlapping) return fail('These parts do not run into each other, so there is nothing to cut. Move the first part into the second, or pick a joint such as Dado that works on parts that touch.');
    const boxVol = (builtA.bbox.max[0] - builtA.bbox.min[0]) * (builtA.bbox.max[1] - builtA.bbox.min[1]) * (builtA.bbox.max[2] - builtA.bbox.min[2]);
    if (square && Math.abs(builtA.volume - boxVol) < boxVol * 1e-4) return finish([], [boxPrism('cut', ...overcut(a.min, a.max))]);
    // A shaped part: cut with its real shape.
    const shape = posedShape(builtA, toB);
    if (!shape) return fail('The first part is empty.');
    try {
      return finish([], [{ op: 'cut', t: 'brep', brep: shape.serialize() as string }]);
    } finally {
      shape.delete?.();
    }
  }

  if (!square) return fail('These parts are not square to each other. Joints from the library need parts that meet at a right angle; use Cut With Part for angled parts.');

  if (overlapping) {
    if (joint.kind !== 'halfLap') return fail('These parts run into each other. Use Half Lap or Cut With Part, or move them so they just touch.');
    // Cross lap: split the shared block across its thinnest direction.
    const h = ov.indexOf(Math.min(...ov));
    const mid = (lo[h] + hi[h]) / 2;
    const lower: [Vec3, Vec3] = [lo, hi.map((v, i) => (i === h ? mid : v)) as Vec3];
    const upper: [Vec3, Vec3] = [lo.map((v, i) => (i === h ? mid : v)) as Vec3, hi];
    const [fromA, fromB] = joint.flip ? [lower, upper] : [upper, lower];
    out.width = Math.max(...ov);
    out.thickness = ov[h];
    out.resolved = { depth: ov[h] / 2 };
    // The first part's cut is given in the second part's space and moved over by finish().
    return finish([boxPrism('cut', ...overcut(...fromA, a))], [boxPrism('cut', ...overcut(...fromB))]);
  }

  const touching = [0, 1, 2].filter((i) => Math.abs(ov[i]) <= TOL);
  if (touching.length !== 1 || ov.some((d) => d < -TOL)) return fail(touching.length > 1 ? 'These parts only meet along an edge. Move them so a face of one sits against the other.' : 'These parts do not touch. Mate them so one sits against the other first.');
  const i = touching[0];
  // n points from the first part into the second.
  const n = Math.abs(a.max[i] - b.min[i]) <= TOL ? 1 : -1;
  const plane = n === 1 ? b.min[i] : b.max[i];
  const [j, k] = [0, 1, 2].filter((x) => x !== i);
  const uAx = ov[j] >= ov[k] ? j : k;
  const vAx = uAx === j ? k : j;
  const w = ov[uAx];
  const t = ov[vAx];
  const tb = b.max[i] - b.min[i];
  const o: Vec3 = [0, 0, 0];
  o[i] = plane;
  o[uAx] = lo[uAx];
  o[vAx] = lo[vAx];
  const U = axis(uAx);
  const V = axis(vAx);
  const N = axis(i, n);
  out.width = w;
  out.thickness = t;
  out.into = tb;
  // Which sides of the meeting area lie on the outside of the receiving part.
  const open = { u0: lo[uAx] <= b.min[uAx] + TOL, u1: hi[uAx] >= b.max[uAx] - TOL, v0: lo[vAx] <= b.min[vAx] + TOL, v1: hi[vAx] >= b.max[vAx] - TOL };
  const rect = (op: 'add' | 'cut', u0: number, u1: number, v0: number, v1: number, h: number): JointSolid => {
    if (op === 'cut') {
      if (u0 <= TOL && open.u0) u0 -= OVER;
      if (u1 >= w - TOL && open.u1) u1 += OVER;
      if (v0 <= TOL && open.v0) v0 -= OVER;
      if (v1 >= t - TOL && open.v1) v1 += OVER;
      if (h >= tb - TOL) h += OVER;
    }
    return {
      op,
      t: 'prism',
      o,
      x: U,
      y: V,
      z: N,
      pts: [
        [u0, v0],
        [u1, v0],
        [u1, v1],
        [u0, v1],
      ],
      h,
    };
  };
  const p = joint.params;
  const depthOf = (auto: number): number | null => {
    const d = p.depth ?? auto;
    return d > 0 && d <= tb + TOL ? Math.min(d, tb) : null;
  };
  const tooDeep = `The depth must be more than zero and no more than the thickness of the part it goes into (${r6(tb)} mm).`;

  switch (joint.kind) {
    case 'dado': {
      const d = depthOf(tb / 2);
      if (d === null) return fail(tooDeep);
      out.resolved = { depth: d };
      out.grows = d;
      // Name the cut the way a woodworker would.
      const size = [0, 1, 2].map((x) => b.max[x] - b.min[x]);
      const grainAx = out.partB?.grain && out.partB.grain !== 'auto' ? 'xyz'.indexOf(out.partB.grain) : size.indexOf(Math.max(...size));
      out.labelB = open.v0 || open.v1 ? 'Rabbet' : uAx === grainAx ? 'Groove' : 'Dado';
      return finish([rect('add', 0, w, 0, t, d)], [rect('cut', 0, w, 0, t, d)]);
    }
    case 'tongue': {
      const d = depthOf(Math.min(tb / 2, t / 2));
      if (d === null) return fail(tooDeep);
      const tt = p.thickness ?? t / 3;
      if (!(tt > 0) || tt >= t) return fail('The tongue must be thinner than the part it is on.');
      out.resolved = { depth: d, thickness: tt };
      out.grows = d;
      return finish([rect('add', 0, w, (t - tt) / 2, (t + tt) / 2, d)], [rect('cut', 0, w, (t - tt) / 2, (t + tt) / 2, d)]);
    }
    case 'tenon': {
      const d = depthOf((tb * 2) / 3);
      if (d === null) return fail(tooDeep);
      const tt = p.thickness ?? t / 3;
      if (!(tt > 0) || tt > t + TOL) return fail('The tenon cannot be thicker than the part it is on.');
      const shoulder = Math.min((t - tt) / 2, w / 4);
      const tw = p.width ?? w - 2 * shoulder;
      if (!(tw > 0) || tw > w + TOL) return fail('The tenon cannot be wider than the part it is on.');
      out.resolved = { depth: d, thickness: tt, width: tw };
      out.grows = d;
      const args = [(w - tw) / 2, (w + tw) / 2, (t - tt) / 2, (t + tt) / 2, d] as const;
      return finish([rect('add', ...args)], [rect('cut', ...args)]);
    }
    case 'dowel': {
      const std = pickStd(t / 2.5, [6, 8, 10, 12]);
      const dia = p.diameter ?? (std > t * 0.6 ? r6(t / 2) : std);
      if (!(dia > 0) || dia >= t) return fail('The dowels must be thinner than the part.');
      const count = Math.max(1, Math.round(p.count ?? (w < 60 ? 1 : Math.max(2, Math.round(w / 100)))));
      if (count * dia > w) return fail('That many dowels do not fit. Use fewer or thinner dowels.');
      const dB = p.depth ?? Math.min((tb * 2) / 3, 20);
      const dA = p.depthA ?? 20;
      if (!(dB > 0) || dB > tb + TOL) return fail(tooDeep);
      if (!(dA > 0)) return fail('The hole depth must be more than zero.');
      out.resolved = { diameter: dia, count, depth: dB, depthA: dA };
      out.hardware = { kind: 'dowel', diameter: dia, length: dA + dB, qty: count };
      const sa: JointSolid[] = [];
      const sb: JointSolid[] = [];
      for (let c = 0; c < count; c++) {
        const at = add(add(o, scale(U, (w * (c + 0.5)) / count)), scale(V, t / 2));
        sb.push({ op: 'cut', t: 'cyl', o: at, d: N, r: dia / 2, h: dB >= tb - TOL ? tb + OVER : dB });
        sa.push({ op: 'cut', t: 'cyl', o: at, d: scale(N, -1), r: dia / 2, h: dA });
      }
      return finish(sa, sb);
    }
    case 'biscuit': {
      const size = p.size ?? (t >= 18 ? 20 : t >= 12 ? 10 : 0);
      const bis = BISCUITS[size];
      const slot = bis.width / 2 + 1;
      if (slot >= tb) return fail('The receiving part is too thin for this biscuit size. Pick a smaller biscuit.');
      if (t < BISCUIT_SLOT + 4) return fail('The part is too thin for biscuits.');
      const half = Math.sqrt(BISCUIT_RADIUS ** 2 - (BISCUIT_RADIUS - slot) ** 2);
      const count = Math.max(1, Math.round(p.count ?? Math.max(1, Math.round(w / 150))));
      if (count * half * 2 > w + TOL) return fail('That many biscuits do not fit. Use fewer, or a smaller size.');
      out.resolved = { size, count };
      out.hardware = { kind: 'biscuit', size, qty: count };
      const v0 = (t - BISCUIT_SLOT) / 2;
      const arc = (): [number, number][] => {
        // The slot left by a round cutter: flat at the face, an arc at the bottom.
        const pts: [number, number][] = [];
        const a0 = Math.asin(half / BISCUIT_RADIUS);
        for (let s = 0; s <= 12; s++) {
          const ang = a0 - (2 * a0 * s) / 12;
          pts.push([BISCUIT_RADIUS * Math.sin(ang), BISCUIT_RADIUS * Math.cos(ang) - (BISCUIT_RADIUS - slot)]);
        }
        return pts;
      };
      const sa: JointSolid[] = [];
      const sb: JointSolid[] = [];
      for (let c = 0; c < count; c++) {
        const at = add(add(o, scale(U, (w * (c + 0.5)) / count)), scale(V, v0));
        sb.push({ op: 'cut', t: 'prism', o: at, x: U, y: N, z: V, pts: arc(), h: BISCUIT_SLOT });
        sa.push({ op: 'cut', t: 'prism', o: at, x: U, y: scale(N, -1), z: V, pts: arc(), h: BISCUIT_SLOT });
      }
      return finish(sa, sb);
    }
    case 'dovetail': {
      const d = depthOf(tb);
      if (d === null) return fail(tooDeep);
      const count = Math.max(1, Math.round(p.count ?? Math.max(1, Math.round(w / (2.5 * t)))));
      const slope = p.slope ?? 8;
      const pin = p.pin ?? Math.max(t / 3, 4);
      if (!(slope > 0)) return fail('The slope must be more than zero (6 or 8 is usual).');
      const pitch = w / count;
      const wide = (pitch - pin) / 2;
      const narrow = wide - d / slope;
      if (!(pin > 0) || narrow < 0.5) return fail('The tails do not fit. Use fewer tails, narrower pins or a steeper slope.');
      out.resolved = { depth: d, count, slope, pin };
      out.grows = d;
      const through = d >= tb - TOL;
      const tail = (op: 'add' | 'cut', c: number): JointSolid => {
        const mid = pitch * (c + 0.5);
        const far = op === 'cut' && through ? d + OVER : d;
        const wFar = narrow + far / slope;
        const v0 = op === 'cut' && open.v0 ? -OVER : 0;
        const v1 = op === 'cut' && open.v1 ? t + OVER : t;
        return {
          op,
          t: 'prism',
          o: add(o, scale(V, v0)),
          x: U,
          y: N,
          z: V,
          pts: [
            [mid - narrow, 0],
            [mid + narrow, 0],
            [mid + wFar, far],
            [mid - wFar, far],
          ],
          h: v1 - v0,
        };
      };
      const idx = Array.from({ length: count }, (_, c) => c);
      return finish(idx.map((c) => tail('add', c)), idx.map((c) => tail('cut', c)));
    }
    case 'box': {
      const d = depthOf(tb);
      if (d === null) return fail(tooDeep);
      let count = Math.round(p.count ?? Math.max(3, Math.round(w / t)));
      if (p.count === undefined && count % 2 === 0) count += 1;
      if (count < 2) return fail('A box joint needs at least two fingers.');
      const fw = w / count;
      out.resolved = { depth: d, count };
      out.grows = d;
      const sa: JointSolid[] = [];
      const sb: JointSolid[] = [];
      for (let c = 0; c < count; c += 2) {
        sa.push(rect('add', c * fw, (c + 1) * fw, 0, t, d));
        sb.push(rect('cut', c * fw, (c + 1) * fw, 0, t, d));
      }
      return finish(sa, sb);
    }
    case 'halfLap': {
      const d = depthOf(tb);
      if (d === null) return fail(tooDeep);
      out.resolved = { depth: d };
      out.grows = d;
      const [v0, v1] = joint.flip ? [t / 2, t] : [0, t / 2];
      return finish([rect('add', 0, w, v0, v1, d)], [rect('cut', 0, w, v0, v1, d)]);
    }
  }
  return fail('Unknown joint.');
}

/**
 * For two parts that touch: which one butts into the other (so it gets the
 * tenon or tongue)? True when the order should be swapped.
 */
export function shouldSwap(project: Project, asm: AssemblyDoc, a: Id[], b: Id[], getBase: GetBuilt): boolean {
  const ra = resolvePath(project, asm, a);
  const rb = resolvePath(project, asm, b);
  const ba = ra && getBase(ra.part, ra.configId)?.bbox;
  const bb = rb && getBase(rb.part, rb.configId)?.bbox;
  if (!ra || !rb || !ba || !bb) return false;
  const { box: x, square } = boxIn(ba, poseMul(poseInverse(rb.pose), ra.pose));
  if (!square) return false;
  const ov = [0, 1, 2].map((i) => Math.min(x.max[i], bb.max[i]) - Math.max(x.min[i], bb.min[i]));
  const touch = [0, 1, 2].filter((i) => Math.abs(ov[i]) <= TOL);
  if (touch.length !== 1) return false;
  const rest = [0, 1, 2].filter((i) => i !== touch[0]);
  // The part whose whole face is covered is the one that butts in.
  const coversA = rest.every((i) => x.min[i] >= bb.min[i] - TOL && x.max[i] <= bb.max[i] + TOL);
  const coversB = rest.every((i) => bb.min[i] >= x.min[i] - TOL && bb.max[i] <= x.max[i] + TOL);
  return coversB && !coversA;
}

// ---------------------------------------------------------------- parts without their joints

const baseCache = new WeakMap<PartDoc, PartDoc>();

/**
 * A part as it was before any joints were added. Joints and mates are worked
 * out from this, so a tenon growing out of a rail never moves the rail.
 */
export function basePart(part: PartDoc): PartDoc {
  if (!part.features.some((f) => f.type === 'joint')) return part;
  let base = baseCache.get(part);
  if (!base) {
    const features = part.features.filter((f) => f.type !== 'joint');
    const rb = part.rollback;
    base = { ...part, id: `${part.id}~base`, features, ...(rb !== undefined ? { rollback: rb - part.features.slice(0, rb).filter((f) => f.type === 'joint').length } : {}) };
    baseCache.set(part, base);
  }
  return base;
}

/** Wrap a part builder so it builds parts without their joints. */
export const baseBuilder =
  (getBuilt: GetBuilt): GetBuilt =>
  (part, configId) =>
    getBuilt(basePart(part), configId);

// ---------------------------------------------------------------- keeping the parts up to date

const uniqueFeatureName = (base: string, taken: string[]): string => {
  for (let n = 1; ; n++) if (!taken.includes(`${base}${n}`)) return `${base}${n}`;
};

/**
 * Bring every part's joint features in line with the joints in the
 * assemblies: add the missing ones, resize the ones whose parts moved or
 * changed, and remove the ones whose joint was deleted. Returns the same
 * project object when nothing had to change.
 */
export function syncJoints(project: Project, getBase: GetBuilt): Project {
  interface Want {
    id: Id;
    jointId: Id;
    asmId: Id;
    side: 'a' | 'b';
    kind: JointKind;
    label: string;
    solids: JointSolid[];
  }
  const want = new Map<Id, Want[]>();
  let any = false;
  let pruned = false;
  // A joint goes when one of its parts is deleted from the assembly.
  const cleaned = project.docs.map((doc) => {
    if (doc.kind !== 'assembly' || !doc.joints?.length) return doc;
    const joints = doc.joints.filter((j) => resolvePath(project, doc, j.a) && resolvePath(project, doc, j.b));
    if (joints.length === doc.joints.length) return doc;
    pruned = true;
    return { ...doc, joints };
  });
  if (pruned) project = { ...project, docs: cleaned };
  for (const doc of project.docs) {
    if (doc.kind !== 'assembly' || !doc.joints?.length) continue;
    any = true;
    for (const j of doc.joints) {
      if (j.suppressed) continue;
      const ev = evalJoint(project, doc, j, getBase);
      for (const side of ev.sides) {
        const part = side === 'a' ? ev.partA : ev.partB;
        if (!part) continue;
        const list = want.get(part.id) ?? [];
        list.push({ id: `${j.id}:${side}`, jointId: j.id, asmId: doc.id, side, kind: j.kind, label: (side === 'a' ? ev.labelA : ev.labelB) ?? 'Joint', solids: ev.error ? [] : side === 'a' ? ev.a : ev.b });
        want.set(part.id, list);
      }
    }
  }
  if (!any && !project.docs.some((d) => d.kind === 'part' && d.features.some((f) => f.type === 'joint'))) return project;
  let changedAny = false;
  const docs = project.docs.map((d) => {
    if (d.kind !== 'part') return d;
    const w = want.get(d.id) ?? [];
    if (!w.length && !d.features.some((f) => f.type === 'joint')) return d;
    let changed = false;
    const feats: Feature[] = [];
    const seen = new Set<Id>();
    for (const f of d.features) {
      if (f.type !== 'joint') {
        feats.push(f);
        continue;
      }
      const x = w.find((y) => y.id === f.id);
      if (!x || seen.has(f.id)) {
        changed = true;
        continue;
      }
      seen.add(f.id);
      if (f.kind !== x.kind || JSON.stringify(f.solids) !== JSON.stringify(x.solids)) {
        changed = true;
        feats.push({ ...f, kind: x.kind, solids: x.solids });
      } else feats.push(f);
    }
    for (const x of w) {
      if (seen.has(x.id)) continue;
      seen.add(x.id);
      changed = true;
      const f: JointFeature = { type: 'joint', id: x.id, name: uniqueFeatureName(x.label, feats.map((y) => y.name)), jointId: x.jointId, asmId: x.asmId, side: x.side, kind: x.kind, solids: x.solids };
      // Sheet metal keeps its Flat-Pattern last.
      const last = feats[feats.length - 1];
      if (last?.type === 'flatPattern') feats.splice(feats.length - 1, 0, f);
      else feats.push(f);
    }
    if (!changed) return d;
    changedAny = true;
    return { ...d, features: feats };
  });
  return changedAny ? { ...project, docs } : project;
}

// ---------------------------------------------------------------- names and lists

export function jointName(asm: AssemblyDoc, kind: JointKind): string {
  return uniqueFeatureName(kindInfo(kind).name, (asm.joints ?? []).map((j) => j.name));
}

/** "Tenon ×2, Mortise" for the cut list: the joinery cut on a part. */
export function joineryNote(part: PartDoc): string {
  const counts = new Map<string, number>();
  for (const f of part.features) {
    if (f.type !== 'joint' || f.suppressed || !f.solids.length) continue;
    const label = f.name.replace(/\d+$/, '').replace(/-/g, ' ');
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([l, n]) => (n > 1 ? `${l} ×${n}` : l)).join(', ');
}

/** Dowels and biscuits needed for an assembly's joints (sub-assemblies included). */
export function jointHardware(project: Project, asm: AssemblyDoc, getBase: GetBuilt, depth = 0): JointHardware[] {
  const out: JointHardware[] = [];
  const push = (h: JointHardware) => {
    const same = out.find((x) => x.kind === h.kind && x.diameter === h.diameter && x.length === h.length && x.size === h.size);
    if (same) same.qty += h.qty;
    else out.push({ ...h });
  };
  for (const j of asm.joints ?? []) {
    if (j.suppressed) continue;
    const ev = evalJoint(project, asm, j, getBase);
    if (ev.hardware && !ev.error) push(ev.hardware);
  }
  if (depth < 12)
    for (const c of asm.components) {
      if (c.suppressed) continue;
      const d = findDoc(project, c.ref);
      if (d?.kind === 'assembly') jointHardware(project, d, getBase, depth + 1).forEach(push);
    }
  return out;
}

/** How many times a part document is used across the project's assemblies. */
export function partUses(project: Project, partId: Id): number {
  let n = 0;
  for (const d of project.docs) if (d.kind === 'assembly') n += d.components.filter((c) => c.ref === partId).length;
  return n;
}
