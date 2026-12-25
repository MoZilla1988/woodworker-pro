// Room mode: a quick room to fit furniture into. Everything here is plain
// geometry on the floor plan (no solids): walls from the floor plan's lines,
// door and window openings, snapping a piece to a wall, a corner or another
// piece, the gaps around a piece, and what runs into what.
//
// "Plan" coordinates are the floor plan sketch's own x and y, seen from above
// (x to the right, y up the page). Heights are measured up from the floor.

import type { Id, PartDoc, SkEntity, SketchFeature, SkPoint } from './doc';
import type { UnitSystem } from './units';

export type P2 = [number, number];

// ---------------------------------------------------------------- what is saved

export interface Opening {
  id: Id;
  kind: 'door' | 'window';
  name: string;
  /** The floor plan line (wall) it is in. */
  wall: Id;
  /** From the wall's left corner, seen from inside the room, to the near side of the opening. */
  at: number;
  width: number;
  height: number;
  /** Height of the bottom of the opening off the floor (0 for a door). */
  sill: number;
  /** Doors: which side the hinges are on (seen from inside the room) and which way the door opens. */
  hinge?: 'left' | 'right';
  swing?: 'in' | 'out' | 'none';
}

/** The walls of a room: grown from the lines of a floor plan sketch. The only solid feature of a room's Walls part. */
export interface RoomWallsFeature {
  type: 'roomWalls';
  id: Id;
  name: string;
  suppressed?: boolean;
  hidden?: boolean;
  /** The floor plan: each line is the room-side face of a wall. */
  sketchId: Id;
  height: number;
  thickness: number;
  /** A floor plan that does not close (one wall, an alcove): put the walls on the other side of the lines. */
  flip?: boolean;
  /** A floor slab under every closed outline. */
  floor: boolean;
  /** Baseboard (skirting) along the room side of every wall, or none. */
  baseboard?: { height: number; thickness: number } | null;
  openings: Opening[];
}

export const isRoomFeature = (f: { type: string }): f is RoomWallsFeature => f.type === 'roomWalls';

/** A saved view of a room: where the camera stands and where it looks. */
export interface RoomScene {
  id: Id;
  name: string;
  /** Walk-through (eye level, perspective) or the ordinary parallel view. */
  walk: boolean;
  /** Walk: where the eye is. Parallel: the point the view turns about. World mm. */
  pos: [number, number, number];
  /** Camera orientation. */
  quat: [number, number, number, number];
  /** Parallel view only: pixels per mm. */
  zoom?: number;
}

/** What makes an assembly a room. */
export interface RoomInfo {
  /** The component that is the walls. */
  walls: Id;
  /** Eye height for walking around, mm. */
  eye: number;
  scenes: RoomScene[];
  /** Hide the walls between the camera and the room (on unless false). */
  cutaway?: boolean;
}

export const FLOOR_THICKNESS = 25;

/** Usual sizes, in round numbers for the units in use. */
export function roomDefaults(unit: UnitSystem) {
  const inch = 25.4;
  return unit === 'in'
    ? { width: 144 * inch, depth: 120 * inch, height: 96 * inch, thickness: 4.5 * inch, eye: 64 * inch, door: { width: 32 * inch, height: 80 * inch, sill: 0 }, window: { width: 36 * inch, height: 48 * inch, sill: 36 * inch }, baseboard: { height: 3.5 * inch, thickness: 0.5 * inch } }
    : { width: 3600, depth: 3000, height: 2400, thickness: 115, eye: 1600, door: { width: 810, height: 2040, sill: 0 }, window: { width: 900, height: 1200, sill: 900 }, baseboard: { height: 90, thickness: 12 } };
}

// ---------------------------------------------------------------- small 2D maths

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const add = (a: P2, b: P2): P2 => [a[0] + b[0], a[1] + b[1]];
const mul = (a: P2, k: number): P2 => [a[0] * k, a[1] * k];
const dot = (a: P2, b: P2): number => a[0] * b[0] + a[1] * b[1];
const cross = (a: P2, b: P2): number => a[0] * b[1] - a[1] * b[0];
const norm = (a: P2): number => Math.hypot(a[0], a[1]);
const unit = (a: P2): P2 => {
  const l = norm(a) || 1;
  return [a[0] / l, a[1] / l];
};
/** A quarter turn to the left (counter-clockwise seen from above). */
const left = (a: P2): P2 => [-a[1], a[0]];
const rot = (a: P2, t: number): P2 => [a[0] * Math.cos(t) - a[1] * Math.sin(t), a[0] * Math.sin(t) + a[1] * Math.cos(t)];

/** How far along a ray (from p, direction d) it meets the segment a-b; null if it misses. */
export function rayHit(p: P2, d: P2, a: P2, b: P2): number | null {
  const e = sub(b, a);
  const den = cross(d, e);
  if (Math.abs(den) < 1e-12) return null;
  const ap = sub(a, p);
  const t = cross(ap, e) / den;
  const s = cross(ap, d) / den;
  if (t < 1e-9 || s < -1e-9 || s > 1 + 1e-9) return null;
  return t;
}

