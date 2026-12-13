// Sheet metal, the SolidWorks way. A sheet metal part is kept as flat
// pieces ("panels") joined by bends. Every panel and bend is stored in its
// own flat coordinates, so the same pieces can be shown folded (the 3D part)
// or laid out flat (the flat pattern) without any guesswork: a hole cut in a
// flange folded up is the same hole in the flat pattern.
//
// Local coordinates of a panel: the sheet lies on the x-y plane, the
// thickness runs from z = 0 to z = T. A bend hangs off a straight line of
// its parent panel: A0 is the start of that line (at z = 0), E runs along
// it, W points away from the parent (in the sheet's plane) and N = +z.

import type { Shape3D } from 'replicad';
import type { AllowanceType, BendPosition, FlangePosition, Frame, Id, LengthRef, SheetMetalParams } from './doc';
import { kernel } from './kernel';
import { add, cross, dot, len, normalize, qFromAxisAngle, qRotate, scale, sub, type Vec3 } from './quat';

// ---------------------------------------------------------------- numbers (pure)

const RAD = Math.PI / 180;

/** Flat length of a bend (on the neutral axis), the way the Sheet-Metal feature's Bend Allowance is set. */
export function bendAllowance(angle: number, radius: number, t: number, p: Pick<SheetMetalParams, 'allowance' | 'k' | 'allowanceValue'>): number {
  const a = Math.abs(angle);
  switch (p.allowance) {
    case 'allowance':
      // A bend allowance is given for 90 degrees; scale it to the angle.
      return Math.max(0, ((p.allowanceValue ?? 0) * a) / 90);
    case 'deduction': {
      // BA = 2 x outside setback - BD (outside setback = (R + T) tan(A/2)).
      const ossb = (radius + t) * Math.tan(Math.min(a, 179) * RAD * 0.5);
      return Math.max(0, 2 * ossb - (p.allowanceValue ?? 0));
    }
    default:
      return a * RAD * (radius + p.k * t);
  }
}

/** Bend deduction that goes with a bend (shown in the PropertyManager for reference). */
export function bendDeduction(angle: number, radius: number, t: number, p: Pick<SheetMetalParams, 'allowance' | 'k' | 'allowanceValue'>): number {
  const ossb = (radius + t) * Math.tan(Math.min(Math.abs(angle), 179) * RAD * 0.5);
  return 2 * ossb - bendAllowance(angle, radius, t, p);
}

const halfTan = (angle: number) => Math.tan(Math.min(Math.abs(angle), 179) * RAD * 0.5);

/**
 * Flange Position: how far inside the picked edge the bend starts.
 * Material Inside keeps the outside of the flange on the edge (the part does
 * not grow); Material Outside keeps the inside of the flange on the edge (the
 * part grows by the thickness); Bend Outside starts the bend at the edge.
 */
export function flangeSetback(position: FlangePosition, angle: number, r: number, t: number, lengthRef: LengthRef = 'outer'): number {
  const a = Math.abs(angle);
  const big = a > 90;
  switch (position) {
    case 'materialInside':
      return big ? r + t : (r + t) * halfTan(a);
    case 'materialOutside':
      return big ? r : r * halfTan(a);
    case 'virtualSharp':
      return lengthRef === 'inner' ? r * halfTan(a) : (r + t) * halfTan(a);
    default:
      return 0;
  }
}

/** Flange Length: the straight (flat) part of a flange whose length is measured from a virtual sharp or the bend tangent. */
export function flangeStraight(length: number, lengthRef: LengthRef, angle: number, r: number, t: number): number {
  const a = Math.abs(angle);
  const big = a > 90;
  switch (lengthRef) {
    case 'inner':
      return length - (big ? r : r * halfTan(a));
    case 'tangent':
      return length - (big ? r + t : (r + t) * halfTan(a));
    default:
      return length - (big ? r + t : (r + t) * halfTan(a));
  }
}

/** Sketched bend and jog Bend Position: where the bend starts, measured back from the sketch line, given its flat length ba. */
export function bendLineSetback(position: BendPosition, angle: number, r: number, t: number, ba: number): number {
  switch (position) {
    case 'centerline':
      return ba / 2;
    case 'materialInside':
      return (r + t) * halfTan(angle);
    case 'materialOutside':
      return r * halfTan(angle);
    default:
      return 0;
  }
}

// ---------------------------------------------------------------- gauge tables

export interface GaugeRow {
  gauge: string;
  /** mm */
  thickness: number;
  /** Suggested inside bend radius, mm. */
  radius: number;
  k: number;
}

export interface GaugeTable {
  name: string;
  rows: GaugeRow[];
}

const inch = (gauge: string, t: number, k = 0.5): GaugeRow => ({ gauge: `${gauge} Gauge`, thickness: Math.round(t * 25.4 * 1e4) / 1e4, radius: Math.round(t * 25.4 * 1e3) / 1e3, k });

/** Sample gauge tables, like the ones SolidWorks ships (steel uses the Manufacturers' Standard Gauge). */
export const GAUGE_TABLES: GaugeTable[] = [
  {
    name: 'Steel (Manufacturers Standard Gauge)',
    rows: [inch('10', 0.1345), inch('11', 0.1196), inch('12', 0.1046), inch('13', 0.0897), inch('14', 0.0747), inch('16', 0.0598), inch('18', 0.0478), inch('20', 0.0359), inch('22', 0.0299), inch('24', 0.0239), inch('26', 0.0179)],
  },
  {
    name: 'Aluminum (Brown and Sharpe)',
    rows: [inch('10', 0.1019, 0.43), inch('12', 0.0808, 0.43), inch('14', 0.0641, 0.43), inch('16', 0.0508, 0.43), inch('18', 0.0403, 0.43), inch('20', 0.032, 0.43), inch('22', 0.0253, 0.43), inch('24', 0.0201, 0.43)],
  },
  {
    name: 'Stainless Steel',
    rows: [inch('10', 0.1406, 0.45), inch('11', 0.125, 0.45), inch('12', 0.1094, 0.45), inch('14', 0.0781, 0.45), inch('16', 0.0625, 0.45), inch('18', 0.05, 0.45), inch('20', 0.0375, 0.45), inch('22', 0.0312, 0.45), inch('24', 0.025, 0.45)],
  },
  {
    name: 'Metric sheet (mm)',
    rows: [0.5, 0.8, 1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6].map((t) => ({ gauge: `${t} mm`, thickness: t, radius: t, k: 0.44 })),
  },
];

