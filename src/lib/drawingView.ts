// Turns a part or assembly into the flat line work of a drawing view, using
// the CAD kernel's hidden-line removal.

import { instances, type GetBuilt } from './assembly';
import type { BuiltPart } from './build';
import { findDoc, type DrawingView, type Id, type Project, type ViewOrient } from './doc';
import { posedShape } from './interference';
import { kernel } from './kernel';
import { flatPattern } from './sheetmetal';
import { cross, dot, normalize, qFromUnitVectors, scale, sub, type Vec3 } from './quat';

export interface Camera {
  /** Right on the paper. */
  x: Vec3;
  /** Up on the paper. */
  y: Vec3;
  /** From the model toward the viewer. */
  dir: Vec3;
}

const cam = (dir: Vec3, x: Vec3): Camera => {
  const d = normalize(dir);
  const xx = normalize(x);
  const y = cross(d, xx);
  return { dir: d, x: xx, y: [y[0] + 0, y[1] + 0, y[2] + 0] };
};

export const CAMERAS: Record<ViewOrient, Camera> = {
  front: cam([0, 0, 1], [1, 0, 0]),
  back: cam([0, 0, -1], [-1, 0, 0]),
  top: cam([0, 1, 0], [1, 0, 0]),
  bottom: cam([0, -1, 0], [1, 0, 0]),
  right: cam([1, 0, 0], [0, 0, -1]),
  left: cam([-1, 0, 0], [0, 0, 1]),
  iso: cam([1, 1, 1], [1, 0, -1]),
  dimetric: cam([1, 0.6, 2], [2, 0, -1]),
  trimetric: cam([1.4, 0.9, 2], [2, 0, -1.4]),
  flat: cam([0, 0, 1], [1, 0, 0]),
};

export const viewCamera = (v: Pick<DrawingView, 'orient' | 'cam'>): Camera => v.cam ?? CAMERAS[v.orient];

/** The camera of a view projected off a parent view, toward one side of it. */
export function projectedCamera(parent: Camera, side: 'left' | 'right' | 'up' | 'down', projection: 'third' | 'first'): Camera {
  // Third angle: the view on the right shows the right side. First angle: it shows the left side.
  const s = projection === 'third' ? 1 : -1;
  // "+ 0" turns -0 into 0 so cameras compare equal.
  const m = (v: Vec3, k: number): Vec3 => [v[0] * k + 0, v[1] * k + 0, v[2] * k + 0];
  switch (side) {
    case 'right':
      return { dir: m(parent.x, s), x: m(parent.dir, -s), y: parent.y };
    case 'left':
      return { dir: m(parent.x, -s), x: m(parent.dir, s), y: parent.y };
    case 'up':
      return { dir: m(parent.y, s), x: parent.x, y: m(parent.dir, -s) };
    default:
      return { dir: m(parent.y, -s), x: parent.x, y: m(parent.dir, s) };
  }
}

export type P2 = [number, number];

export interface Projected {
  /** Polylines, x y x y ..., in model mm on the paper plane. */
  visible: number[][];
  hidden: number[][];
  /** Round edges seen straight on (for diameters and centre marks). */
  circles: { c: P2; r: number; full: boolean }[];
  /** Ends of straight edges, for dimensions to snap to. */
  points: P2[];
  /** Section views: triangles of the cut faces, for the hatching. */
  hatch: number[][];
  /** Sheet metal flat patterns: bend lines (centrelines) with their notes. */
  bends?: { a: P2; b: P2; text: string }[];
  /** Where each part sits in the view, for balloons. */
  parts: { docId: Id; configId?: Id; c: P2 }[];
  bbox: { min: P2; max: P2 } | null;
}

export const project2 = (c: Camera, p: Vec3): P2 => [dot(p, c.x), dot(p, c.y)];

interface KEdge {
  geomType: string;
  startPoint: { x: number; y: number };
  endPoint: { x: number; y: number };
  pointAt(t: number): { x: number; y: number };
  delete?: () => void;
}