/** Do two convex outlines overlap by more than `tol` (touching does not count)? */
export function convexOverlap(p: P2[], q: P2[], tol = 0.05): boolean {
  for (const poly of [p, q]) {
    for (let i = 0; i < poly.length; i++) {
      const e = sub(poly[(i + 1) % poly.length], poly[i]);
      if (norm(e) < 1e-9) continue;
      const ax = unit(left(e));
      let p0 = Infinity;
      let p1 = -Infinity;
      let q0 = Infinity;
      let q1 = -Infinity;
      for (const v of p) {
        const k = dot(v, ax);
        p0 = Math.min(p0, k);
        p1 = Math.max(p1, k);
      }
      for (const v of q) {
        const k = dot(v, ax);
        q0 = Math.min(q0, k);
        q1 = Math.max(q1, k);
      }
      if (p1 - q0 <= tol || q1 - p0 <= tol) return false;
    }
  }
  return true;
}

function inConvex(pt: P2, poly: P2[], pad = 0): boolean {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const e = sub(poly[(i + 1) % poly.length], a);
    const l = norm(e);
    if (l < 1e-9) continue;
    const c = cross(e, sub(pt, a)) / l;
    if (Math.abs(c) <= pad) continue;
    const s = c > 0 ? 1 : -1;
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

// ---------------------------------------------------------------- walls from the floor plan

export interface PlanLine {
  id: Id;
  a: P2;
  b: P2;
  /** The sketch points at its ends (walls that share a point meet in a corner). */
  pa: Id;
  pb: Id;
}

/** The lines of a floor plan that become walls: every solid (not construction) straight line. */
export function planLines(sk: { points: SkPoint[]; entities: SkEntity[] }): PlanLine[] {
  const P = new Map(sk.points.map((p) => [p.id, [p.x, p.y] as P2]));
  const out: PlanLine[] = [];
  for (const e of sk.entities) {
    if (e.type !== 'line' || e.construction || e.refOnly) continue;
    const a = P.get(e.a);
    const b = P.get(e.b);
    if (!a || !b || norm(sub(b, a)) < 1) continue;
    out.push({ id: e.id, a, b, pa: e.a, pb: e.b });
  }
  return out;
}

/** Curved lines cannot be walls yet: say how many were left out. */
export const curvedCount = (sk: { entities: SkEntity[] }): number => sk.entities.filter((e) => e.type !== 'line' && !e.construction && !e.refOnly).length;

export interface Wall {
  /** The floor plan line. */
  id: Id;
  /** Wall 1, Wall 2 ... in the order the lines were drawn. */
  index: number;
  a: P2;
  b: P2;
  /** Points away from the wall into the room. */
  n: P2;
  /** The wall's material runs from `lo` to `hi` along n, measured from the plan line. */
  lo: number;
  hi: number;
  /** A wall with the room on one side only. False for a partition with room on both sides. */
  outside: boolean;
  /** The left corner seen from the room side, on the plan line, and the direction along the wall from there. */
  s: P2;
  u: P2;
  length: number;
  /** The wall's outline on the floor, corners mitred: start and end on the room side, then end and start on the far side. */
  quad: [P2, P2, P2, P2];
}

/** Is a spot shut in by walls on every side? (Rays in 16 directions all hit a wall line.) */
function enclosed(pt: P2, lines: PlanLine[]): boolean {
  for (let k = 0; k < 16; k++) {
    const t = ((k + 0.37) * Math.PI) / 8;
    const d: P2 = [Math.cos(t), Math.sin(t)];
    if (!lines.some((l) => rayHit(pt, d, l.a, l.b) !== null)) return false;
  }
  return true;
}

/**
 * Walls for the lines of a floor plan. A line is the room-side face of its wall: the wall
 * grows away from the room, so the sizes drawn are the clear sizes of the room. A line with
 * room on both sides is a partition, centred on the line. Where the plan does not close
 * (an alcove, a single wall) the walls go on the outside of the bend; `flip` swaps the side.
 */
export function roomWalls(lines: PlanLine[], thickness: number, flip = false): Wall[] {
  const t = thickness;
  type Draft = { line: PlanLine; n: P2 | null; partition: boolean; open: boolean };
  const drafts: Draft[] = lines.map((line) => {
    const mid = mul(add(line.a, line.b), 0.5);
    const nl = unit(left(sub(line.b, line.a)));
    const L = enclosed(add(mid, mul(nl, 1)), lines);
    const R = enclosed(sub(mid, mul(nl, 1)), lines);
    if (L && R) return { line, n: nl, partition: true, open: false };
    if (L) return { line, n: nl, partition: false, open: false };
    if (R) return { line, n: mul(nl, -1), partition: false, open: false };
    return { line, n: null, partition: false, open: true };
  });
  // Which walls meet at which sketch point.
  const joints = new Map<Id, { i: number; end: 0 | 1 }[]>();
  drafts.forEach((d, i) => {
    for (const [pid, end] of [
      [d.line.pa, 0],
      [d.line.pb, 1],
    ] as const) {
      const list = joints.get(pid) ?? [];
      list.push({ i, end });
      joints.set(pid, list);
    }
  });
  const endPoint = (d: Draft, end: 0 | 1): P2 => (end === 0 ? d.line.a : d.line.b);
  // Open runs of walls: pick a side for the first wall (the inside of the bend), then keep to it around the corners.
  const seen = new Set<number>();
  drafts.forEach((seed, si) => {
    if (!seed.open || seed.n || seen.has(si)) return;
    // Everything connected to this wall through open walls.
    const group: number[] = [];
    const stack = [si];
    while (stack.length) {
      const i = stack.pop()!;
      if (seen.has(i)) continue;
      seen.add(i);
      group.push(i);
      for (const pid of [drafts[i].line.pa, drafts[i].line.pb]) for (const j of joints.get(pid) ?? []) if (drafts[j.i].open && !seen.has(j.i)) stack.push(j.i);
    }
    let cx = 0;
    let cy = 0;
    for (const i of group) {
      cx += drafts[i].line.a[0] + drafts[i].line.b[0];
      cy += drafts[i].line.a[1] + drafts[i].line.b[1];
    }
    const centre: P2 = [cx / (group.length * 2), cy / (group.length * 2)];
    const nl = unit(left(sub(seed.line.b, seed.line.a)));
    const side = dot(sub(centre, seed.line.a), nl);
    seed.n = mul(nl, (side < -1e-6 ? -1 : 1) * (flip ? -1 : 1));
    const queue = [si];
    while (queue.length) {
      const i = queue.shift()!;
      const d = drafts[i];
      for (const end of [0, 1] as const) {
        const pid = end === 0 ? d.line.pa : d.line.pb;
        const at = joints.get(pid) ?? [];
        if (at.length !== 2) continue;
        const other = at.find((x) => x.i !== i);
        if (!other || !drafts[other.i].open || drafts[other.i].n) continue;
        const o = drafts[other.i];
        // Walking through the corner: into it along this wall, out of it along the next.
        const dIn = unit(sub(endPoint(d, end), endPoint(d, end === 0 ? 1 : 0)));
        const dOut = unit(sub(endPoint(o, other.end === 0 ? 1 : 0), endPoint(o, other.end)));
        const sign = dot(d.n!, left(dIn)) >= 0 ? 1 : -1;
        o.n = mul(left(dOut), sign);
        queue.push(other.i);
      }
    }
  });
  for (const d of drafts) d.n ??= unit(left(sub(d.line.b, d.line.a)));

  const range = (d: Draft): [number, number] => (d.partition ? [-t / 2, t / 2] : [-t, 0]);
  /** Where this wall's edge at offset `o` ends at one of its ends: mitred into the next wall, else cut square. */
  const corner = (i: number, end: 0 | 1, o: number, which: 0 | 1): P2 => {
    const d = drafts[i];
    const P = endPoint(d, end);
    const square = add(P, mul(d.n!, o));
    const at = joints.get(end === 0 ? d.line.pa : d.line.pb) ?? [];
    if (at.length !== 2) return square;
    const other = at.find((x) => x.i !== i);
    if (!other) return square;
    const od = drafts[other.i];
    if (od.partition !== d.partition) return square;
    const di = unit(sub(d.line.b, d.line.a));
    const dj = unit(sub(od.line.b, od.line.a));
    const den = cross(di, dj);
    if (Math.abs(den) < 0.02) return square;
    const oo = range(od)[which];
    const Q = add(endPoint(od, other.end), mul(od.n!, oo));
    const k = cross(sub(Q, square), dj) / den;
    const hit = add(square, mul(di, k));
    return norm(sub(hit, square)) > 6 * t ? square : hit;
  };

  return drafts.map((d, i): Wall => {
    const n = d.n!;
    const [lo, hi] = range(d);
    // Facing the wall from the room, the left corner is the start.
    const leftDir: P2 = [n[1], -n[0]];
    const aFirst = dot(d.line.a, leftDir) >= dot(d.line.b, leftDir);
    const [s, e, es, ee]: [P2, P2, 0 | 1, 0 | 1] = aFirst ? [d.line.a, d.line.b, 0, 1] : [d.line.b, d.line.a, 1, 0];
    return {
      id: d.line.id,
      index: i + 1,
      a: d.line.a,
      b: d.line.b,
      n,
      lo,
      hi,
      outside: !d.partition,
      s,
      u: unit(sub(e, s)),
      length: norm(sub(e, s)),
      quad: [corner(i, es, hi, 1), corner(i, ee, hi, 1), corner(i, ee, lo, 0), corner(i, es, lo, 0)],
    };
  });
}

export const wallName = (w: Wall): string => `Wall ${w.index}`;

/** Is a spot on a floor (inside one of its outlines, or on its edge within `tol`)? */
export function onFloor(outlines: P2[][], pt: P2, tol = 0.05): boolean {
  for (const poly of outlines) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i];
      const b = poly[j];
      const e = sub(b, a);
      const l2 = dot(e, e);
      const t = l2 ? Math.max(0, Math.min(1, dot(sub(pt, a), e) / l2)) : 0;
      if (norm(sub(pt, add(a, mul(e, t)))) <= tol) return true;
      if (a[1] > pt[1] !== b[1] > pt[1] && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    if (inside) return true;
  }
  return false;
}