export const DEFAULT_SHEET: SheetMetalParams = { thickness: 1.897, radius: 1.897, allowance: 'kfactor', k: 0.5, relief: 'rectangular', reliefRatio: 0.5, gaugeTable: GAUGE_TABLES[0].name, gauge: '14 Gauge' };

export const allowanceLabel = (a: AllowanceType): string => (a === 'kfactor' ? 'K-Factor' : a === 'allowance' ? 'Bend Allowance' : 'Bend Deduction');

// ---------------------------------------------------------------- frames (pure)

export const XY: Frame = { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] };
const Z: Vec3 = [0, 0, 1];

export const fApply = (f: Frame, p: Vec3): Vec3 => add(f.o, fDir(f, p));
export const fDir = (f: Frame, v: Vec3): Vec3 => [f.x[0] * v[0] + f.y[0] * v[1] + f.n[0] * v[2], f.x[1] * v[0] + f.y[1] * v[1] + f.n[1] * v[2], f.x[2] * v[0] + f.y[2] * v[1] + f.n[2] * v[2]];
export const fCompose = (a: Frame, b: Frame): Frame => ({ o: fApply(a, b.o), x: fDir(a, b.x), y: fDir(a, b.y), n: fDir(a, b.n) });
export function fInverse(f: Frame): Frame {
  const x: Vec3 = [f.x[0], f.y[0], f.n[0]];
  const y: Vec3 = [f.x[1], f.y[1], f.n[1]];
  const n: Vec3 = [f.x[2], f.y[2], f.n[2]];
  const inv: Frame = { o: [0, 0, 0], x, y, n };
  return { ...inv, o: scale(fDir(inv, f.o), -1) };
}
/** World point to frame-local coordinates. */
export const fLocal = (f: Frame, p: Vec3): Vec3 => {
  const d = sub(p, f.o);
  return [dot(d, f.x), dot(d, f.y), dot(d, f.n)];
};
const rotAbout = (axis: Vec3, deg: number) => {
  const q = qFromAxisAngle(normalize(axis), deg);
  return (v: Vec3) => qRotate(q, v);
};

/** Turn a frame (or a shape placed with it) about a line. */
function rotateFrame(f: Frame, p: Vec3, axis: Vec3, deg: number): Frame {
  const r = rotAbout(axis, deg);
  return { o: add(p, r(sub(f.o, p))), x: r(f.x), y: r(f.y), n: r(f.n) };
}

// ---------------------------------------------------------------- the model

export interface SmPanel {
  id: Id;
  /** The sheet in its own flat coordinates. */
  slab: Shape3D;
  /** Forming tool features pressed into this piece (louvers, lances, dimples). */
  forms?: SmForm[];
}

/** One hit of a forming tool, in its panel's coordinates. The flat pattern keeps the sheet whole and only marks where the tool lands. */
export interface SmForm {
  /** The formed metal. */
  add: Shape3D;
  /** The flat sheet it replaces (through the thickness). */
  remove: Shape3D;
  /** Outline of the tool on the sheet, x y pairs (closed). */
  outline: [number, number][];
  centre: [number, number];
  label: string;
}

export interface SmBend {
  id: Id;
  parent: Id;
  /** null: nothing after the bend (a rolled hem). */
  child: Id | null;
  /** Bend line in the parent's coordinates (z = 0). */
  A0: Vec3;
  E: Vec3;
  W: Vec3;
  /** Bends toward +z of the parent. */
  up: boolean;
  angle: number;
  radius: number;
  /** Flat length (bend allowance). */
  ba: number;
  x0: number;
  x1: number;
  /** Cut pieces in the bend's flat coordinates (made while unfolded, or around a sketched bend). */
  cuts: Shape3D[];
  /** Cuts made across the bend while it was folded, in the parent's coordinates (folded only). */
  foldedCuts: Shape3D[];
  /** Which feature made it (for the Unfold pick list). */
  feature: Id;
}

export interface SmState {
  params: SheetMetalParams;
  panels: SmPanel[];
  bends: SmBend[];
  root: Id;
  /** Where the root panel sits in the part (folded). */
  rootFrame: Frame;
  /** Bends shown flat right now (Unfold). */
  flat: Id[];
  /** The panel that stays put while bends are unfolded. */
  fixed: Id | null;
  /** Flat-Pattern switched on (Flatten). */
  flatPattern: boolean;
  flatFixed: Id | null;
}

export const T = (s: SmState) => s.params.thickness;

function clone(s: Shape3D): Shape3D {
  return s.clone() as Shape3D;
}

/** Put a shape built in a frame's local coordinates into place. */
export function place(shape: Shape3D, f: Frame): Shape3D {
  // Rotation matrix columns f.x, f.y, f.n -> axis and angle.
  const m = [
    [f.x[0], f.y[0], f.n[0]],
    [f.x[1], f.y[1], f.n[1]],
    [f.x[2], f.y[2], f.n[2]],
  ];
  const tr = m[0][0] + m[1][1] + m[2][2];
  const cosA = Math.max(-1, Math.min(1, (tr - 1) / 2));
  const angle = Math.acos(cosA);
  let out = clone(shape);
  if (angle > 1e-9) {
    let axis: Vec3;
    if (Math.PI - angle > 1e-6) axis = [m[2][1] - m[1][2], m[0][2] - m[2][0], m[1][0] - m[0][1]];
    else {
      // 180 degrees: the axis is the column of (M + I) with the largest length.
      const cols: Vec3[] = [0, 1, 2].map((j) => [m[0][j] + (j === 0 ? 1 : 0), m[1][j] + (j === 1 ? 1 : 0), m[2][j] + (j === 2 ? 1 : 0)] as Vec3);
      axis = cols.reduce((a, b) => (len(b) > len(a) ? b : a));
    }
    // A turn too small to have an axis (rounding in a chain of frames) is no turn.
    if (len(axis) > 1e-9) out = out.rotate((angle * 180) / Math.PI, [0, 0, 0], normalize(axis)) as Shape3D;
  }
  if (len(f.o) > 0) out = out.translate(f.o) as Shape3D;
  return out;
}

