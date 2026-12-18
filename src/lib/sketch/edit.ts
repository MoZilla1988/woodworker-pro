// Making and changing sketches: the sketch tools (line, rectangle, circle,
// arc, slot ...), relations, Smart Dimensions, mirror and offset. Everything
// here returns a new sketch and never changes the one passed in.

import { newId, type DimType, type Id, type PlaneRef, type RelationType, type SkDim, type SkEntity, type SketchFeature, type SkPoint, type SkRelation } from '../doc';
import { offsetLoop } from './offset';
import { loopPoints, polygonArea, segPoints, sketchProfiles, type Loop, type P2, type Seg } from './profiles';
import { measureDim, type SketchData } from './solver';

export const ORIGIN = 'origin';

/** A place for a new point: coordinates, or an existing point to join onto. */
export interface PtIn {
  x: number;
  y: number;
  id?: Id;
}

export function emptySketch(id: Id, name: string, plane: PlaneRef): SketchFeature {
  return { type: 'sketch', id, name, plane, points: [{ id: ORIGIN, x: 0, y: 0, fixed: true }], entities: [], relations: [], dims: [] };
}

type Sk = SketchFeature;

function point(sk: Sk, p: PtIn): [Sk, Id] {
  if (p.id && sk.points.some((q) => q.id === p.id)) return [sk, p.id];
  const id = newId('k');
  return [{ ...sk, points: [...sk.points, { id, x: p.x, y: p.y }] }, id];
}

const withEntity = (sk: Sk, e: SkEntity): Sk => ({ ...sk, entities: [...sk.entities, e] });

export function addRelation(sk: Sk, type: RelationType, items: Id[]): Sk {
  // The same relation twice only confuses the solver.
  const key = (r: { type: string; items: Id[] }) => `${r.type}:${[...r.items].sort().join(',')}`;
  if (sk.relations.some((r) => key(r) === key({ type, items }))) return sk;
  return { ...sk, relations: [...sk.relations, { id: newId('r'), type, items }] };
}

/** A standalone sketch point (used by the Hole Wizard for hole positions). */
export function addPoint(sk: Sk, p: PtIn): [Sk, Id] {
  return point(sk, p);
}

export function addLine(sk0: Sk, a: PtIn, b: PtIn, opts: { construction?: boolean; infer?: boolean } = {}): [Sk, Id] {
  let [sk, pa] = point(sk0, a);
  let pb: Id;
  [sk, pb] = point(sk, b);
  const id = newId('e');
  sk = withEntity(sk, { type: 'line', id, a: pa, b: pb, ...(opts.construction ? { construction: true } : {}) });
  if (opts.infer !== false) {
    const dx = Math.abs(b.x - a.x);
    const dy = Math.abs(b.y - a.y);
    // Nearly level or plumb lines snap to horizontal / vertical, like SolidWorks' inference.
    if (dy <= Math.max(1e-9, dx * 0.02)) sk = addRelation(sk, 'horizontal', [id]);
    else if (dx <= Math.max(1e-9, dy * 0.02)) sk = addRelation(sk, 'vertical', [id]);
  }
  return [sk, id];
}

/** Corner rectangle: four lines with horizontal and vertical relations. */
export function addRectangle(sk0: Sk, a: PtIn, c: PtIn): [Sk, Id[]] {
  let sk = sk0;
  const ids: Id[] = [];
  let p: Id[] = [];
  const corners: PtIn[] = [a, { x: c.x, y: a.y }, c, { x: a.x, y: c.y }];
  for (const q of corners) {
    let id: Id;
    [sk, id] = point(sk, q);
    p.push(id);
  }
  // Two corners landing on one existing point would collapse the rectangle.
  if (new Set(p).size < 4) p = p.map((id, i) => (p.indexOf(id) === i ? id : (([sk, id] = point(sk, { x: corners[i].x, y: corners[i].y })), id)));
  for (let i = 0; i < 4; i++) {
    const id = newId('e');
    ids.push(id);
    sk = withEntity(sk, { type: 'line', id, a: p[i], b: p[(i + 1) % 4] });
    sk = addRelation(sk, i % 2 === 0 ? 'horizontal' : 'vertical', [id]);
  }
  return [sk, ids];
}