/** A point on a wall: `x` along it from its left corner, `o` out from the plan line toward the room. */
export const onWall = (w: Wall, x: number, o: number): P2 => add(add(w.s, mul(w.u, x)), mul(w.n, o));

/** The wall whose outline holds a spot on the floor (`pad` widens the outline to catch its trim). */
export function wallAt(walls: Wall[], pt: P2, pad = 0): Wall | null {
  for (const w of walls) {
    const x = dot(sub(pt, w.s), w.u);
    const o = dot(sub(pt, w.s), w.n);
    // Past the ends only as far as a mitre can reach.
    if (o < w.lo - pad || o > w.hi + pad) continue;
    if (x < -pad || x > w.length + pad) {
      if (!inConvex(pt, w.quad, pad)) continue;
    }
    return w;
  }
  return null;
}

/**
 * The two ends of a line running along a wall at offset `o` from the plan line (toward the room when
 * positive), following the wall's mitred corners: where the wall's face, or trim standing off it, ends.
 */
export function edgeAt(w: Wall, o: number): [P2, P2] {
  // A mitre is a straight cut through the corner, so the ends shift in proportion to the offset.
  const ks = dot(sub(w.quad[3], onWall(w, 0, w.lo)), w.u) / w.lo;
  const ke = dot(sub(w.quad[2], onWall(w, w.length, w.lo)), w.u) / w.lo;
  const s0 = dot(sub(w.quad[0], w.s), w.u) - ks * w.hi;
  const e0 = dot(sub(w.quad[1], w.s), w.u) - ke * w.hi;
  return [onWall(w, s0 + ks * o, o), onWall(w, e0 + ke * o, o)];
}