/** A box given in a frame's coordinates. */
export function frameBox(f: Frame, min: Vec3, max: Vec3): Shape3D {
  return place(kernel().makeBox(min, max) as Shape3D, f);
}

const bendFlatFrame = (b: SmBend): Frame => ({ o: b.A0, x: b.E, y: b.W, n: Z });

function axisOf(b: SmBend, t: number): { p: Vec3; a: Vec3 } {
  return b.up ? { p: add(b.A0, scale(Z, t + b.radius)), a: cross(b.W, Z) } : { p: sub(b.A0, scale(Z, b.radius)), a: cross(Z, b.W) };
}

/** Where a bend's child panel sits in its parent's coordinates. */
export function childFrame(b: SmBend, t: number, folded: boolean): Frame {
  const base: Frame = { o: b.A0, x: b.E, y: b.W, n: Z };
  if (!folded) return { ...base, o: add(b.A0, scale(b.W, b.ba)) };
  const ax = axisOf(b, t);
  return rotateFrame(base, ax.p, ax.a, b.angle);
}

/** The rigid move that takes a thin strip of a flat bend (around y = ym) to its place on the folded bend. */
function stripFrame(b: SmBend, t: number, ym: number): Frame {
  const ax = axisOf(b, t);
  const phi = b.ba > 0 ? (b.angle * ym) / b.ba : 0;
  const r = rotAbout(ax.a, phi);
  const r0 = b.up ? scale(Z, -1) : Z;
  const rho0 = b.up ? b.radius + t : b.radius;
  const rp = r(r0);
  const tp = r(b.W);
  return { o: sub(add(ax.p, scale(rp, rho0)), scale(tp, ym)), x: b.E, y: tp, n: b.up ? scale(rp, -1) : rp };
}

/** The bend as a solid in its parent's coordinates. */
export function bendShape(b: SmBend, t: number, folded: boolean): Shape3D | null {
  const k = kernel();
  if (b.x1 - b.x0 < 1e-6) return null;
  if (!folded || b.angle < 1e-6) {
    let s = k.makeBox([b.x0, 0, 0], [b.x1, Math.max(b.ba, 1e-4), t]) as Shape3D;
    for (const c of b.cuts) s = s.cut(c);
    return place(s, bendFlatFrame(b));
  }
  const ax = axisOf(b, t);
  const p = (x: number, z: number): Vec3 => add(add(b.A0, scale(b.E, x)), scale(Z, z));
  const face = k.makePolygon([p(b.x0, 0), p(b.x1, 0), p(b.x1, t), p(b.x0, t)]);
  let s = k.revolution(face, ax.p, ax.a, b.angle) as Shape3D;
  if (b.cuts.length) {
    // Wrap the flat cuts onto the bend in thin strips.
    const n = Math.max(2, Math.ceil(b.angle / 5));
    for (const c of b.cuts) {
      for (let j = 0; j < n; j++) {
        const y0 = (b.ba * j) / n;
        const y1 = (b.ba * (j + 1)) / n;
        let piece: Shape3D;
        try {
          piece = c.intersect(k.makeBox([b.x0 - 1e3, y0 - 1e-6, -t], [b.x1 + 1e3, y1 + 1e-6, 2 * t]) as Shape3D);
        } catch {
          continue;
        }
        if (!piece.faces.length) continue;
        try {
          s = s.cut(place(piece, stripFrame(b, t, (y0 + y1) / 2)));
        } catch {
          // a sliver the kernel cannot cut: skip it
        }
      }
    }
  }
  for (const c of b.foldedCuts) {
    try {
      s = s.cut(c);
    } catch {
      // skip
    }
  }
  return s;
}

// ---------------------------------------------------------------- placing everything

export type Mode = 'display' | 'folded' | 'flat';

/** World frame of every panel. 'display' shows unfolded bends flat and keeps the fixed panel still. */
export function panelFrames(st: SmState, mode: Mode = 'display'): Record<Id, Frame> {
  const t = T(st);
  const allFlat = mode === 'flat' || (mode === 'display' && st.flatPattern);
  const flat = new Set(mode === 'display' ? st.flat : []);
  const walk = (isFolded: (b: SmBend) => boolean): Record<Id, Frame> => {
    const out: Record<Id, Frame> = { [st.root]: st.rootFrame };
    const queue = [st.root];
    while (queue.length) {
      const p = queue.shift()!;
      for (const b of st.bends) {
        if (b.parent !== p || !b.child || out[b.child]) continue;
        out[b.child] = fCompose(out[p], childFrame(b, t, isFolded(b)));
        queue.push(b.child);
      }
    }
    return out;
  };
  if (mode === 'folded') return walk(() => true);
  const cur = walk((b) => !allFlat && !flat.has(b.id));
  const fixed = allFlat ? (st.flatFixed ?? st.root) : st.fixed;
  if (mode === 'flat') {
    // The flat pattern lies on the XY plane with the fixed panel at the origin.
    const fx = cur[fixed ?? st.root];
    const c = fInverse(fx);
    for (const id of Object.keys(cur)) cur[id] = fCompose(c, cur[id]);
    return cur;
  }
  if (fixed && fixed !== st.root && cur[fixed]) {
    // Keep the fixed panel where it is when folded.
    const folded = walk(() => true)[fixed];
    const c = fCompose(folded, fInverse(cur[fixed]));
    for (const id of Object.keys(cur)) cur[id] = fCompose(c, cur[id]);
  }
  return cur;
}

