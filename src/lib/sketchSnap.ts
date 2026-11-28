// Snapping while sketching on a face, like SketchUp's inference: the cursor
// jumps to corners, points and midpoints, to where lines cross, onto edges and
// lines, and into line with existing points (shown with a dotted guide). When
// nothing is close, it falls back to the grid. Everything is in face (u, v) mm.

import type { ProfilePoint, SketchShape } from './model';
import { repeatShape, type Repeat } from './pattern';
import { sampleProfile, shapeToProfile, type P2 } from './profile';

export type PointKind = 'corner' | 'intersection' | 'endpoint' | 'center' | 'midpoint';
export type SnapKind = PointKind | 'edge' | 'line' | 'align' | 'grid';

export interface SnapPoint {
  p: P2;
  kind: PointKind;
}

export interface Segment {
  a: P2;
  b: P2;
  /** A face edge, a line of a sketch (or arc, split into short pieces). */
  kind: 'face' | 'sketch';
  /** Arc pieces are only for snapping onto; they make no midpoints or crossings. */
  piece?: boolean;
}

/** Everything on a face the cursor can snap to. */
export interface SnapScene {
  points: SnapPoint[];
  segments: Segment[];
}

export interface SnapResult {
  p: P2;
  kind: SnapKind;
  /** Dotted guides to draw, from an existing point to the snapped point. */
  guides: { from: P2; to: P2 }[];
}

export const SNAP_LABELS: Record<SnapKind, string> = {
  corner: 'Corner',
  intersection: 'Intersection',
  endpoint: 'Point',
  center: 'Center',
  midpoint: 'Midpoint',
  edge: 'On edge',
  line: 'On line',
  align: 'In line',
  grid: '',
};

const EPS = 1e-6;
/** Skip the crossing search above this many straight lines; it is quadratic. */
const MAX_CROSSING_LINES = 400;

const mid = (a: P2, b: P2): P2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const same = (a: P2, b: P2) => Math.abs(a[0] - b[0]) < EPS && Math.abs(a[1] - b[1]) < EPS;

/**
 * The scene for a face of the given size: its corners and edges, every
 * finished shape already on it (with copies), and the points of an outline
 * being drawn.
 */
export function snapScene(
  faceSize: [number, number],
  shapes: { shape: SketchShape; repeat?: Repeat }[],
  draft: ProfilePoint[] = [],
): SnapScene {
  const [fu, fv] = faceSize;
  const corners: P2[] = [
    [0, 0],
    [fu, 0],
    [fu, fv],
    [0, fv],
  ];
  const points: SnapPoint[] = corners.map((p) => ({ p, kind: 'corner' }));
  const segments: Segment[] = [];
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    segments.push({ a, b, kind: 'face' });
    points.push({ p: mid(a, b), kind: 'midpoint' });
  }
  for (const { shape, repeat } of shapes) {
    for (const copy of repeatShape(shape, repeat)) addOutline(points, segments, copy);
  }
  if (draft.length) addPoints(points, segments, draft, false);
  addCrossings(points, segments);
  return { points, segments };
}

function addOutline(points: SnapPoint[], segments: Segment[], shape: SketchShape) {
  if (shape.kind === 'circle') {
    const r = shape.d / 2;
    points.push({ p: [shape.u, shape.v], kind: 'center' });
    for (const [du, dv] of [
      [r, 0],
      [-r, 0],
      [0, r],
      [0, -r],
    ]) {
      points.push({ p: [shape.u + du, shape.v + dv], kind: 'endpoint' });
    }
    for (const seg of pieces(shapeToProfile(shape), true)) segments.push(seg);
    return;
  }
  addPoints(points, segments, shapeToProfile(shape), true);
}

/** Corners of an outline as points, its straight sides as lines with midpoints, its arcs as pieces. */
function addPoints(points: SnapPoint[], segments: Segment[], outline: ProfilePoint[], closed: boolean) {
  for (const p of outline) points.push({ p: [p.u, p.v], kind: 'endpoint' });
  const n = closed ? outline.length : outline.length - 1;
  for (let i = 0; i < n; i++) {
    const p = outline[i];
    const q = outline[(i + 1) % outline.length];
    const a: P2 = [p.u, p.v];
    const b: P2 = [q.u, q.v];
    if (same(a, b)) continue;
    if (p.bulge) {
      for (const seg of pieces([p, { u: q.u, v: q.v }], false)) segments.push(seg);
    } else {
      segments.push({ a, b, kind: 'sketch' });
      points.push({ p: mid(a, b), kind: 'midpoint' });
    }
  }
}

function pieces(outline: ProfilePoint[], closed: boolean): Segment[] {
  const pts = sampleProfile(outline, closed, 16);
  const out: Segment[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    if (!same(pts[i], pts[i + 1])) out.push({ a: pts[i], b: pts[i + 1], kind: 'sketch', piece: true });
  }
  return out;
}