/** The strip of baseboard along the room side(s) of a wall, as outlines on the floor, mitred in the corners. */
export function baseboardQuads(walls: Wall[], thickness: number): { wall: Wall; quad: P2[] }[] {
  const out: { wall: Wall; quad: P2[] }[] = [];
  for (const w of walls) {
    const strip = (from: number, to: number) => {
      const [a, b] = edgeAt(w, from);
      const [c, d] = edgeAt(w, to);
      // Keep it turning the same way round whichever side of the wall it is on.
      out.push({ wall: w, quad: to > from ? [a, b, d, c] : [c, d, b, a] });
    };
    strip(w.hi, w.hi + thickness);
    if (!w.outside) strip(w.lo, w.lo - thickness);
  }
  return out;
}

/**
 * The floor: the outline of every space the walls close off, counter-clockwise. Walls that
 * stick out into a room without closing anything off (a stub wall) are ignored.
 */
export function floorOutlines(lines: PlanLine[]): P2[][] {
  const pos = new Map<Id, P2>();
  let edges = lines.map((l) => ({ a: l.pa, b: l.pb }));
  for (const l of lines) {
    pos.set(l.pa, l.a);
    pos.set(l.pb, l.b);
  }
  // Take away loose ends until only closed outlines are left.
  for (;;) {
    const degree = new Map<Id, number>();
    for (const e of edges) {
      degree.set(e.a, (degree.get(e.a) ?? 0) + 1);
      degree.set(e.b, (degree.get(e.b) ?? 0) + 1);
    }
    const kept = edges.filter((e) => e.a !== e.b && degree.get(e.a)! > 1 && degree.get(e.b)! > 1);
    if (kept.length === edges.length) break;
    edges = kept;
  }
  // Walk round each face keeping it on the left: at every corner take the next wall clockwise.
  const out = new Map<Id, Id[]>();
  for (const e of edges) {
    out.set(e.a, [...(out.get(e.a) ?? []), e.b]);
    out.set(e.b, [...(out.get(e.b) ?? []), e.a]);
  }
  const angle = (from: Id, to: Id) => Math.atan2(pos.get(to)![1] - pos.get(from)![1], pos.get(to)![0] - pos.get(from)![0]);
  for (const [v, list] of out) list.sort((p, q) => angle(v, p) - angle(v, q));
  const done = new Set<string>();
  const faces: P2[][] = [];
  for (const e of edges)
    for (const [u0, v0] of [
      [e.a, e.b],
      [e.b, e.a],
    ]) {
      if (done.has(`${u0}>${v0}`)) continue;
      const face: P2[] = [];
      let u = u0;
      let v = v0;
      for (let guard = 0; guard < edges.length * 2 + 2; guard++) {
        done.add(`${u}>${v}`);
        face.push(pos.get(u)!);
        const list = out.get(v)!;
        const i = list.indexOf(u);
        const next = list[(i - 1 + list.length) % list.length];
        u = v;
        v = next;
        if (u === u0 && v === v0) break;
      }
      let area = 0;
      for (let i = 0; i < face.length; i++) area += cross(face[i], face[(i + 1) % face.length]);
      if (area > 1) faces.push(face);
    }
  return faces;
}

// ---------------------------------------------------------------- openings

/** Why an opening cannot be cut, or null when it fits its wall. */
export function openingProblem(o: Opening, walls: Wall[], height: number): string | null {
  const w = walls.find((x) => x.id === o.wall);
  if (!w) return `${o.name}: the wall it was in is gone. Pick a wall for it again.`;
  if (!(o.width > 0) || !(o.height > 0)) return `${o.name}: the width and height must be more than zero.`;
  if (o.at < -1e-6 || o.at + o.width > w.length + 1e-6) return `${o.name} does not fit on ${wallName(w)}: it runs past the corner.`;
  if (o.sill < -1e-6 || o.sill >= height) return `${o.name} starts above the top of the wall.`;
  return null;
}

/** The hole an opening makes, on the floor plan (a little wider than the wall so the cut is clean). */
export function openingRect(w: Wall, o: Opening, pad = 1): P2[] {
  return [onWall(w, o.at, w.lo - pad), onWall(w, o.at + o.width, w.lo - pad), onWall(w, o.at + o.width, w.hi + pad), onWall(w, o.at, w.hi + pad)];
}

/** Put an opening of `width` on a wall, centred on a spot along it and kept clear of the corners. */
export function placeOpening(w: Wall, x: number, width: number): number {
  const at = x - width / 2;
  return Math.max(0, Math.min(Math.max(0, w.length - width), at));
}

export const openingName = (list: Opening[], kind: Opening['kind']): string => {
  const base = kind === 'door' ? 'Door' : 'Window';
  for (let n = 1; ; n++) if (!list.some((o) => o.name === `${base}${n}`)) return `${base}${n}`;
};