const isFoldedIn = (st: SmState, mode: Mode, b: SmBend): boolean => (mode === 'folded' ? true : mode === 'flat' || st.flatPattern ? false : !st.flat.includes(b.id));

/** Every panel and bend as separate solids, placed. */
export function pieces(st: SmState, mode: Mode = 'display'): { id: Id; shape: Shape3D; bend?: boolean }[] {
  const frames = panelFrames(st, mode);
  const t = T(st);
  const out: { id: Id; shape: Shape3D; bend?: boolean }[] = [];
  for (const p of st.panels) {
    if (!frames[p.id]) continue;
    let slab = p.slab;
    // Formed features show on the part (folded or laid flat on screen); the flat pattern for cutting leaves them out.
    if (mode !== 'flat')
      for (const f of p.forms ?? []) {
        try {
          slab = slab.cut(f.remove).fuse(f.add);
        } catch {
          // a form the kernel cannot join: leave the sheet plain there
        }
      }
    out.push({ id: p.id, shape: place(slab, frames[p.id]) });
  }
  for (const b of st.bends) {
    if (!frames[b.parent]) continue;
    const s = bendShape(b, t, isFoldedIn(st, mode, b));
    if (s) out.push({ id: b.id, shape: place(s, frames[b.parent]), bend: true });
  }
  return out;
}

/** The sheet metal part as one solid. */
export function composeBody(st: SmState, mode: Mode = 'display'): Shape3D | null {
  let body: Shape3D | null = null;
  // Laid flat, keep the seams between flanges and bends so the bend lines show.
  const seams = mode === 'display' && (st.flatPattern || st.flat.length > 0);
  for (const p of pieces(st, mode)) body = body ? body.fuse(p.shape, seams ? { simplify: false } : undefined) : p.shape;
  return body;
}

// ---------------------------------------------------------------- finding things

export interface EdgeHit {
  panel: Id;
  /** Start of the edge line, z = 0. */
  A: Vec3;
  E: Vec3;
  W: Vec3;
  x0: number;
  x1: number;
  /** The edge was picked on the top (z = T) side. */
  top: boolean;
}

const near = (a: number, b: number, tol = 1e-3) => Math.abs(a - b) < tol;

/** Which straight edge of which panel a picked world edge is (it must run along the sheet, on its top or bottom face). */
export function findEdge(st: SmState, frames: Record<Id, Frame>, a3: Vec3, b3: Vec3): EdgeHit | null {
  const t = T(st);
  for (const p of st.panels) {
    const f = frames[p.id];
    if (!f) continue;
    const a = fLocal(f, a3);
    const b = fLocal(f, b3);
    if (!near(a[2], b[2])) continue;
    if (!near(a[2], 0) && !near(a[2], t)) continue;
    const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, t / 2];
    // The side face of the slab the edge runs along gives the outward direction.
    for (const face of p.slab.faces) {
      if (face.geomType !== 'PLANE') continue;
      const c = face.center;
      const n = normalize([face.normalAt(c).x, face.normalAt(c).y, face.normalAt(c).z]);
      if (Math.abs(n[2]) > 1e-6) continue;
      const cp: Vec3 = [c.x, c.y, c.z];
      if (!near(dot(sub(a, cp), n), 0) || !near(dot(sub(b, cp), n), 0)) continue;
      const bb = face.boundingBox.bounds;
      if (mid[0] < bb[0][0] - 1e-3 || mid[0] > bb[1][0] + 1e-3 || mid[1] < bb[0][1] - 1e-3 || mid[1] > bb[1][1] + 1e-3) continue;
      const W: Vec3 = [n[0], n[1], 0];
      const E = cross(W, Z);
      const A: Vec3 = [a[0], a[1], 0];
      const xb = dot(sub([b[0], b[1], 0], A), E);
      return { panel: p.id, A, E, W, x0: Math.min(0, xb), x1: Math.max(0, xb), top: near(a[2], t) };
    }
  }
  return null;
}

/** The panel a picked flat face belongs to. */
export function findPanelByFace(st: SmState, frames: Record<Id, Frame>, p: Vec3, n: Vec3): Id | null {
  const t = T(st);
  let best: Id | null = null;
  let bestD = 1e-2;
  for (const pan of st.panels) {
    const f = frames[pan.id];
    if (!f) continue;
    if (Math.abs(Math.abs(dot(n, f.n)) - 1) > 1e-4) continue;
    const l = fLocal(f, p);
    if (!near(l[2], 0, 1e-2) && !near(l[2], t, 1e-2)) continue;
    const bb = pan.slab.boundingBox.bounds;
    if (l[0] < bb[0][0] - 1e-3 || l[0] > bb[1][0] + 1e-3 || l[1] < bb[0][1] - 1e-3 || l[1] > bb[1][1] + 1e-3) continue;
    const d = Math.min(Math.abs(l[2]), Math.abs(l[2] - t));
    if (d < bestD) {
      bestD = d;
      best = pan.id;
    }
  }
  return best;
}

/** The bend whose round face was picked. */
export function findBendByAxis(st: SmState, frames: Record<Id, Frame>, o: Vec3, d: Vec3): Id | null {
  const t = T(st);
  for (const b of st.bends) {
    const f = frames[b.parent];
    if (!f) continue;
    const ax = axisOf(b, t);
    const p = fApply(f, ax.p);
    const a = normalize(fDir(f, ax.a));
    if (Math.abs(Math.abs(dot(a, normalize(d))) - 1) > 1e-4) continue;
    const off = sub(o, p);
    const perp = sub(off, scale(a, dot(off, a)));
    if (len(perp) < 1e-2) return b.id;
  }
  return null;
}

// ---------------------------------------------------------------- building flanges

export interface FlangeSpec {
  hit: EdgeHit;
  angle: number;
  radius: number;
  /** Straight part after the bend; 0 = none (rolled hem). */
  straight: number;
  setback: number;
  up: boolean;
  xs: number;
  xe: number;
  id: Id;
  feature: Id;
}