/** Center rectangle: a rectangle that stays centred on a point (construction diagonals with a midpoint relation). */
export function addCenterRectangle(sk0: Sk, centre: PtIn, corner: PtIn): [Sk, Id[]] {
  const dx = corner.x - centre.x;
  const dy = corner.y - centre.y;
  let [sk, ids] = addRectangle(sk0, { x: centre.x - dx, y: centre.y - dy }, { x: corner.x, y: corner.y });
  const l0 = sk.entities.find((e) => e.id === ids[0]) as Extract<SkEntity, { type: 'line' }>;
  const l2 = sk.entities.find((e) => e.id === ids[2]) as Extract<SkEntity, { type: 'line' }>;
  let c: Id;
  [sk, c] = point(sk, centre);
  const diag = newId('e');
  sk = withEntity(sk, { type: 'line', id: diag, a: l0.a, b: l2.a, construction: true });
  sk = addRelation(sk, 'midpoint', [c, diag]);
  return [sk, [...ids, diag]];
}

export function addCircle(sk0: Sk, c: PtIn, r: number, opts: { construction?: boolean } = {}): [Sk, Id] {
  const [sk, pc] = point(sk0, c);
  const id = newId('e');
  return [withEntity(sk, { type: 'circle', id, c: pc, r, ...(opts.construction ? { construction: true } : {}) }), id];
}

/** Arc from a to b, counter-clockwise about c. */
export function addArc(sk0: Sk, c: PtIn, a: PtIn, b: PtIn): [Sk, Id] {
  let [sk, pc] = point(sk0, c);
  let pa: Id;
  let pb: Id;
  [sk, pa] = point(sk, a);
  [sk, pb] = point(sk, b);
  const id = newId('e');
  return [withEntity(sk, { type: 'arc', id, c: pc, a: pa, b: pb }), id];
}

/** Centre of the circle through three points, or null if they are in a line. */
export function circumcentre(a: P2, b: P2, c: P2): P2 | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a[0] * a[0] + a[1] * a[1];
  const b2 = b[0] * b[0] + b[1] * b[1];
  const c2 = c[0] * c[0] + c[1] * c[1];
  return [(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d];
}

/** 3 point arc: two ends, then a point on the arc. */
export function addArc3(sk: Sk, a: PtIn, b: PtIn, on: P2): [Sk, Id] | null {
  const c = circumcentre([a.x, a.y], [b.x, b.y], on);
  if (!c) return null;
  // Counter-clockwise from a to b must pass through `on`; otherwise swap the ends.
  const ang = (p: P2) => Math.atan2(p[1] - c[1], p[0] - c[0]);
  const norm = (t: number) => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const viaOn = norm(ang(on) - ang([a.x, a.y])) < norm(ang([b.x, b.y]) - ang([a.x, a.y]));
  return viaOn ? addArc(sk, { x: c[0], y: c[1] }, a, b) : addArc(sk, { x: c[0], y: c[1] }, b, a);
}

/**
 * Tangent arc: starts at the end of a line (point `from`, travelling in
 * direction `dir`) and ends at `to`, leaving the line smoothly.
 */
export function addTangentArc(sk0: Sk, from: PtIn, dir: P2, to: PtIn, lineId?: Id): [Sk, Id] | null {
  const dl = Math.hypot(dir[0], dir[1]) || 1;
  const t: P2 = [dir[0] / dl, dir[1] / dl];
  const n: P2 = [-t[1], t[0]];
  const cx = to.x - from.x;
  const cy = to.y - from.y;
  const along = cx * n[0] + cy * n[1];
  if (Math.abs(along) < 1e-9) return null;
  // Centre is on the normal through `from`, the same distance from both ends.
  const k = (cx * cx + cy * cy) / (2 * along);
  const c: PtIn = { x: from.x + n[0] * k, y: from.y + n[1] * k };
  const res = k > 0 ? addArc(sk0, c, from, to) : addArc(sk0, c, to, from);
  let [sk, id] = res;
  if (lineId) sk = addRelation(sk, 'tangent', [lineId, id]);
  return [sk, id];
}

