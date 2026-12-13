// Sketch Fillet, Sketch Chamfer and Polygon, the way the SolidWorks sketch
// tools make them: a fillet trims the two lines back and puts a tangent arc
// with a radius dimension in the corner; a polygon is equal sides around a
// construction circle.

import { newId, type Id, type SkEntity, type SketchFeature, type SkPoint } from '../doc';
import { addCircle, addDim, addLine, addRelation, entityPoints, ORIGIN, type PtIn } from './edit';

type Sk = SketchFeature;
type Line = Extract<SkEntity, { type: 'line' }>;

interface Corner {
  l1: Line;
  l2: Line;
  /** The corner, and unit directions from it along each line. */
  v: SkPoint;
  u1: [number, number];
  u2: [number, number];
  len1: number;
  len2: number;
  /** Angle between the lines at the corner, radians. */
  angle: number;
}

/** The two lines that meet at a point, if it is a plain corner (nothing else ends there). */
export function cornerAt(sk: Sk, pid: Id): Corner | null {
  const lines = sk.entities.filter((e): e is Line => e.type === 'line' && (e.a === pid || e.b === pid));
  const others = sk.entities.filter((e) => e.type !== 'line' && entityPoints(e).includes(pid));
  if (lines.length !== 2 || others.length) return null;
  const P = (id: Id) => sk.points.find((p) => p.id === id)!;
  const v = P(pid);
  const dir = (l: Line): [[number, number], number] => {
    const o = P(l.a === pid ? l.b : l.a);
    const d = Math.hypot(o.x - v.x, o.y - v.y);
    return [[(o.x - v.x) / (d || 1), (o.y - v.y) / (d || 1)], d];
  };
  const [u1, len1] = dir(lines[0]);
  const [u2, len2] = dir(lines[1]);
  const cos = Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1]));
  if (Math.abs(cos) > 0.99999) return null;
  return { l1: lines[0], l2: lines[1], v, u1, u2, len1, len2, angle: Math.acos(cos) };
}

/**
 * Pull the two lines back from the corner to new end points t1 and t2. The
 * corner point stays behind as the "virtual sharp" when dimensions or
 * relations use it, so sizes measured to the corner keep working.
 */
function openCorner(sk: Sk, c: Corner, back1: number, back2: number): { sk: Sk; p1: Id; p2: Id } {
  const pid = c.v.id;
  const p1 = newId('k');
  const p2 = newId('k');
  const points: SkPoint[] = [...sk.points, { id: p1, x: c.v.x + c.u1[0] * back1, y: c.v.y + c.u1[1] * back1 }, { id: p2, x: c.v.x + c.u2[0] * back2, y: c.v.y + c.u2[1] * back2 }];
  // A length dimension on either line becomes a distance to the virtual sharp.
  const dims = sk.dims.map((d) => {
    if (d.type !== 'distance' || d.items.length !== 1) return d;
    const l = d.items[0] === c.l1.id ? c.l1 : d.items[0] === c.l2.id ? c.l2 : null;
    return l ? { ...d, items: [l.a, l.b] } : d;
  });
  const entities = sk.entities.map((e): SkEntity => {
    if (e.id === c.l1.id) return { ...c.l1, ...(c.l1.a === pid ? { a: p1 } : { b: p1 }) };
    if (e.id === c.l2.id) return { ...c.l2, ...(c.l2.a === pid ? { a: p2 } : { b: p2 }) };
    return e;
  });
  let next: Sk = { ...sk, points, entities, dims };
  const needed = pid === ORIGIN || c.v.fixed || dims.some((d) => d.items.includes(pid)) || sk.relations.some((r) => r.items.includes(pid));
  if (needed) {
    next = addRelation(next, 'coincident', [pid, c.l1.id]);
    next = addRelation(next, 'coincident', [pid, c.l2.id]);
  } else next = { ...next, points: next.points.filter((p) => p.id !== pid) };
  return { sk: next, p1, p2 };
}