function replacePanel(st: SmState, id: Id, slab: Shape3D): SmState {
  return { ...st, panels: st.panels.map((p) => (p.id === id ? { ...p, slab } : p)) };
}

const panelOf = (st: SmState, id: Id): SmPanel => {
  const p = st.panels.find((x) => x.id === id);
  if (!p) throw new Error('That part of the sheet is gone.');
  return p;
};

/** Add one flange (a bend plus a straight piece) on a panel edge. Returns the new state and the child panel id. */
export function addFlange(st0: SmState, s: FlangeSpec): { st: SmState; child: Id | null; bend: SmBend } {
  const t = T(st0);
  const k = kernel();
  let st = st0;
  const { hit } = s;
  const edgeFrame: Frame = { o: hit.A, x: hit.E, y: hit.W, n: Z };
  const parent = panelOf(st, hit.panel);
  let slab = parent.slab;
  const fullWidth = s.xs <= hit.x0 + 1e-6 && s.xe >= hit.x1 - 1e-6;
  // Trim the parent back to where the bend starts.
  if (s.setback > 1e-6) slab = slab.cut(place(k.makeBox([s.xs, -s.setback, -1], [s.xe, 1, t + 1]) as Shape3D, edgeFrame));
  // A flange narrower than its edge gets bend relief cut into the parent.
  if (!fullWidth && st.params.relief !== 'tear') {
    const w = Math.max(st.params.reliefRatio * t, 0.05);
    const depth = s.setback + w;
    for (const [lo, hi] of [
      [s.xs - w, s.xs],
      [s.xe, s.xe + w],
    ] as const) {
      if (hi <= hit.x0 + 1e-6 || lo >= hit.x1 - 1e-6) continue;
      let tool = k.makeBox([lo, -depth, -1], [hi, 1, t + 1]) as Shape3D;
      if (st.params.relief === 'obround') tool = tool.fuse(k.makeCylinder(w / 2, t + 2, [(lo + hi) / 2, -depth, -1], [0, 0, 1]) as Shape3D);
      slab = slab.cut(place(tool, edgeFrame));
    }
  }
  st = replacePanel(st, parent.id, slab);
  const ba = bendAllowance(s.angle, s.radius, t, st.params);
  const childId = s.straight > 1e-6 ? `${s.id}p` : null;
  const bend: SmBend = {
    id: `${s.id}b`,
    parent: parent.id,
    child: childId,
    A0: sub(hit.A, scale(hit.W, s.setback)),
    E: hit.E,
    W: hit.W,
    up: s.up,
    angle: s.angle,
    radius: s.radius,
    ba,
    x0: s.xs,
    x1: s.xe,
    cuts: [],
    foldedCuts: [],
    feature: s.feature,
  };
  st = { ...st, bends: [...st.bends, bend] };
  if (childId) st = { ...st, panels: [...st.panels, { id: childId, slab: k.makeBox([s.xs, 0, 0], [s.xe, s.straight, t]) as Shape3D }] };
  return { st, child: childId, bend };
}

/** A half-space (everything on the +m side of a plane through p) as a big box, in world coordinates. */
function halfSpace(p: Vec3, m: Vec3): Shape3D {
  const n = normalize(m);
  const helper: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const x = normalize(cross(helper, n));
  const y = cross(n, x);
  const L = 1e5;
  return frameBox({ o: p, x, y, n }, [-L, -L, 0], [L, L, L]);
}

/** Cut a panel with a world-space tool. */
export function cutPanelWorld(st: SmState, frames: Record<Id, Frame>, id: Id, tool: Shape3D): SmState {
  const f = frames[id];
  if (!f) return st;
  const p = panelOf(st, id);
  return replacePanel(st, id, p.slab.cut(place(tool, fInverse(f))));
}

/** Two planes' line of intersection: a point on it and its direction. */
function planeLine(p1: Vec3, n1: Vec3, p2: Vec3, n2: Vec3): { p: Vec3; d: Vec3 } | null {
  const d = cross(n1, n2);
  const dd = dot(d, d);
  if (dd < 1e-12) return null;
  const h1 = dot(n1, p1);
  const h2 = dot(n2, p2);
  const p = scale(add(scale(cross(n2, d), h1), scale(cross(d, n1), h2)), 1 / dd);
  return { p, d: normalize(d) };
}

/** World centre of a panel. */
function panelCentre(st: SmState, frames: Record<Id, Frame>, id: Id): Vec3 {
  const bb = panelOf(st, id).slab.boundingBox.bounds;
  return fApply(frames[id], scale(add(bb[0] as Vec3, bb[1] as Vec3), 0.5));
}

/**
 * Mitre two walls that meet at a corner: each is cut on the plane halfway
 * between them, leaving `gap` between the two.
 */
export function miterWalls(st0: SmState, a: Id, b: Id, gap: number): SmState {
  let st = st0;
  const frames = panelFrames(st, 'folded');
  const fa = frames[a];
  const fb = frames[b];
  if (!fa || !fb) return st;
  const t = T(st);
  const l0 = planeLine(fa.o, fa.n, fb.o, fb.n);
  const l1 = planeLine(fApply(fa, [0, 0, t]), fa.n, fApply(fb, [0, 0, t]), fb.n);
  if (!l0 || !l1) return st;
  const across = sub(l1.p, l0.p);
  const acrossPerp = sub(across, scale(l0.d, dot(across, l0.d)));
  let m = len(acrossPerp) > 1e-9 ? normalize(cross(l0.d, acrossPerp)) : normalize(sub(fa.n, fb.n));
  const ca = panelCentre(st, frames, a);
  if (dot(sub(ca, l0.p), m) > 0) m = scale(m, -1);
  // Panel a keeps the -m side, panel b the +m side.
  st = cutPanelWorld(st, frames, a, halfSpace(add(l0.p, scale(m, -gap / 2)), m));
  st = cutPanelWorld(st, frames, b, halfSpace(add(l0.p, scale(m, gap / 2)), scale(m, -1)));
  return st;
}