/** The floor a door sweeps over as it opens: a quarter circle from the hinge. Null for a door with no swing. */
export function doorSwing(w: Wall, o: Opening, steps = 12): { hinge: P2; closed: P2; open: P2; area: P2[] } | null {
  if (o.kind !== 'door' || o.swing === 'none') return null;
  const inward = o.swing !== 'out';
  const off = inward ? w.hi : w.lo;
  const dir = mul(w.n, inward ? 1 : -1);
  const hingeX = o.hinge === 'right' ? o.at + o.width : o.at;
  const freeX = o.hinge === 'right' ? o.at : o.at + o.width;
  const hinge = onWall(w, hingeX, off);
  const closed = onWall(w, freeX, off);
  const open = add(hinge, mul(dir, o.width));
  const area: P2[] = [hinge];
  const from = sub(closed, hinge);
  const total = Math.atan2(cross(from, sub(open, hinge)), dot(from, sub(open, hinge)));
  for (let i = 0; i <= steps; i++) area.push(add(hinge, rot(from, (total * i) / steps)));
  return { hinge, closed, open, area };
}

// ---------------------------------------------------------------- the room as a whole

export interface RoomModel {
  feature: RoomWallsFeature;
  sketch: SketchFeature;
  walls: Wall[];
  height: number;
  baseboard: { height: number; thickness: number } | null;
  openings: Opening[];
}

/** The room a Walls part describes, or null if the part is not a room. */
export function roomModel(part: PartDoc | null | undefined): RoomModel | null {
  const feature = part?.features.find(isRoomFeature) as RoomWallsFeature | undefined;
  const sketch = part?.features.find((f) => f.id === feature?.sketchId);
  if (!feature || sketch?.type !== 'sketch') return null;
  return { feature, sketch, walls: roomWalls(planLines(sketch), feature.thickness, feature.flip), height: feature.height, baseboard: feature.baseboard ?? null, openings: feature.openings };
}

/** The box around the room on the floor plan (the walls' outlines). */
export function roomBounds(walls: Wall[]): { min: P2; max: P2 } | null {
  if (!walls.length) return null;
  const min: P2 = [Infinity, Infinity];
  const max: P2 = [-Infinity, -Infinity];
  for (const w of walls)
    for (const p of w.quad) {
      min[0] = Math.min(min[0], p[0]);
      min[1] = Math.min(min[1], p[1]);
      max[0] = Math.max(max[0], p[0]);
      max[1] = Math.max(max[1], p[1]);
    }
  return { min, max };
}

/** A spot in the room to drop a new piece or stand at: the middle of the plan lines. */
export function roomCentre(walls: Wall[]): P2 {
  if (!walls.length) return [0, 0];
  let x = 0;
  let y = 0;
  for (const w of walls) {
    x += w.a[0] + w.b[0];
    y += w.a[1] + w.b[1];
  }
  const c: P2 = [x / (walls.length * 2), y / (walls.length * 2)];
  // An alcove or a single wall: step off the wall into the room.
  const near = nearestWall(walls, c);
  if (near && near.dist < 300) return add(c, mul(near.wall.n, 600));
  return c;
}

/** Cutaway: is this wall between the camera and the room? `view` is the way the camera looks, on the plan. */
export function wallInTheWay(w: Wall, view: P2): boolean {
  return w.outside && dot(w.n, view) > 0.12;
}

// ---------------------------------------------------------------- a piece of furniture on the plan

/** The box around a piece: a rectangle on the floor (turned any way) and the heights it spans. */
export interface PlanBox {
  id: Id;
  name: string;
  c: P2;
  /** Its two sides' directions (unit, square to each other) and half sizes along them. */
  e1: P2;
  e2: P2;
  h1: number;
  h2: number;
  y0: number;
  y1: number;
  /** Which way its back faces (unit), when known: the side that goes against a wall. */
  back?: P2;
}

export const boxCorners = (b: PlanBox): P2[] => [
  add(add(b.c, mul(b.e1, -b.h1)), mul(b.e2, -b.h2)),
  add(add(b.c, mul(b.e1, b.h1)), mul(b.e2, -b.h2)),
  add(add(b.c, mul(b.e1, b.h1)), mul(b.e2, b.h2)),
  add(add(b.c, mul(b.e1, -b.h1)), mul(b.e2, b.h2)),
];

/** Half the box's size measured along a direction. */
const reach = (b: PlanBox, d: P2): number => Math.abs(dot(b.e1, d)) * b.h1 + Math.abs(dot(b.e2, d)) * b.h2;

/** The box around points given as plan x, y and height, squared up with direction `e1`. */
export function planBox(id: Id, name: string, pts: [number, number, number][], e1In: P2): PlanBox {
  const e1 = norm(e1In) > 1e-9 ? unit(e1In) : ([1, 0] as P2);
  const e2 = left(e1);
  let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of pts) {
    const a = p[0] * e1[0] + p[1] * e1[1];
    const b = p[0] * e2[0] + p[1] * e2[1];
    a0 = Math.min(a0, a);
    a1 = Math.max(a1, a);
    b0 = Math.min(b0, b);
    b1 = Math.max(b1, b);
    y0 = Math.min(y0, p[2]);
    y1 = Math.max(y1, p[2]);
  }
  const c = add(mul(e1, (a0 + a1) / 2), mul(e2, (b0 + b1) / 2));
  return { id, name, c, e1, e2, h1: (a1 - a0) / 2, h2: (b1 - b0) / 2, y0, y1 };
}