export function addEllipse(sk0: Sk, c: PtIn, rx: number, ry: number, rot = 0): [Sk, Id] {
  const [sk, pc] = point(sk0, c);
  const id = newId('e');
  return [withEntity(sk, { type: 'ellipse', id, c: pc, rx, ry, rot }), id];
}

export function addSpline(sk0: Sk, pts: PtIn[], closed = false): [Sk, Id] {
  let sk = sk0;
  const ids: Id[] = [];
  for (const p of pts) {
    let id: Id;
    [sk, id] = point(sk, p);
    ids.push(id);
  }
  const id = newId('e');
  return [withEntity(sk, { type: 'spline', id, pts: ids, ...(closed ? { closed: true } : {}) }), id];
}

/** Straight slot between two centres, `w` wide: two lines and two half-round ends. */
export function addSlot(sk0: Sk, a: PtIn, b: PtIn, w: number): [Sk, Id[]] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = Math.hypot(dx, dy) || 1;
  const nx = (-dy / l) * (w / 2);
  const ny = (dx / l) * (w / 2);
  let sk = sk0;
  let l1: Id;
  let l2: Id;
  let a1: Id;
  let a2: Id;
  [sk, l1] = addLine(sk, { x: a.x - nx, y: a.y - ny }, { x: b.x - nx, y: b.y - ny });
  const L1 = sk.entities.find((e) => e.id === l1) as Extract<SkEntity, { type: 'line' }>;
  [sk, l2] = addLine(sk, { x: b.x + nx, y: b.y + ny }, { x: a.x + nx, y: a.y + ny }, { infer: false });
  const L2 = sk.entities.find((e) => e.id === l2) as Extract<SkEntity, { type: 'line' }>;
  [sk, a1] = addArc(sk, b, { x: 0, y: 0, id: L1.b }, { x: 0, y: 0, id: L2.a });
  [sk, a2] = addArc(sk, a, { x: 0, y: 0, id: L2.b }, { x: 0, y: 0, id: L1.a });
  let cl: Id;
  const A1 = sk.entities.find((e) => e.id === a1) as Extract<SkEntity, { type: 'arc' }>;
  const A2 = sk.entities.find((e) => e.id === a2) as Extract<SkEntity, { type: 'arc' }>;
  [sk, cl] = addLine(sk, { x: 0, y: 0, id: A2.c }, { x: 0, y: 0, id: A1.c }, { construction: true, infer: false });
  sk = addRelation(sk, 'parallel', [l1, l2]);
  sk = addRelation(sk, 'parallel', [l1, cl]);
  sk = addRelation(sk, 'tangent', [l1, a1]);
  sk = addRelation(sk, 'tangent', [l1, a2]);
  sk = addRelation(sk, 'equal', [a1, a2]);
  return [sk, [l1, l2, a1, a2, cl]];
}

const nextDimName = (sk: Sk): string => {
  for (let n = 1; ; n++) if (!sk.dims.some((d) => d.name === `D${n}`)) return `D${n}`;
};

/** Add a Smart Dimension. With no value it takes the size the sketch has now. */
export function addDim(sk: Sk, type: DimType, items: Id[], value?: number, pos?: [number, number], driven = false): [Sk, Id] {
  const dim: SkDim = { id: newId('d'), name: nextDimName(sk), type, items, value: value ?? 0, ...(pos ? { pos } : {}), ...(driven ? { driven: true } : {}) };
  if (value === undefined) {
    const m = measureDim(sk as SketchData, dim);
    dim.value = m === null ? 0 : Math.round(Math.abs(m) * 1e6) / 1e6;
  }
  return [{ ...sk, dims: [...sk.dims, dim] }, dim.id];
}