/** Stretch a panel along its own x past one end (for corners). */
export function extendPanel(st: SmState, id: Id, atEnd: boolean, by: number): SmState {
  const p = panelOf(st, id);
  const bb = p.slab.boundingBox.bounds;
  const t = T(st);
  const k = kernel();
  // Extend the slab's cross-section at that end: a box as wide (in y) as the slab.
  const x = atEnd ? bb[1][0] : bb[0][0];
  const box = k.makeBox(atEnd ? [x - 1e-4, bb[0][1], 0] : [x - by, bb[0][1], 0], atEnd ? [x + by, bb[1][1], t] : [x + 1e-4, bb[1][1], t]) as Shape3D;
  return replacePanel(st, id, p.slab.fuse(box));
}

// ---------------------------------------------------------------- cuts through the sheet

/** An Extruded Cut (or hole) on a sheet metal part: cut every panel, and the bends (flat ones for the flat pattern too). */
export function cutSheet(st0: SmState, tool: Shape3D): SmState {
  let st = st0;
  const frames = panelFrames(st, 'display');
  const t = T(st);
  const k = kernel();
  for (const p of st.panels) {
    const f = frames[p.id];
    if (!f) continue;
    const local = place(tool, fInverse(f));
    if (!overlaps(local.boundingBox.bounds, p.slab.boundingBox.bounds)) continue;
    try {
      st = replacePanel(st, p.id, p.slab.cut(local));
    } catch {
      // leave the panel as it was
    }
  }
  const bends = st.bends.map((b) => {
    const f = frames[b.parent];
    if (!f) return b;
    const folded = isFoldedIn(st, 'display', b);
    if (!folded) {
      const bf = fCompose(f, bendFlatFrame(b));
      const local = place(tool, fInverse(bf));
      const piece = local.intersect(k.makeBox([b.x0 - 1, -1, -t], [b.x1 + 1, b.ba + 1, 2 * t]) as Shape3D);
      if (!piece.faces.length) return b;
      return { ...b, cuts: [...b.cuts, piece] };
    }
    const local = place(tool, fInverse(f));
    return { ...b, foldedCuts: [...b.foldedCuts, local] };
  });
  return { ...st, bends };
}

function overlaps(a: number[][], b: number[][]): boolean {
  for (let i = 0; i < 3; i++) if (a[1][i] < b[0][i] - 1e-6 || b[1][i] < a[0][i] - 1e-6) return false;
  return true;
}

// ---------------------------------------------------------------- sketched bends and jogs

export interface LineOnPanel {
  panel: Id;
  /** A point on the line and its direction, panel coordinates (z = 0). */
  p: Vec3;
  d: Vec3;
  /** A point on the side that stays put. */
  fixedAt: Vec3 | null;
}

export interface SplitBend {
  angle: number;
  radius: number;
  up: boolean;
  /** For jogs: a second bend back the other way, with a straight piece this long between. */
  jog?: { middle: number; fixProjected: boolean };
  position: BendPosition;
  id: Id;
  feature: Id;
}

/**
 * Split a panel along a line and bend the far side (Sketched Bend, Jog).
 * The flat pattern keeps the material: the bend uses up its flat length from
 * the moving side, so the flat pattern stays the size it was.
 */