export function nearestWall(walls: Wall[], pt: P2, skip?: (w: Wall) => boolean): { wall: Wall; dist: number } | null {
  let best: { wall: Wall; dist: number } | null = null;
  for (const w of walls) {
    if (skip?.(w)) continue;
    const x = Math.max(0, Math.min(w.length, dot(sub(pt, w.s), w.u)));
    const dist = norm(sub(pt, add(w.s, mul(w.u, x))));
    if (!best || dist < best.dist) best = { wall: w, dist };
  }
  return best;
}

/** Which side of a wall a spot is on: +1 the room side, -1 the far side. An outside wall only has a room side. */
const sideOf = (w: Wall, pt: P2): 1 | -1 => (w.outside || dot(sub(pt, w.s), w.n) >= (w.lo + w.hi) / 2 ? 1 : -1);

/** How far a box is from a wall's face on its side of the wall (negative = into the wall). */
export function gapToWall(b: PlanBox, w: Wall, side: 1 | -1 = sideOf(w, b.c)): number {
  const face = side > 0 ? w.hi : -w.lo;
  return side * dot(sub(b.c, w.s), w.n) - reach(b, w.n) - face;
}

/** A move for a piece: turn it about its middle (radians, counter-clockwise from above), slide it on the floor, lift it. */
export interface Placement {
  turn: number;
  move: P2;
  lift: number;
  /** What it was put against, for the message. */
  against: string[];
}

export const movedBox = (b: PlanBox, p: Pick<Placement, 'turn' | 'move' | 'lift'>): PlanBox => ({ ...b, c: add(b.c, p.move), e1: rot(b.e1, p.turn), e2: rot(b.e2, p.turn), y0: b.y0 + p.lift, y1: b.y1 + p.lift, ...(b.back ? { back: rot(b.back, p.turn) } : {}) });

/** The smallest turn that squares a box up with a direction. */
function squareTurn(b: PlanBox, u: P2): number {
  let t = Math.atan2(cross(b.e1, u), dot(b.e1, u));
  const q = Math.PI / 2;
  t -= Math.round(t / q) * q;
  return t;
}

export interface SnapOptions {
  /** Space to leave between the piece and the wall. */
  gap?: number;
  /** Stand it on the floor as well. */
  floor?: boolean;
  /** Stop at the baseboard instead of the wall when the piece reaches down to it. */
  baseboard?: { height: number; thickness: number } | null;
  /** Use this wall instead of the nearest. */
  wall?: Id;
}

const standoff = (b: PlanBox, o: SnapOptions, lift: number): number => (o.gap ?? 0) + (o.baseboard && b.y0 + lift < o.baseboard.height - 1e-6 ? o.baseboard.thickness : 0);

/** Square a piece up with the nearest wall and push it back against it (back first, when the piece has one). */
export function snapToWall(b: PlanBox, walls: Wall[], o: SnapOptions = {}): Placement | null {
  const w = o.wall ? walls.find((x) => x.id === o.wall) : nearestWall(walls, b.c)?.wall;
  if (!w) return null;
  const side = sideOf(w, b.c);
  // A piece with a known back is turned to put its back to the wall; any other is just squared up.
  const toWall = mul(w.n, -side);
  const turn = b.back ? Math.atan2(cross(b.back, toWall), dot(b.back, toWall)) : squareTurn(b, w.u);
  const lift = o.floor ? -b.y0 : 0;
  const turned = movedBox(b, { turn, move: [0, 0], lift });
  const d = gapToWall(turned, w, side) - standoff(b, o, lift);
  return { turn, move: mul(w.n, -d * side), lift, against: [wallName(w)] };
}

/** Push a piece into the nearest corner: back against the nearest wall, then along it to the next wall. */
export function snapToCorner(b: PlanBox, walls: Wall[], o: SnapOptions = {}): Placement | null {
  const first = snapToWall(b, walls, o);
  if (!first) return null;
  const w1 = (o.wall ? walls.find((x) => x.id === o.wall) : nearestWall(walls, b.c)?.wall)!;
  const at = movedBox(b, first);
  const second = nearestWall(walls, at.c, (w) => w === w1 || Math.abs(cross(w.u, w1.u)) < 0.3);
  if (!second) return first;
  const w2 = second.wall;
  const side = sideOf(w2, at.c);
  const d = gapToWall(at, w2, side) - standoff(b, o, first.lift);
  // Slide along the first wall until the second is reached.
  const k = -d / (side * dot(w1.u, w2.n));
  return { ...first, move: add(first.move, mul(w1.u, k)), against: [wallName(w1), wallName(w2)] };
}

/**
 * While a piece is dragged across the floor: if a side comes within `tol` of a wall, the
 * baseboard or the side of another piece, the slide that makes it touch. Up to two snaps
 * (a corner). The piece is not turned.
 */