function circle3(a: P2, b: P2, c: P2): { c: P2; r: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a[0] ** 2 + a[1] ** 2;
  const b2 = b[0] ** 2 + b[1] ** 2;
  const c2 = c[0] ** 2 + c[1] ** 2;
  const x = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const y = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  return { c: [x, y], r: Math.hypot(a[0] - x, a[1] - y) };
}

/** Hidden-line projection of a solid (or compound) seen by a camera. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function projectShape(shape: any, c: Camera, withHidden = true): Projected {
  const k = kernel();
  // The eye sits far out along the line of sight (it has no sideways offset, so paper coordinates start at the model origin).
  const camera = new k.ProjectionCamera(scale(c.dir, 1e5), c.dir, c.x);
  const out: Projected = { visible: [], hidden: [], circles: [], points: [], hatch: [], parts: [], bbox: null };
  const r = k.makeProjectedEdges(shape, camera, withHidden) as unknown as { visible: KEdge[]; hidden: KEdge[] };
  const addPoint = (p: P2) => {
    if (!out.points.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) < 1e-4)) out.points.push(p);
  };
  const sample = (e: KEdge, visible: boolean): number[] => {
    const a: P2 = [e.startPoint.x, e.startPoint.y];
    const b: P2 = [e.endPoint.x, e.endPoint.y];
    if (e.geomType === 'LINE') {
      if (visible) {
        addPoint(a);
        addPoint(b);
      }
      return [a[0], a[1], b[0], b[1]];
    }
    const pts: number[] = [];
    const n = 32;
    for (let i = 0; i <= n; i++) {
      const p = e.pointAt(i / n);
      pts.push(p.x, p.y);
    }
    if (e.geomType === 'CIRCLE' && visible) {
      const q = (i: number): P2 => [pts[i * 2], pts[i * 2 + 1]];
      const circ = circle3(q(0), q(11), q(22));
      if (circ) {
        const full = Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
        const same = out.circles.find((o) => Math.hypot(o.c[0] - circ.c[0], o.c[1] - circ.c[1]) < 1e-4 && Math.abs(o.r - circ.r) < 1e-4);
        if (same) same.full = same.full || full;
        else out.circles.push({ ...circ, full });
      }
    }
    return pts;
  };
  for (const e of r.visible) {
    try {
      out.visible.push(sample(e, true));
    } catch {
      // a degenerate edge: skip it
    }
    e.delete?.();
  }
  for (const e of r.hidden) {
    try {
      out.hidden.push(sample(e, false));
    } catch {
      // skip
    }
    e.delete?.();
  }
  // Two half circles of the same hole make a full one.
  for (const o of out.circles) if (!o.full) o.full = out.visible.filter((l) => l.length > 4 && Math.abs(Math.hypot(l[0] - o.c[0], l[1] - o.c[1]) - o.r) < 1e-3 && Math.abs(Math.hypot(l[l.length - 2] - o.c[0], l[l.length - 1] - o.c[1]) - o.r) < 1e-3).length >= 2;
  let min: P2 | null = null;
  let max: P2 | null = null;
  for (const l of out.visible)
    for (let i = 0; i < l.length; i += 2) {
      min = min ? [Math.min(min[0], l[i]), Math.min(min[1], l[i + 1])] : [l[i], l[i + 1]];
      max = max ? [Math.max(max[0], l[i]), Math.max(max[1], l[i + 1])] : [l[i], l[i + 1]];
    }
  out.bbox = min && max ? { min, max } : null;
  return out;
}

// ---------------------------------------------------------------- views of documents

const builtIds = new WeakMap<BuiltPart, number>();
let nextBuiltId = 1;
const idOf = (b: BuiltPart): number => {
  let i = builtIds.get(b);
  if (!i) {
    i = nextBuiltId++;
    builtIds.set(b, i);
  }
  return i;
};

const cache = new Map<string, Projected>();
const MAX_CACHE = 80;

const EMPTY: Projected = { visible: [], hidden: [], circles: [], points: [], hatch: [], parts: [], bbox: null };

/** A section cut: the plane through `a`-`b` (view coordinates of the parent) along the parent's line of sight. */
export interface SectionCut {
  parent: Camera;
  a: P2;
  b: P2;
}