/** Points an entity uses. */
export function entityPoints(e: SkEntity): Id[] {
  return e.type === 'line' ? [e.a, e.b] : e.type === 'arc' ? [e.c, e.a, e.b] : e.type === 'spline' ? e.pts : [e.c];
}

/** Delete entities, points, relations or dimensions by id, and tidy up whatever pointed at them. */
export function deleteItems(sk: Sk, ids: Id[]): Sk {
  const gone = new Set(ids.filter((id) => id !== ORIGIN));
  // Deleting a point takes the entities built on it with it.
  let entities = sk.entities.filter((e) => !gone.has(e.id) && !entityPoints(e).some((p) => gone.has(p)));
  const removedEnts = sk.entities.filter((e) => !entities.includes(e));
  removedEnts.forEach((e) => gone.add(e.id));
  // Points left with nothing on them go too (unless they were drawn on their own).
  const still = new Set(entities.flatMap(entityPoints));
  const orphaned = new Set(removedEnts.flatMap(entityPoints).filter((p) => !still.has(p) && p !== ORIGIN));
  orphaned.forEach((p) => gone.add(p));
  const points = sk.points.filter((p) => !gone.has(p.id));
  const relations = sk.relations.filter((r) => !gone.has(r.id) && !r.items.some((i) => gone.has(i)));
  const dims = sk.dims.filter((d) => !gone.has(d.id) && !d.items.some((i) => gone.has(i)));
  entities = entities.filter((e) => !gone.has(e.id));
  return { ...sk, points, entities, relations, dims };
}

export function setConstruction(sk: Sk, ids: Id[], construction: boolean): Sk {
  return { ...sk, entities: sk.entities.map((e) => (ids.includes(e.id) ? { ...e, construction } : e)) };
}

/** Mirror entities about a line; the copies stay symmetric with the originals. */
export function mirrorEntities(sk0: Sk, ids: Id[], lineId: Id): Sk {
  const axis = sk0.entities.find((e) => e.id === lineId);
  if (axis?.type !== 'line') return sk0;
  const P = (id: Id) => sk0.points.find((p) => p.id === id)!;
  const a = P(axis.a);
  const b = P(axis.b);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy || 1;
  const reflect = (p: SkPoint): PtIn => {
    const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
    const fx = a.x + dx * t;
    const fy = a.y + dy * t;
    return { x: 2 * fx - p.x, y: 2 * fy - p.y };
  };
  let sk = sk0;
  const map = new Map<Id, Id>();
  const mp = (id: Id): Id => {
    if (map.has(id)) return map.get(id)!;
    const src = P(id);
    const r = reflect(src);
    // A point on the mirror line is shared by both halves.
    if (Math.hypot(r.x - src.x, r.y - src.y) < 1e-7) {
      map.set(id, id);
      return id;
    }
    let nid: Id;
    [sk, nid] = point(sk, r);
    map.set(id, nid);
    sk = addRelation(sk, 'symmetric', [id, nid, lineId]);
    return nid;
  };
  for (const e of sk0.entities) {
    if (!ids.includes(e.id) || e.id === lineId) continue;
    const id = newId('e');
    const base = e.construction ? { construction: true } : {};
    if (e.type === 'line') {
      const [a2, b2] = [mp(e.a), mp(e.b)];
      sk = withEntity(sk, { type: 'line', id, a: a2, b: b2, ...base });
    } else if (e.type === 'circle') {
      const c2 = mp(e.c);
      sk = withEntity(sk, { type: 'circle', id, c: c2, r: e.r, ...base });
      sk = addRelation(sk, 'equal', [e.id, id]);
    } else if (e.type === 'arc') {
      const [c2, a2, b2] = [mp(e.c), mp(e.b), mp(e.a)];
      sk = withEntity(sk, { type: 'arc', id, c: c2, a: a2, b: b2, ...base });
    } else if (e.type === 'ellipse') {
      const c2 = mp(e.c);
      sk = withEntity(sk, { type: 'ellipse', id, c: c2, rx: e.rx, ry: e.ry, rot: 2 * Math.atan2(dy, dx) - e.rot, ...base });
    } else {
      const pts = e.pts.map(mp);
      sk = withEntity(sk, { type: 'spline', id, pts, closed: e.closed, ...base });
    }
  }
  return sk;
}