export function dragSnap(b: PlanBox, walls: Wall[], others: PlanBox[], tol: number, o: SnapOptions = {}): { move: P2; against: string[] } {
  let move: P2 = [0, 0];
  const against: string[] = [];
  let cur = b;
  let lock: P2 | null = null;
  const tryMove = (d: number, dir: P2, name: string): boolean => {
    if (Math.abs(d) > tol) return false;
    let m = mul(dir, d);
    if (lock) {
      // Already against something: only slide along it.
      const along = left(lock);
      const k = dot(dir, along);
      if (Math.abs(k) < 0.3) return false;
      m = mul(along, d / k);
      if (norm(m) > tol * 2) return false;
    }
    move = add(move, m);
    cur = { ...cur, c: add(cur.c, m) };
    against.push(name);
    lock ??= dir;
    return true;
  };
  for (let pass = 0; pass < 2 && against.length <= pass; pass++) {
    let best: { d: number; dir: P2; name: string } | null = null;
    const offer = (d: number, dir: P2, name: string) => {
      if (Math.abs(d) > tol) return;
      if (lock && Math.abs(dot(dir, left(lock))) < 0.3) return;
      if (!best || Math.abs(d) < Math.abs(best.d)) best = { d, dir, name };
    };
    for (const w of walls) {
      // Only walls the piece is actually in front of.
      const x = dot(sub(cur.c, w.s), w.u);
      const r = reach(cur, w.u);
      if (x + r < 0 || x - r > w.length) continue;
      const side = sideOf(w, cur.c);
      const d = gapToWall(cur, w, side) - standoff(cur, o, 0);
      offer(-d, mul(w.n, side), wallName(w));
    }
    for (const q of others) {
      if (q.id === cur.id || q.y1 <= cur.y0 + 1e-6 || q.y0 >= cur.y1 - 1e-6) continue;
      // Side by side only when the two are square to each other.
      const c = Math.abs(cross(cur.e1, q.e1));
      if (c > 0.02 && c < 0.9998) continue;
      for (const ax of [cur.e1, cur.e2]) {
        const delta = dot(sub(q.c, cur.c), ax);
        const across = left(ax);
        if (Math.abs(dot(sub(q.c, cur.c), across)) >= reach(cur, across) + reach(q, across) - 1e-6) continue;
        const gap = Math.abs(delta) - reach(cur, ax) - reach(q, ax);
        offer(gap, mul(ax, delta >= 0 ? 1 : -1), q.name);
      }
    }
    const pickd = best as { d: number; dir: P2; name: string } | null;
    if (!pickd || !tryMove(pickd.d, pickd.dir, pickd.name)) break;
  }
  return { move, against };
}

// ---------------------------------------------------------------- clearances

export interface Gap {
  /** Free space, mm. */
  gap: number;
  /** What is at the far end. */
  to: { kind: 'wall' | 'trim' | 'piece' | 'ceiling' | 'floor'; name: string };
  /** The two ends of the measurement: plan x, y and height. */
  a: [number, number, number];
  b: [number, number, number];
}

export interface RoomCheck {
  walls: Wall[];
  height: number;
  baseboard: { height: number; thickness: number } | null;
  openings: Opening[];
}

/** How far from a spot, going one way, to an outline. Touching it (or just inside it) is a gap of nothing. */
function reachOutline(p: P2, d: P2, outline: P2[]): number | null {
  if (inConvex(p, outline, 0.01)) return 0;
  let t: number | null = null;
  for (let i = 0; i < outline.length; i++) {
    const k = rayHit(p, d, outline[i], outline[(i + 1) % outline.length]);
    if (k !== null && (t === null || k < t)) t = k;
  }
  return t;
}

/** Does a ray at this height pass through an opening in the wall at `x` along it? */
function throughOpening(w: Wall, x: number, y0: number, y1: number, openings: Opening[]): boolean {
  return openings.some((o) => o.wall === w.id && x >= o.at && x <= o.at + o.width && y0 >= o.sill - 1e-6 && y1 <= o.sill + o.height + 1e-6);
}

/**
 * The free space around a piece: straight out from each of its four sides to the first wall,
 * baseboard or other piece, and up to the ceiling. Sides with nothing in front of them are left out.
 */
export function clearances(b: PlanBox, room: RoomCheck, others: PlanBox[]): Gap[] {
  const out: Gap[] = [];
  const mid = (b.y0 + b.y1) / 2;
  const sides: { d: P2; h: number; across: P2; w: number }[] = [
    { d: b.e1, h: b.h1, across: b.e2, w: b.h2 },
    { d: mul(b.e1, -1), h: b.h1, across: b.e2, w: b.h2 },
    { d: b.e2, h: b.h2, across: b.e1, w: b.h1 },
    { d: mul(b.e2, -1), h: b.h2, across: b.e1, w: b.h1 },
  ];
  const trim = room.baseboard && b.y0 < room.baseboard.height - 1e-6 ? baseboardQuads(room.walls, room.baseboard.thickness) : [];
  for (const s of sides) {
    let best: Gap | null = null;
    for (const f of [-0.9, 0, 0.9]) {
      const p = add(add(b.c, mul(s.d, s.h)), mul(s.across, s.w * f));
      let hit: { t: number; kind: Gap['to']['kind']; name: string } | null = null;
      const take = (t: number | null, kind: Gap['to']['kind'], name: string) => {
        if (t !== null && (!hit || t < hit.t)) hit = { t, kind, name };
      };
      for (const w of room.walls) {
        const t = reachOutline(p, s.d, w.quad);
        if (t === null) continue;
        const x = dot(sub(add(p, mul(s.d, t)), w.s), w.u);
        if (throughOpening(w, x, b.y0, b.y1, room.openings)) continue;
        take(t, 'wall', wallName(w));
      }
      for (const q of trim) {
        const t = reachOutline(p, s.d, q.quad);
        if (t === null) continue;
        const x = dot(sub(add(p, mul(s.d, t)), q.wall.s), q.wall.u);
        if (room.openings.some((o) => o.wall === q.wall.id && o.sill < room.baseboard!.height && x >= o.at && x <= o.at + o.width)) continue;
        take(t, 'trim', `baseboard on ${wallName(q.wall)}`);
      }
      for (const q of others) {
        if (q.id === b.id || q.y1 <= b.y0 + 1e-6 || q.y0 >= b.y1 - 1e-6) continue;
        take(reachOutline(p, s.d, boxCorners(q)), 'piece', q.name);
      }
      const h = hit as { t: number; kind: Gap['to']['kind']; name: string } | null;
      if (!h) continue;
      const end = add(p, mul(s.d, h.t));
      if (!best || h.t < best.gap) best = { gap: h.t, to: { kind: h.kind, name: h.name }, a: [p[0], p[1], mid], b: [end[0], end[1], mid] };
    }
    if (best) out.push(best);
  }
  if (room.height > 0 && b.y1 <= room.height + 1e-6) out.push({ gap: room.height - b.y1, to: { kind: 'ceiling', name: 'ceiling height' }, a: [b.c[0], b.c[1], b.y1], b: [b.c[0], b.c[1], room.height] });
  if (b.y0 > 0.5) out.push({ gap: b.y0, to: { kind: 'floor', name: 'floor' }, a: [b.c[0], b.c[1], b.y0], b: [b.c[0], b.c[1], 0] });
  return out;
}