const flatCache = new WeakMap<object, Map<string, Projected>>();

/** A flat pattern view: the blank laid flat, its outline, and its bend lines with UP/DOWN notes. */
function flatView(built: BuiltPart, c: Camera): Projected {
  const key = JSON.stringify(c);
  let per = flatCache.get(built);
  if (!per) flatCache.set(built, (per = new Map()));
  const hit = per.get(key);
  if (hit) return hit;
  const fp = flatPattern(built.sheet!);
  if (!fp.shape) return EMPTY;
  const out = { ...projectShape(fp.shape, c, true) };
  const top = Math.abs(c.dir[2]) > 0.999;
  out.bends = top
    ? fp.bendLines.map((b) => ({
        a: project2(c, [b.a[0], b.a[1], 0]),
        b: project2(c, [b.b[0], b.b[1], 0]),
        text: `${b.up ? 'UP' : 'DOWN'} ${Math.round(b.angle * 100) / 100}° R ${Math.round(b.radius * 100) / 100}`,
      }))
    : [];
  if (top && fp.forms.length) {
    // Forming tools: the outline of each tool and a centre mark.
    const extra: number[][] = [];
    for (const f of fp.forms) {
      extra.push([...f.outline, f.outline[0]].flatMap((q) => project2(c, [q[0], q[1], 0])));
      const [cx, cy] = f.centre;
      extra.push([...project2(c, [cx - 2, cy, 0]), ...project2(c, [cx + 2, cy, 0])], [...project2(c, [cx, cy - 2, 0]), ...project2(c, [cx, cy + 2, 0])]);
    }
    out.visible = [...out.visible, ...extra];
  }
  const bb = fp.shape.boundingBox.bounds;
  out.parts = [{ docId: '', c: project2(c, [(bb[0][0] + bb[1][0]) / 2, (bb[0][1] + bb[1][1]) / 2, 0]) }];
  per.set(key, out);
  return out;
}

/** The camera of a section view: looking at the cut from the left of the line a→b. */
export function sectionCamera(cut: SectionCut): Camera {
  const l = normalize([cut.b[0] - cut.a[0], cut.b[1] - cut.a[1], 0]);
  const line3: Vec3 = [cut.parent.x[0] * l[0] + cut.parent.y[0] * l[1], cut.parent.x[1] * l[0] + cut.parent.y[1] * l[1], cut.parent.x[2] * l[0] + cut.parent.y[2] * l[1]];
  const dir = cross(cut.parent.dir, line3); // left of the line, on the paper
  // A mostly upright line keeps the line upright; a flat one keeps it flat.
  if (Math.abs(l[1]) >= Math.abs(l[0])) return { dir, y: l[1] >= 0 ? line3 : scale(line3, -1), x: cross(l[1] >= 0 ? line3 : scale(line3, -1), dir) };
  const x = l[0] >= 0 ? line3 : scale(line3, -1);
  return { dir, x, y: cross(dir, x) };
}

/**
 * The line work of a view. Results are remembered until the model changes.
 * `cut` removes everything on the viewer's side of a section plane and hatches the cut faces.
 */