function segsToSketch(sk0: Sk, segs: Seg[], closed: boolean): Sk {
  let sk = sk0;
  let first: Id | null = null;
  let prev: Id | null = null;
  segs.forEach((s, i) => {
    const last = i === segs.length - 1;
    if (s.type === 'circle') {
      [sk] = addCircle(sk, { x: s.c[0], y: s.c[1] }, s.r);
      return;
    }
    if (s.type === 'ellipse') {
      [sk] = addEllipse(sk, { x: s.c[0], y: s.c[1] }, s.rx, s.ry, s.rot);
      return;
    }
    if (s.type !== 'line' && s.type !== 'arc') return;
    const a: PtIn = { x: s.a[0], y: s.a[1], id: prev ?? undefined };
    const b: PtIn = { x: s.b[0], y: s.b[1], id: last && closed ? (first ?? undefined) : undefined };
    let id: Id;
    if (s.type === 'line') [sk, id] = addLine(sk, a, b, { infer: false });
    else {
      const m = s.mid;
      const res = addArc3(sk, a, b, m);
      if (!res) return;
      [sk, id] = res;
    }
    const e = sk.entities.find((x) => x.id === id)!;
    const pts = entityPoints(e);
    // Lines keep a, b order; arcs may have been swapped to stay counter-clockwise.
    const endOf = (p: P2) => pts.find((pid) => pid !== (e.type === 'arc' ? e.c : '') && Math.hypot(sk.points.find((q) => q.id === pid)!.x - p[0], sk.points.find((q) => q.id === pid)!.y - p[1]) < 1e-6) ?? null;
    if (i === 0) first = endOf(s.a);
    prev = endOf(s.b);
  });
  return sk;
}

/**
 * The construction lines and reference edges of a sketch as if they were drawn
 * geometry, with points on the same spot joined and lines lying on each other kept once.
 */
function helperOutline(sk: Sk): { points: SkPoint[]; entities: SkEntity[]; twin: Map<Id, Id> } {
  const at = new Map<string, Id>();
  const canon = new Map<Id, Id>();
  for (const p of sk.points) {
    const k = `${p.x.toFixed(5)},${p.y.toFixed(5)}`;
    if (!at.has(k)) at.set(k, p.id);
    canon.set(p.id, at.get(k)!);
  }
  const c = (id: Id): Id => canon.get(id) ?? id;
  const entities: SkEntity[] = [];
  const seen = new Map<string, Id>();
  const twin = new Map<Id, Id>();
  for (const e0 of sk.entities) {
    if (!e0.construction && !e0.refOnly) continue;
    const e = { ...e0, construction: false, refOnly: false };
    let next: SkEntity;
    let key: string;
    if (e.type === 'line') {
      next = { ...e, a: c(e.a), b: c(e.b) };
      key = `l:${[c(e.a), c(e.b)].sort().join(':')}`;
    } else if (e.type === 'arc') {
      next = { ...e, c: c(e.c), a: c(e.a), b: c(e.b) };
      key = `a:${c(e.c)}:${c(e.a)}:${c(e.b)}`;
    } else if (e.type === 'spline') {
      next = { ...e, pts: e.pts.map(c) };
      key = `s:${e.id}`;
    } else {
      next = { ...e, c: c(e.c) };
      key = `${e.type}:${c(e.c)}:${e.type === 'circle' ? e.r.toFixed(5) : e.id}`;
    }
    const first = seen.get(key);
    if (first) {
      twin.set(e.id, first);
      continue;
    }
    seen.set(key, e.id);
    entities.push(next);
  }
  return { points: sk.points, entities, twin };
}

export interface OffsetOptions {
  /**
   * Select chain: offset the whole outline each picked piece belongs to, and
   * keep a closed outline closed. Off: offset only the pieces that were picked.
   */
  chain?: boolean;
  /** Offset toward this spot (the side that was clicked). A negative distance then goes the other way. */
  toward?: P2;
}