export function splitAndBend(st0: SmState, line: LineOnPanel, spec: SplitBend): SmState {
  let st = st0;
  const k = kernel();
  const t = T(st);
  const pan = panelOf(st, line.panel);
  const d = normalize([line.d[0], line.d[1], 0]);
  // W points to the moving side: away from the fixed point, or away from where the parent bend comes in.
  let W: Vec3 = [-d[1], d[0], 0];
  const side = (q: Vec3) => dot(sub(q, line.p), W);
  const parentBend = st.bends.find((b) => b.child === pan.id);
  // The side where the parent bend comes in stays home; on the first panel, the side of the fixed face does.
  const home: Vec3 | null = parentBend ? [(parentBend.x0 + parentBend.x1) / 2, 0, 0] : line.fixedAt;
  if (home && side(home) > 0) W = scale(W, -1);
  // The user's fixed face may be on the side that has to move in the tree: remember to keep it still.
  const userFixedMoves = !!(parentBend && line.fixedAt && dot(sub(line.fixedAt, line.p), W) > 0);
  const E = cross(W, Z);
  const ba = bendAllowance(spec.angle, spec.radius, t, st.params);
  const sb = bendLineSetback(spec.position, spec.angle, spec.radius, t, ba);
  const A = sub(line.p, scale(W, sb));
  const frame: Frame = { o: A, x: E, y: W, n: Z };
  // Developed length and projected length of the jog (or a single bend).
  const ba2 = spec.jog ? bendAllowance(spec.angle, spec.radius, t, st.params) : 0;
  const dev = spec.jog ? ba + spec.jog.middle + ba2 : ba;
  // Cross-section of the panel along the line gives the bend's width.
  const L = 1e5;
  const band = place(k.makeBox([-L, 0, -1], [L, Math.max(dev, 1e-3), t + 1]) as Shape3D, frame);
  const inBand = pan.slab.intersect(band);
  if (!inBand.faces.length) throw new Error('The bend line does not cross the sheet.');
  const bandLocal = place(inBand, fInverse(frame));
  const bbb = bandLocal.boundingBox.bounds;
  const x0 = bbb[0][0];
  const x1 = bbb[1][0];
  let advance = dev;
  if (spec.jog?.fixProjected) {
    // The moving side keeps its projected length: only the jog's footprint is used up.
    const probe = jogChainFrames(spec, ba, ba2, t);
    advance = Math.max(0, dot(probe.end.o, [0, 1, 0]));
  }
  const keep = place(k.makeBox([-L, -L, -1], [L, 0, t + 1]) as Shape3D, frame);
  const moving = place(k.makeBox([-L, advance, -1], [L, L, t + 1]) as Shape3D, frame);
  const fixedPart = pan.slab.intersect(keep);
  const movingPart = pan.slab.intersect(moving);
  if (!movingPart.faces.length) throw new Error('Nothing of the sheet is left on the far side of the bend line.');
  // What is missing inside the bend (holes, notches) becomes cuts in the bend.
  const missing = (y0: number, y1: number): Shape3D[] => {
    const box = k.makeBox([x0, y0, 0], [x1, y1, t]) as Shape3D;
    const there = place(pan.slab.intersect(place(k.makeBox([-L, y0, -1], [L, y1, t + 1]) as Shape3D, frame)), fInverse(frame));
    const gone = box.cut(there);
    return gone.faces.length ? [gone] : [];
  };
  const movingId = `${spec.id}p`;
  // The moving side in its own coordinates (origin where it starts).
  const movingFrameInParent: Frame = { o: add(A, scale(W, advance)), x: E, y: W, n: Z };
  const toMoving = fInverse(movingFrameInParent);
  st = replacePanel(st, pan.id, fixedPart);
  // Bends already on the moving side move over to the new panel.
  const bends = st.bends.map((b) => {
    if (b.parent !== pan.id) return b;
    const mid = add(b.A0, scale(b.E, (b.x0 + b.x1) / 2));
    if (dot(sub(mid, A), W) <= 0) return b;
    return { ...b, parent: movingId, A0: fApply(toMoving, b.A0), E: fDir(toMoving, b.E), W: fDir(toMoving, b.W) };
  });
  // Formed features on the moving side go with it.
  const goes = (f: SmForm) => dot(sub([f.centre[0], f.centre[1], 0], A), W) > 0;
  const movedForms = (pan.forms ?? []).filter(goes).map((f): SmForm => {
    const at = (q: [number, number]): [number, number] => {
      const w = fApply(toMoving, [q[0], q[1], 0]);
      return [w[0], w[1]];
    };
    return { ...f, add: place(f.add, toMoving), remove: place(f.remove, toMoving), outline: f.outline.map(at), centre: at(f.centre) };
  });
  st = { ...st, panels: st.panels.map((p) => (p.id === pan.id && p.forms ? { ...p, forms: p.forms.filter((f) => !goes(f)) } : p)) };
  st = { ...st, bends, panels: [...st.panels, { id: movingId, slab: place(movingPart, toMoving), ...(movedForms.length ? { forms: movedForms } : {}) }] };
  if (!spec.jog) {
    const bend: SmBend = { id: `${spec.id}b`, parent: pan.id, child: movingId, A0: A, E, W, up: spec.up, angle: spec.angle, radius: spec.radius, ba, x0, x1, cuts: missing(0, ba), foldedCuts: [], feature: spec.feature };
    st = { ...st, bends: [...st.bends, bend] };
  } else {
    const midId = `${spec.id}m`;
    const b1: SmBend = { id: `${spec.id}b`, parent: pan.id, child: midId, A0: A, E, W, up: spec.up, angle: spec.angle, radius: spec.radius, ba, x0, x1, cuts: missing(0, ba), foldedCuts: [], feature: spec.feature };
    const middle = Math.max(spec.jog.middle, 0);
    const mid = k.makeBox([x0, 0, 0], [x1, Math.max(middle, 1e-4), t]) as Shape3D;
    const b2: SmBend = { id: `${spec.id}c`, parent: midId, child: movingId, A0: [0, middle, 0], E: [1, 0, 0], W: [0, 1, 0], up: !spec.up, angle: spec.angle, radius: spec.radius, ba: ba2, x0, x1, cuts: [], foldedCuts: [], feature: spec.feature };
    st = { ...st, panels: [...st.panels, { id: midId, slab: mid }], bends: [...st.bends, b1, b2] };
  }
  if (userFixedMoves) {
    // The face the user asked to keep still is on the side that bends: move the whole part back.
    const before = panelFrames(st0, 'folded')[pan.id];
    const after = panelFrames(st, 'folded')[movingId];
    const want = fCompose(before, movingFrameInParent);
    const c = fCompose(want, fInverse(after));
    st = { ...st, rootFrame: fCompose(c, st.rootFrame) };
  }
  return st;
}

/** Frames along a jog (first bend, middle, second bend) starting from the bend line, for working out sizes. */
export function jogChainFrames(spec: SplitBend, ba1: number, ba2: number, t: number): { end: Frame } {
  const b1: SmBend = { id: 'a', parent: 'p', child: 'm', A0: [0, 0, 0], E: [1, 0, 0], W: [0, 1, 0], up: spec.up, angle: spec.angle, radius: spec.radius, ba: ba1, x0: 0, x1: 1, cuts: [], foldedCuts: [], feature: '' };
  const m = Math.max(spec.jog?.middle ?? 0, 0);
  const b2: SmBend = { ...b1, id: 'b', parent: 'm', A0: [0, m, 0], up: !spec.up, ba: ba2 };
  const f1 = childFrame(b1, t, true);
  const f2 = fCompose(f1, childFrame(b2, t, true));
  return { end: f2 };
}

/** The middle straight of a jog that gives the asked-for offset. */
export function jogMiddle(offset: number, dimPos: 'outside' | 'inside' | 'overall', angle: number, radius: number, up: boolean, t: number): number {
  // Offset of the moved sheet's bottom face from the fixed sheet's bottom face, for each way of dimensioning it.
  const want = dimPos === 'overall' ? offset - t : dimPos === 'inside' ? offset + t : offset;
  const spec: SplitBend = { angle, radius, up, position: 'centerline', id: '', feature: '', jog: { middle: 0, fixProjected: false } };
  const z0 = Math.abs(jogChainFrames(spec, 0, 0, t).end.o[2]);
  const s = Math.sin(Math.min(angle, 179) * RAD);
  if (s < 1e-6) throw new Error('A jog needs an angle between 0 and 180 degrees.');
  const middle = (want - z0) / s;
  if (middle < -1e-6) throw new Error('The jog offset is too small for this bend radius and thickness.');
  return Math.max(0, middle);
}