export function projectView(project: Project, view: Pick<DrawingView, 'model' | 'config' | 'orient' | 'cam' | 'exploded'>, getBuilt: GetBuilt, cut?: SectionCut): Projected {
  const doc = findDoc(project, view.model);
  if (!doc || doc.kind === 'drawing') return EMPTY;
  const c = cut ? sectionCamera(cut) : viewCamera(view);
  if (view.orient === 'flat' && doc.kind === 'part') {
    const built = getBuilt(doc, view.config);
    if (built?.sheet) return flatView(built, c);
  }
  const solids =
    doc.kind === 'part'
      ? [{ built: getBuilt(doc, view.config), pose: { pos: [0, 0, 0] as Vec3, quat: [0, 0, 0, 1] as [number, number, number, number] }, docId: doc.id, configId: view.config }]
      : instances(project, doc, view.exploded ? 1 : 0)
          .filter((i) => !i.hidden)
          .map((i) => ({ built: getBuilt(i.part, i.configId), pose: i.pose, docId: i.part.id, configId: i.configId }));
  const live = solids.filter((s): s is typeof s & { built: BuiltPart } => !!s.built?.shape);
  if (!live.length) return EMPTY;
  const key = JSON.stringify([c, cut ? [cut.a, cut.b] : 0, live.map((s) => [idOf(s.built), s.pose.pos.map((v) => Math.round(v * 1e4)), s.pose.quat.map((v) => Math.round(v * 1e6))])]);
  const hit = cache.get(key);
  if (hit) return hit;
  const k = kernel();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const made: any[] = [];
  let out: Projected;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let shapes: any[] = live.map((s) => {
      const p = posedShape(s.built, s.pose);
      made.push(p);
      return p;
    });
    const hatch: number[][] = [];
    if (cut) {
      const a3: Vec3 = [cut.parent.x[0] * cut.a[0] + cut.parent.y[0] * cut.a[1], cut.parent.x[1] * cut.a[0] + cut.parent.y[1] * cut.a[1], cut.parent.x[2] * cut.a[0] + cut.parent.y[2] * cut.a[1]];
      const n = c.dir;
      const L = 1e5;
      // A huge block on the viewer's side of the cut.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let block: any = k.makeBox([-L, -L, 0], [L, L, L]);
      const q = qFromUnitVectors([0, 0, 1], n);
      const sin = Math.hypot(q[0], q[1], q[2]);
      if (sin > 1e-9) block = block.rotate((2 * Math.atan2(sin, q[3]) * 180) / Math.PI, [0, 0, 0], [q[0] / sin, q[1] / sin, q[2] / sin]);
      block = block.translate(scale(n, dot(a3, n)));
      made.push(block);
      shapes = shapes.flatMap((s) => {
        try {
          const rest = s.cut(block);
          made.push(rest);
          const m = rest.mesh({ tolerance: 0.1, angularTolerance: 0.3 });
          for (let t = 0; t < m.triangles.length; t += 3) {
            const tri: number[] = [];
            let on = true;
            for (let j = 0; j < 3; j++) {
              const i = m.triangles[t + j] * 3;
              const p: Vec3 = [m.vertices[i], m.vertices[i + 1], m.vertices[i + 2]];
              if (Math.abs(dot(sub(p, a3), n)) > 1e-3) on = false;
              tri.push(...project2(c, p));
            }
            if (on) hatch.push(tri);
          }
          return m.triangles.length ? [rest] : [];
        } catch {
          return [];
        }
      });
    }
    if (!shapes.length) out = EMPTY;
    else {
      const shape = shapes.length === 1 ? shapes[0] : k.makeCompound(shapes);
      out = projectShape(shape, c, true);
      out.hatch = hatch;
    }
  } catch (err) {
    console.error('view projection failed', err);
    out = EMPTY;
  }
  for (const m of made) {
    try {
      m.delete?.();
    } catch {
      // already gone
    }
  }
  out = {
    ...out,
    parts: live.map((s) => {
      const b = s.built.bbox!;
      const mid: Vec3 = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
      const [x, y, z, w] = s.pose.quat;
      // rotate mid by the pose quaternion, then move
      const tx = 2 * (y * mid[2] - z * mid[1]);
      const ty = 2 * (z * mid[0] - x * mid[2]);
      const tz = 2 * (x * mid[1] - y * mid[0]);
      const world: Vec3 = [mid[0] + w * tx + (y * tz - z * ty) + s.pose.pos[0], mid[1] + w * ty + (z * tx - x * tz) + s.pose.pos[1], mid[2] + w * tz + (x * ty - y * tx) + s.pose.pos[2]];
      return { docId: s.docId, configId: s.configId, c: project2(c, world) };
    }),
  };
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value as string);
  cache.set(key, out);
  return out;
}