const distToSegs = (p: P2, segs: Seg[]): number => {
  let best = Infinity;
  for (const s of segs) {
    const pts = segPoints(s);
    if (s.type === 'circle' || s.type === 'ellipse') pts.push(pts[0]);
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i];
      const dx = pts[i + 1][0] - ax;
      const dy = pts[i + 1][1] - ay;
      const l2 = dx * dx + dy * dy;
      const t = l2 ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / l2)) : 0;
      best = Math.min(best, Math.hypot(p[0] - ax - dx * t, p[1] - ay - dy * t));
    }
  }
  return best;
};

/**
 * Offset Entities: copy what is picked `d` mm sideways. With Select chain
 * (the default) the whole chain or closed outline around each picked piece
 * is offset as one; without it only the picked pieces are. The copy goes
 * toward the clicked side when one is given; otherwise outward from a closed
 * outline (negative = inward).
 */
export function offsetEntities(sk: Sk, ids: Id[], d: number, opts: OffsetOptions = {}): Sk {
  const chain = opts.chain !== false;
  const loops: Loop[] = [];
  const done = new Set<Id>();
  if (chain) {
    const prof = sketchProfiles(sk.points, sk.entities);
    for (const loop of [...prof.regions.flatMap((r) => [r.outer, ...r.holes]), ...prof.open]) {
      if (!loop.segs.some((s) => ids.includes(s.id))) continue;
      loops.push(loop);
      loop.segs.forEach((s) => done.add(s.id));
    }
  }
  if (chain && ids.some((id) => !done.has(id))) {
    // Reference edges of the part and construction lines are in no profile, but they chain up the same
    // way. They come from the model one by one, so ends that sit on the same spot count as joined.
    const helpers = helperOutline(sk);
    const prof = sketchProfiles(helpers.points, helpers.entities);
    for (const loop of [...prof.regions.flatMap((r) => [r.outer, ...r.holes]), ...prof.open]) {
      if (!loop.segs.some((s) => ids.includes(s.id) && !done.has(s.id))) continue;
      loops.push(loop);
      loop.segs.forEach((s) => done.add(s.id));
    }
    // A picked edge with a twin lying on it that was already offset needs no second copy.
    for (const id of ids) if (!done.has(id) && helpers.twin.has(id) && done.has(helpers.twin.get(id)!)) done.add(id);
  }
  // Pieces on their own: everything picked without Select chain.
  for (const id of ids) {
    if (done.has(id)) continue;
    const e = sk.entities.find((x) => x.id === id);
    if (!e) continue;
    const prof = sketchProfiles(sk.points, [{ ...e, construction: false, refOnly: false }]);
    loops.push(...prof.regions.flatMap((r) => [r.outer, ...r.holes]), ...prof.open);
  }
  let out = sk;
  for (const loop of loops) {
    // Outward is to the right of a counter-clockwise loop.
    const ccw = !loop.closed || polygonArea(loopPoints(loop)) > 0;
    let off = offsetLoop(loop, ccw ? -d : d);
    if (opts.toward) {
      // Try both sides and keep the one nearer the click (the far one when reversed).
      const m = Math.abs(d);
      const left = offsetLoop(loop, m);
      const right = offsetLoop(loop, -m);
      const dl = left ? distToSegs(opts.toward, left.segs) : Infinity;
      const dr = right ? distToSegs(opts.toward, right.segs) : Infinity;
      const near = dl <= dr ? left : right;
      const far = dl <= dr ? right : left;
      off = d >= 0 ? near : far;
    }
    if (off) out = segsToSketch(out, off.segs, loop.closed);
  }
  return out;
}

/** Relations that touch an entity or any of its points (shown as the little green boxes). */
export function relationsOf(sk: Sk, id: Id): SkRelation[] {
  const e = sk.entities.find((x) => x.id === id);
  const ids = new Set<Id>([id, ...(e ? entityPoints(e) : [])]);
  return sk.relations.filter((r) => r.items.some((i) => ids.has(i)));
}