export interface Clash {
  kind: 'wall' | 'trim' | 'piece' | 'door' | 'window' | 'ceiling' | 'floor';
  /** The piece. */
  id: Id;
  /** The other piece, when it is one. */
  other?: Id;
  text: string;
  /** A length that goes with the text (how much too tall), mm. */
  amount?: number;
  /** A real collision (solid into solid) rather than a warning (blocks a door, covers a window). */
  hard: boolean;
}

/**
 * What a piece runs into or gets in the way of, going by its box: walls, baseboards, other
 * pieces, the swing of a door, a window it stands in front of, the ceiling and the floor.
 */
export function clashes(b: PlanBox, room: RoomCheck, others: PlanBox[]): Clash[] {
  const out: Clash[] = [];
  const foot = boxCorners(b);
  const tall = (y0: number, y1: number) => b.y0 < y1 - 0.05 && b.y1 > y0 + 0.05;
  for (const w of room.walls) {
    if (!tall(0, room.height) || !convexOverlap(foot, w.quad)) continue;
    // Standing in a doorway is not hitting the wall.
    const x0 = Math.min(...foot.map((p) => dot(sub(p, w.s), w.u)));
    const x1 = Math.max(...foot.map((p) => dot(sub(p, w.s), w.u)));
    if (room.openings.some((o) => o.wall === w.id && x0 >= o.at - 0.05 && x1 <= o.at + o.width + 0.05 && b.y0 >= o.sill - 0.05 && b.y1 <= o.sill + o.height + 0.05)) continue;
    out.push({ kind: 'wall', id: b.id, text: `${b.name} runs into ${wallName(w)}`, hard: true });
  }
  if (room.baseboard && tall(0, room.baseboard.height))
    for (const q of baseboardQuads(room.walls, room.baseboard.thickness)) {
      if (!convexOverlap(foot, q.quad)) continue;
      if (out.some((c) => c.kind === 'wall' && c.text.endsWith(wallName(q.wall)))) continue;
      const x0 = Math.min(...foot.map((p) => dot(sub(p, q.wall.s), q.wall.u)));
      const x1 = Math.max(...foot.map((p) => dot(sub(p, q.wall.s), q.wall.u)));
      if (room.openings.some((o) => o.wall === q.wall.id && o.sill < room.baseboard!.height && x0 >= o.at - 0.05 && x1 <= o.at + o.width + 0.05)) continue;
      if (!out.some((c) => c.kind === 'trim' && c.text.endsWith(wallName(q.wall)))) out.push({ kind: 'trim', id: b.id, text: `${b.name} runs into the baseboard on ${wallName(q.wall)}`, hard: true });
    }
  for (const q of others) {
    if (q.id === b.id || !tall(q.y0, q.y1)) continue;
    if (convexOverlap(foot, boxCorners(q))) out.push({ kind: 'piece', id: b.id, other: q.id, text: `${b.name} runs into ${q.name}`, hard: true });
  }
  for (const o of room.openings) {
    const w = room.walls.find((x) => x.id === o.wall);
    if (!w) continue;
    if (o.kind === 'door') {
      const sw = doorSwing(w, o);
      if (sw && tall(o.sill, o.sill + o.height) && convexOverlap(foot, sw.area, 1)) out.push({ kind: 'door', id: b.id, text: `${b.name} is in the way of ${o.name} opening`, hard: false });
      else if (tall(o.sill, o.sill + o.height) && convexOverlap(foot, [onWall(w, o.at, w.hi), onWall(w, o.at + o.width, w.hi), onWall(w, o.at + o.width, w.hi + 300), onWall(w, o.at, w.hi + 300)], 1))
        out.push({ kind: 'door', id: b.id, text: `${b.name} stands in front of ${o.name}`, hard: false });
    } else if (tall(o.sill, o.sill + o.height) && convexOverlap(foot, [onWall(w, o.at, w.hi), onWall(w, o.at + o.width, w.hi), onWall(w, o.at + o.width, w.hi + 150), onWall(w, o.at, w.hi + 150)], 1)) {
      out.push({ kind: 'window', id: b.id, text: `${b.name} covers part of ${o.name}`, hard: false });
    }
  }
  if (room.height > 0 && b.y1 > room.height + 0.05 && b.y0 < room.height) out.push({ kind: 'ceiling', id: b.id, text: `${b.name} is taller than the room by`, amount: b.y1 - room.height, hard: true });
  if (b.y0 < -0.05) out.push({ kind: 'floor', id: b.id, text: `${b.name} sinks into the floor`, hard: true });
  return out;
}