/** Sketch Fillet: round the corner at a point with a tangent arc of radius r. Null when it does not fit. */
export function filletCorner(sk: Sk, pid: Id, r: number): Sk | null {
  const c = cornerAt(sk, pid);
  if (!c || !(r > 0)) return null;
  const back = r / Math.tan(c.angle / 2);
  if (back >= Math.min(c.len1, c.len2) - 1e-9) return null;
  const bl = Math.hypot(c.u1[0] + c.u2[0], c.u1[1] + c.u2[1]);
  const k = r / Math.sin(c.angle / 2) / bl;
  const centre = { x: c.v.x + (c.u1[0] + c.u2[0]) * k, y: c.v.y + (c.u1[1] + c.u2[1]) * k };
  const open = openCorner(sk, c, back, back);
  let next = open.sk;
  const P = (id: Id) => next.points.find((p) => p.id === id)!;
  const t1 = P(open.p1);
  const t2 = P(open.p2);
  // Arcs run counter-clockwise from a to b.
  const ccw = (t1.x - centre.x) * (t2.y - centre.y) - (t1.y - centre.y) * (t2.x - centre.x) > 0;
  const pc = newId('k');
  const arc = newId('e');
  next = { ...next, points: [...next.points, { id: pc, ...centre }], entities: [...next.entities, { type: 'arc', id: arc, c: pc, a: ccw ? open.p1 : open.p2, b: ccw ? open.p2 : open.p1 }] };
  next = addRelation(next, 'tangent', [c.l1.id, arc]);
  next = addRelation(next, 'tangent', [c.l2.id, arc]);
  [next] = addDim(next, 'radius', [arc], r);
  return next;
}

/** Sketch Chamfer: cut the corner off with a straight line, `d` back along each side. */
export function chamferCorner(sk: Sk, pid: Id, d: number): Sk | null {
  const c = cornerAt(sk, pid);
  if (!c || !(d > 0) || d >= Math.min(c.len1, c.len2) - 1e-9) return null;
  const open = openCorner(sk, c, d, d);
  const P = (id: Id) => open.sk.points.find((p) => p.id === id)!;
  const a = P(open.p1);
  const b = P(open.p2);
  const [next] = addLine(open.sk, { x: a.x, y: a.y, id: a.id }, { x: b.x, y: b.y, id: b.id }, { infer: false });
  return next;
}

/**
 * Polygon: `sides` equal sides around a construction circle. `centre` and
 * `vertex` are the two clicks. With 'inscribed' the circle sits inside,
 * touching the middle of each side (the SolidWorks default); with
 * 'circumscribed' it passes through the corners.
 */
export function addPolygon(sk0: Sk, centre: PtIn, vertex: PtIn, sides: number, mode: 'inscribed' | 'circumscribed' = 'inscribed'): [Sk, Id[]] | null {
  const n = Math.max(3, Math.min(40, Math.round(sides)));
  const R = Math.hypot(vertex.x - centre.x, vertex.y - centre.y);
  if (R < 1e-6) return null;
  const a0 = Math.atan2(vertex.y - centre.y, vertex.x - centre.x);
  let sk = sk0;
  const corner = (i: number) => ({ x: centre.x + R * Math.cos(a0 + (2 * Math.PI * i) / n), y: centre.y + R * Math.sin(a0 + (2 * Math.PI * i) / n) });
  const lines: Id[] = [];
  const pts: Id[] = [];
  let prev: Id | undefined = vertex.id;
  for (let i = 0; i < n; i++) {
    let id: Id;
    [sk, id] = addLine(sk, { ...corner(i), id: prev }, { ...corner(i + 1), id: i === n - 1 ? pts[0] : undefined }, { infer: false });
    const l = sk.entities.find((e) => e.id === id) as Line;
    if (i === 0) pts.push(l.a);
    if (i < n - 1) pts.push(l.b);
    prev = l.b;
    lines.push(id);
  }
  let circle: Id;
  [sk, circle] = addCircle(sk, { x: centre.x, y: centre.y, id: centre.id }, mode === 'inscribed' ? R * Math.cos(Math.PI / n) : R, { construction: true });
  for (let i = 0; i + 1 < n; i++) sk = addRelation(sk, 'equal', [lines[i], lines[i + 1]]);
  if (mode === 'inscribed') for (const l of lines) sk = addRelation(sk, 'tangent', [l, circle]);
  else for (const p of pts) sk = addRelation(sk, 'coincident', [p, circle]);
  return [sk, [...lines, circle]];
}