// ---------------------------------------------------------------- flat pattern

export interface BendLine {
  a: [number, number];
  b: [number, number];
  up: boolean;
  angle: number;
  radius: number;
}

/** The flat pattern on the XY plane (thickness up +z), and its bend lines (centrelines of the bend areas). */
export interface FlatResult {
  shape: Shape3D | null;
  bendLines: BendLine[];
  /** Forming tool hits: the tool's outline and centre on the blank. */
  forms: { outline: [number, number][]; centre: [number, number]; label: string }[];
  size: { length: number; width: number };
}

const flatCache = new WeakMap<SmState, FlatResult>();

export function flatPattern(st: SmState): FlatResult {
  const hit = flatCache.get(st);
  if (hit) return hit;
  const out = makeFlat(st);
  flatCache.set(st, out);
  return out;
}

function makeFlat(st: SmState): FlatResult {
  const frames = panelFrames(st, 'flat');
  const ps = pieces(st, 'flat');
  let shape: Shape3D | null = null;
  for (const p of ps) shape = shape ? shape.fuse(p.shape) : p.shape;
  if (shape) {
    try {
      shape = shape.simplify();
    } catch {
      // keep the unsimplified solid
    }
  }
  const t = T(st);
  const bendLines: BendLine[] = st.bends
    .filter((b) => frames[b.parent])
    .map((b) => {
      const f = fCompose(frames[b.parent], bendFlatFrame(b));
      const a = fApply(f, [b.x0, b.ba / 2, t]);
      const c = fApply(f, [b.x1, b.ba / 2, t]);
      // Bends that go toward -z of the flat pattern are DOWN.
      const upW = dot(fDir(frames[b.parent], Z), Z) > 0 ? b.up : !b.up;
      return { a: [a[0], a[1]], b: [c[0], c[1]], up: upW, angle: b.angle, radius: b.radius };
    });
  let size = { length: 0, width: 0 };
  if (shape) {
    const bb = shape.boundingBox.bounds;
    const dx = bb[1][0] - bb[0][0];
    const dy = bb[1][1] - bb[0][1];
    size = { length: Math.max(dx, dy), width: Math.min(dx, dy) };
  }
  const forms = st.panels.flatMap((p) => {
    const f = frames[p.id];
    if (!f) return [];
    const at = (q: [number, number]): [number, number] => {
      const w = fApply(f, [q[0], q[1], 0]);
      return [w[0], w[1]];
    };
    return (p.forms ?? []).map((fm) => ({ outline: fm.outline.map(at), centre: at(fm.centre), label: fm.label }));
  });
  return { shape, bendLines, forms, size };
}

// ---------------------------------------------------------------- helpers for converted and lofted parts

/**
 * Make every bend exactly as wide as the sheet on both of its sides (where
 * flanges were trimmed at corners, the bend stops too, leaving a corner relief).
 */
export function fitBends(st: SmState, only?: (b: SmBend) => boolean): SmState {
  const k = kernel();
  const t = T(st);
  const L = 1e5;
  const eps = Math.min(0.02, t / 10);
  const range = (slab: Shape3D, frame: Frame, y0: number, y1: number): [number, number] | null => {
    let hit: Shape3D;
    try {
      hit = slab.intersect(place(k.makeBox([-L, y0, t * 0.25], [L, y1, t * 0.75]) as Shape3D, frame));
    } catch {
      return null;
    }
    if (!hit.faces.length) return null;
    const bb = place(hit, fInverse(frame)).boundingBox.bounds;
    return [bb[0][0], bb[1][0]];
  };
  const bends = st.bends.map((b) => {
    if (only && !only(b)) return b;
    const parent = st.panels.find((p) => p.id === b.parent);
    if (!parent) return b;
    const rp = range(parent.slab, bendFlatFrame(b), -eps, 0);
    let x0 = b.x0;
    let x1 = b.x1;
    if (rp) {
      x0 = Math.max(x0, rp[0]);
      x1 = Math.min(x1, rp[1]);
    }
    const child = b.child ? st.panels.find((p) => p.id === b.child) : null;
    if (child) {
      const rc = range(child.slab, XY, 0, eps);
      if (rc) {
        x0 = Math.max(x0, rc[0]);
        x1 = Math.min(x1, rc[1]);
      }
    }
    return { ...b, x0, x1: Math.max(x0, x1) };
  });
  return { ...st, bends };
}

/** Where two walls cross at a corner, one laps over the end of the other, with a gap (Overlap and Underlap corners). */
export function lapWalls(st0: SmState, over: Id, under: Id, gap: number): SmState {
  let st = st0;
  const t = T(st);
  const fr = panelFrames(st, 'folded');
  if (!fr[over] || !fr[under]) return st;
  const planes = (id: Id): { p: Vec3; n: Vec3 }[] => [
    { p: fr[id].o, n: fr[id].n },
    { p: fApply(fr[id], [0, 0, t]), n: fr[id].n },
  ];
  const oc = panelCentre(st, fr, over);
  const uc = panelCentre(st, fr, under);
  const dist = (pl: { p: Vec3; n: Vec3 }, c: Vec3) => Math.abs(dot(sub(c, pl.p), pl.n));
  // The overlapping wall runs to the outside of the other one.
  const uPl = planes(under).sort((x, y) => dist(y, oc) - dist(x, oc))[0];
  const outward = dot(sub(oc, uPl.p), uPl.n) > 0 ? scale(uPl.n, -1) : uPl.n;
  st = cutPanelWorld(st, fr, over, halfSpace(uPl.p, outward));
  // The other one stops short of its inside face, leaving the gap.
  const oPl = planes(over).sort((x, y) => dist(x, uc) - dist(y, uc))[0];
  const toward = dot(sub(uc, oPl.p), oPl.n) > 0 ? oPl.n : scale(oPl.n, -1);
  st = cutPanelWorld(st, fr, under, halfSpace(add(oPl.p, scale(toward, gap)), scale(toward, -1)));
  return st;
}