/** Where straight lines cross each other or the face edges, away from their ends. */
function addCrossings(points: SnapPoint[], segments: Segment[]) {
  const lines = segments.filter((s) => !s.piece);
  if (lines.length > MAX_CROSSING_LINES) return;
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      if (lines[i].kind === 'face' && lines[j].kind === 'face') continue;
      const x = crossing(lines[i], lines[j]);
      if (x && !points.some((p) => same(p.p, x))) points.push({ p: x, kind: 'intersection' });
    }
  }
}

/** The point where two segments cross, strictly inside both; null if they do not. */
export function crossing(s: Segment, t: Segment): P2 | null {
  const r: P2 = [s.b[0] - s.a[0], s.b[1] - s.a[1]];
  const q: P2 = [t.b[0] - t.a[0], t.b[1] - t.a[1]];
  const den = r[0] * q[1] - r[1] * q[0];
  if (Math.abs(den) < EPS) return null;
  const d: P2 = [t.a[0] - s.a[0], t.a[1] - s.a[1]];
  const u = (d[0] * q[1] - d[1] * q[0]) / den;
  const v = (d[0] * r[1] - d[1] * r[0]) / den;
  const inside = (x: number) => x > 1e-4 && x < 1 - 1e-4;
  if (!inside(u) || !inside(v)) return null;
  return [s.a[0] + u * r[0], s.a[1] + u * r[1]];
}

/** Closest point on a segment to p, and how far away it is. */
function nearestOnSegment(p: P2, s: Segment): { q: P2; dist: number } {
  const dx = s.b[0] - s.a[0];
  const dy = s.b[1] - s.a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - s.a[0]) * dx + (p[1] - s.a[1]) * dy) / len2));
  const q: P2 = [s.a[0] + t * dx, s.a[1] + t * dy];
  return { q, dist: Math.hypot(p[0] - q[0], p[1] - q[1]) };
}

const RANK: Record<PointKind, number> = { corner: 0, intersection: 1, endpoint: 2, center: 3, midpoint: 4 };

/**
 * Snap a raw cursor position. `tol` is how close (mm) something has to be to
 * grab the cursor, best derived from a few screen pixels. Order: a point, then
 * onto an edge or line (the free direction still lines up with other points or
 * the grid), then into line with a point, then the grid of `grid` mm.
 */
export function snapSketchPoint(raw: P2, scene: SnapScene, tol: number, grid: number): SnapResult {
  // 1. A point nearby: the closest wins, corners before midpoints on a tie.
  let best: { pt: SnapPoint; d: number } | null = null;
  for (const pt of scene.points) {
    const d = Math.hypot(raw[0] - pt.p[0], raw[1] - pt.p[1]);
    if (d > tol) continue;
    if (!best || d < best.d - EPS || (Math.abs(d - best.d) <= EPS && RANK[pt.kind] < RANK[best.pt.kind])) best = { pt, d };
  }
  if (best) return { p: [...best.pt.p], kind: best.pt.kind, guides: [] };

  // 2. Onto the nearest edge or line.
  let edge: { s: Segment; q: P2; d: number } | null = null;
  for (const s of scene.segments) {
    const { q, dist } = nearestOnSegment(raw, s);
    if (dist <= tol && (!edge || dist < edge.d)) edge = { s, q, d: dist };
  }
  const onGrid = (n: number) => (grid > 0 ? Math.round(n / grid) * grid : n);
  const guides: SnapResult['guides'] = [];
  const p: P2 = [raw[0], raw[1]];
  const fixed = [false, false];
  let kind: SnapKind = 'grid';
  if (edge) {
    const vertical = Math.abs(edge.s.a[0] - edge.s.b[0]) < EPS;
    const horizontal = Math.abs(edge.s.a[1] - edge.s.b[1]) < EPS;
    kind = edge.s.kind === 'face' ? 'edge' : 'line';
    if (vertical) {
      p[0] = edge.q[0];
      fixed[0] = true;
    } else if (horizontal) {
      p[1] = edge.q[1];
      fixed[1] = true;
    } else {
      // A slanted line: stay exactly on it.
      return { p: edge.q, kind, guides };
    }
  }

  // 3. In line with an existing point along each free axis, else the grid.
  for (const axis of [0, 1] as const) {
    if (fixed[axis]) continue;
    let near: { pt: SnapPoint; d: number } | null = null;
    for (const pt of scene.points) {
      const d = Math.abs(raw[axis] - pt.p[axis]);
      if (d <= tol && (!near || d < near.d - EPS || (Math.abs(d - near.d) <= EPS && RANK[pt.kind] < RANK[near.pt.kind]))) near = { pt, d };
    }
    if (near) {
      p[axis] = near.pt.p[axis];
      guides.push({ from: near.pt.p, to: p });
      if (kind === 'grid') kind = 'align';
    } else {
      p[axis] = onGrid(raw[axis]);
    }
  }
  // Keep the edge's own end from drawing a guide onto itself.
  for (const g of guides) g.to = [p[0], p[1]];
  return { p, kind, guides: guides.filter((g) => !same(g.from, g.to)) };
}
