// Lays a drawing sheet out as plain lines, circles and text (in sheet mm,
// y up), which the screen, the PDF and the DXF export all draw from.

import type { GetBuilt } from './assembly';
import { bomRows, type BomRow } from './bom';
import { findDoc, SHEET_SIZES, type Annotation, type BomTable, type DrawingDim, type DrawingDoc, type DrawingView, type Id, type Project, type Sheet } from './doc';
import { CAMERAS, project2, projectedCamera, sectionCamera, viewCamera, type Camera, type P2, type Projected, type SectionCut } from './drawingView';
import { to3 } from './frames';
import { dot } from './quat';
import { dimAnchors } from './sketch/dims';
import { formatLength, type UnitSystem } from './units';

export type Prim =
  | { t: 'line'; pts: number[]; w: number; dash?: number[] }
  | { t: 'text'; x: number; y: number; text: string; size: number; anchor?: 'start' | 'middle' | 'end'; rot?: number; bold?: boolean }
  | { t: 'circle'; cx: number; cy: number; r: number; w: number; dash?: number[] }
  | { t: 'fill'; pts: number[] };

export type Owner = { k: 'view'; id: Id } | { k: 'ddim'; viewId: Id; id: Id } | { k: 'annot'; id: Id } | { k: 'table'; id: Id };

export interface Group {
  owner?: Owner;
  prims: Prim[];
  /** Selection frame: x0 y0 x1 y1. */
  box?: [number, number, number, number];
}

export type Projector = (view: DrawingView, cut?: SectionCut) => Projected;

const THICK = 0.35;
const THIN = 0.18;
const TEXT = 3;

export const dimText = (mm: number, unit: UnitSystem): string => (unit === 'in' ? formatLength(mm, 'in') : String(Math.round(mm * 100) / 100));

export const scaleLabel = (s: number): string => (s >= 1 ? `${Math.round(s * 100) / 100}:1` : `1:${Math.round((1 / s) * 100) / 100}`);

export const STANDARD_SCALES = [10, 5, 2, 1, 0.5, 0.25, 0.2, 0.125, 0.1, 0.05, 0.04, 0.02, 0.01];

// ---------------------------------------------------------------- views

export const viewScale = (sheet: Sheet, v: DrawingView): number => v.scale ?? sheet.scale;

/** The camera a view really looks through (sections and details follow their parent). */
export function effectiveCamera(sheet: Sheet, v: DrawingView, depth = 0): Camera {
  const parent = v.parent ? sheet.views.find((x) => x.id === v.parent) : undefined;
  if (parent && depth < 8) {
    if (v.derived === 'section' && v.section) return sectionCamera({ parent: effectiveCamera(sheet, parent, depth + 1), a: v.section.a, b: v.section.b });
    if (v.derived === 'detail') return effectiveCamera(sheet, parent, depth + 1);
  }
  return viewCamera(v);
}

/** The line work of a view, in model mm. */
export function viewLines(sheet: Sheet, v: DrawingView, projector: Projector, depth = 0): Projected {
  const parent = v.parent ? sheet.views.find((x) => x.id === v.parent) : undefined;
  if (parent && depth < 8) {
    if (v.derived === 'section' && v.section) return projector(v, { parent: effectiveCamera(sheet, parent), a: v.section.a, b: v.section.b });
    if (v.derived === 'detail' && v.detail) return clipToCircle(viewLines(sheet, parent, projector, depth + 1), v.detail.c, v.detail.r);
  }
  return projector(v);
}

/** Keep only what lies inside a circle (detail views). The result is centred on the circle. */
export function clipToCircle(p: Projected, c: P2, r: number): Projected {
  const clip = (lines: number[][]): number[][] => {
    const out: number[][] = [];
    for (const l of lines) {
      let cur: number[] = [];
      for (let i = 0; i + 3 < l.length; i += 2) {
        const ax = l[i] - c[0];
        const ay = l[i + 1] - c[1];
        const bx = l[i + 2] - c[0];
        const by = l[i + 3] - c[1];
        const dx = bx - ax;
        const dy = by - ay;
        const A = dx * dx + dy * dy;
        const B = 2 * (ax * dx + ay * dy);
        const C = ax * ax + ay * ay - r * r;
        let t0 = 0;
        let t1 = 1;
        if (A < 1e-12) {
          if (C > 0) t1 = -1;
        } else {
          const disc = B * B - 4 * A * C;
          if (disc <= 0) t1 = -1;
          else {
            const s = Math.sqrt(disc);
            t0 = Math.max(0, (-B - s) / (2 * A));
            t1 = Math.min(1, (-B + s) / (2 * A));
          }
        }
        if (t1 <= t0) {
          if (cur.length) out.push(cur);
          cur = [];
          continue;
        }
        const p0 = [ax + dx * t0, ay + dy * t0];
        const p1 = [ax + dx * t1, ay + dy * t1];
        if (cur.length && t0 === 0) cur.push(p1[0], p1[1]);
        else {
          if (cur.length) out.push(cur);
          cur = [p0[0], p0[1], p1[0], p1[1]];
        }
        if (t1 < 1) {
          out.push(cur);
          cur = [];
        }
      }
      if (cur.length) out.push(cur);
    }
    return out;
  };
  const inside = (q: P2) => Math.hypot(q[0] - c[0], q[1] - c[1]) <= r;
  return {
    visible: clip(p.visible),
    hidden: clip(p.hidden),
    circles: p.circles.filter((o) => inside(o.c)).map((o) => ({ ...o, c: [o.c[0] - c[0], o.c[1] - c[1]] as P2 })),
    points: p.points.filter(inside).map((q) => [q[0] - c[0], q[1] - c[1]] as P2),
    hatch: [],
    parts: [],
    bbox: { min: [-r, -r], max: [r, r] },
  };
}

/** Middle of a view's geometry in model mm (what sits at the view's x, y on the sheet). */
export const viewCentre = (p: Projected): P2 => (p.bbox ? [(p.bbox.min[0] + p.bbox.max[0]) / 2, (p.bbox.min[1] + p.bbox.max[1]) / 2] : [0, 0]);

/** Model mm in a view to sheet mm. */
export function toSheet(sheet: Sheet, v: DrawingView, p: Projected, q: P2): P2 {
  const s = viewScale(sheet, v);
  const c = viewCentre(p);
  return [v.x + (q[0] - c[0]) * s, v.y + (q[1] - c[1]) * s];
}

export function fromSheet(sheet: Sheet, v: DrawingView, p: Projected, q: P2): P2 {
  const s = viewScale(sheet, v);
  const c = viewCentre(p);
  return [(q[0] - v.x) / s + c[0], (q[1] - v.y) / s + c[1]];
}

/** The rectangle a view covers on the sheet. */
export function viewBox(sheet: Sheet, v: DrawingView, p: Projected): [number, number, number, number] {
  const s = viewScale(sheet, v);
  const w = p.bbox ? (p.bbox.max[0] - p.bbox.min[0]) * s : 20;
  const h = p.bbox ? (p.bbox.max[1] - p.bbox.min[1]) * s : 20;
  return [v.x - w / 2 - 3, v.y - h / 2 - 3, v.x + w / 2 + 3, v.y + h / 2 + 3];
}

// ---------------------------------------------------------------- dimensions

const arrow = (tip: P2, dir: P2, size = 2.6): Prim => {
  const l = Math.hypot(dir[0], dir[1]) || 1;
  const d: P2 = [dir[0] / l, dir[1] / l];
  const n: P2 = [-d[1], d[0]];
  return { t: 'fill', pts: [tip[0], tip[1], tip[0] - d[0] * size + n[0] * size * 0.22, tip[1] - d[1] * size + n[1] * size * 0.22, tip[0] - d[0] * size - n[0] * size * 0.22, tip[1] - d[1] * size - n[1] * size * 0.22] };
};

export function dimValue(d: DrawingDim): number {
  const dx = d.b[0] - d.a[0];
  const dy = d.b[1] - d.a[1];
  if (d.kind === 'radius') return Math.hypot(dx, dy);
  if (d.kind === 'diameter') return Math.hypot(dx, dy) * 2;
  if (d.dir === 'h') return Math.abs(dx);
  if (d.dir === 'v') return Math.abs(dy);
  return Math.hypot(dx, dy);
}

/** Lines, arrows and text of one dimension. `A` and `B` are its points on the sheet. */
export function dimPrims(d: DrawingDim, A: P2, B: P2, unit: UnitSystem, viewS = 1): Prim[] {
  const out: Prim[] = [];
  const raw = d.text ?? dimText(dimValue(d), unit);
  const label = (t: string) => (d.ref ? `(${t})` : t);
  if (d.kind === 'radius' || d.kind === 'diameter') {
    const r = Math.hypot(B[0] - A[0], B[1] - A[1]);
    const dir: P2 = r > 1e-9 ? [(B[0] - A[0]) / r, (B[1] - A[1]) / r] : [0.7071, 0.7071];
    const E: P2 = [A[0] + dir[0] * r, A[1] + dir[1] * r];
    const T: P2 = [E[0] + dir[0] * Math.abs(d.off || 8), E[1] + dir[1] * Math.abs(d.off || 8)];
    const from: P2 = d.kind === 'diameter' ? [A[0] - dir[0] * r, A[1] - dir[1] * r] : A;
    const right = dir[0] >= 0;
    out.push({ t: 'line', pts: [from[0], from[1], T[0], T[1], T[0] + (right ? 3 : -3), T[1]], w: THIN });
    out.push(arrow(E, dir));
    if (d.kind === 'diameter') out.push(arrow(from, [-dir[0], -dir[1]]));
    out.push({ t: 'text', x: T[0] + (right ? 4 : -4), y: T[1] - TEXT * 0.35, text: label(d.text ?? `${d.kind === 'diameter' ? 'Ø' : 'R'}${raw}`), size: TEXT, anchor: right ? 'start' : 'end' });
    return out;
  }
  if (d.kind === 'ordinate') {
    const horizontal = d.dir === 'h';
    const end: P2 = horizontal ? [B[0], A[1] + d.off] : [A[0] + d.off, B[1]];
    const sgn = d.off >= 0 ? 1 : -1;
    out.push({ t: 'line', pts: horizontal ? [B[0], B[1] + sgn, end[0], end[1]] : [B[0] + sgn, B[1], end[0], end[1]], w: THIN });
    const value = horizontal ? Math.abs(d.b[0] - d.a[0]) : Math.abs(d.b[1] - d.a[1]);
    const text = label(d.text ?? dimText(value, unit));
    if (horizontal) out.push({ t: 'text', x: end[0] + TEXT * 0.35, y: end[1] + sgn * 1.2 - (sgn < 0 ? 0 : 0), text, size: TEXT, anchor: sgn > 0 ? 'start' : 'end', rot: 90 });
    else out.push({ t: 'text', x: end[0] + sgn * 1.2, y: end[1] - TEXT * 0.35, text, size: TEXT, anchor: sgn > 0 ? 'start' : 'end' });
    return out;
  }
  void viewS;
  let u: P2;
  let fa: P2;
  let fb: P2;
  if (d.dir === 'h') {
    const y = d.off >= 0 ? Math.max(A[1], B[1]) + d.off : Math.min(A[1], B[1]) + d.off;
    u = [1, 0];
    fa = [A[0], y];
    fb = [B[0], y];
  } else if (d.dir === 'v') {
    const x = d.off >= 0 ? Math.max(A[0], B[0]) + d.off : Math.min(A[0], B[0]) + d.off;
    u = [0, 1];
    fa = [x, A[1]];
    fb = [x, B[1]];
  } else {
    const l = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
    u = [(B[0] - A[0]) / l, (B[1] - A[1]) / l];
    const n: P2 = [-u[1], u[0]];
    fa = [A[0] + n[0] * d.off, A[1] + n[1] * d.off];
    fb = [B[0] + n[0] * d.off, B[1] + n[1] * d.off];
  }
  const ext = (P: P2, F: P2) => {
    const l = Math.hypot(F[0] - P[0], F[1] - P[1]);
    if (l < 1.2) return;
    const e: P2 = [(F[0] - P[0]) / l, (F[1] - P[1]) / l];
    out.push({ t: 'line', pts: [P[0] + e[0], P[1] + e[1], F[0] + e[0] * 1.5, F[1] + e[1] * 1.5], w: THIN });
  };
  ext(A, fa);
  ext(B, fb);
  const span = Math.hypot(fb[0] - fa[0], fb[1] - fa[1]);
  const dirAB: P2 = span > 1e-9 ? [(fb[0] - fa[0]) / span, (fb[1] - fa[1]) / span] : u;
  const text = label(raw);
  const textW = text.length * TEXT * 0.6;
  const inside = span > textW + 7;
  if (inside) {
    out.push({ t: 'line', pts: [fa[0], fa[1], fb[0], fb[1]], w: THIN });
    out.push(arrow(fa, [-dirAB[0], -dirAB[1]]), arrow(fb, dirAB));
  } else {
    out.push({ t: 'line', pts: [fa[0] - dirAB[0] * 5, fa[1] - dirAB[1] * 5, fb[0] + dirAB[0] * 5, fb[1] + dirAB[1] * 5], w: THIN });
    out.push(arrow(fa, dirAB), arrow(fb, [-dirAB[0], -dirAB[1]]));
  }
  // Text reads from the bottom or the right of the sheet.
  let ang = (Math.atan2(u[1], u[0]) * 180) / Math.PI;
  if (ang > 90 || ang <= -90) ang += 180;
  const rad = (ang * Math.PI) / 180;
  const up: P2 = [-Math.sin(rad), Math.cos(rad)];
  const mid: P2 = inside ? [(fa[0] + fb[0]) / 2, (fa[1] + fb[1]) / 2] : [fb[0] + dirAB[0] * (6 + textW / 2), fb[1] + dirAB[1] * (6 + textW / 2)];
  out.push({ t: 'text', x: mid[0] + up[0] * 0.9, y: mid[1] + up[1] * 0.9, text, size: TEXT, anchor: 'middle', rot: ang || undefined });
  return out;
}

/** Baseline dimensions for every distinct edge position, plus hole diameters: what Autodimension adds. */
export function autoDimensions(p: Projected, newId: () => Id, scale: number): DrawingDim[] {
  if (!p.bbox) return [];
  const out: DrawingDim[] = [];
  const uniq = (vals: number[]) => {
    const s = [...vals].sort((a, b) => a - b);
    return s.filter((v, i) => i === 0 || v - s[i - 1] > 1e-3);
  };
  const xs = uniq(p.points.map((q) => q[0]));
  const ys = uniq(p.points.map((q) => q[1]));
  const { min, max } = p.bbox;
  const pick = (vals: number[]): number[] => {
    // Always the overall size; inner steps while there is room.
    if (vals.length <= 7) return vals;
    return [vals[0], ...vals.slice(1, -1).filter((_, i) => i % Math.ceil(vals.length / 6) === 0), vals[vals.length - 1]];
  };
  const px = pick(xs);
  const py = pick(ys);
  for (let i = 1; i < px.length; i++) out.push({ id: newId(), kind: 'linear', a: [px[0], min[1]], b: [px[i], min[1]], dir: 'h', off: -(6 + 7 * i) });
  for (let i = 1; i < py.length; i++) out.push({ id: newId(), kind: 'linear', a: [min[0], py[0]], b: [min[0], py[i]], dir: 'v', off: -(6 + 7 * i) });
  void max;
  const seen: number[] = [];
  for (const c of p.circles) {
    if (!c.full || seen.some((r) => Math.abs(r - c.r) < 1e-3)) continue;
    seen.push(c.r);
    out.push({ id: newId(), kind: 'diameter', a: c.c, b: [c.c[0] + c.r * 0.7071, c.c[1] + c.r * 0.7071], dir: 'a', off: Math.max(8, 6 / scale ** 0) });
  }
  return out;
}

/** The part's own sketch and feature dimensions that lie flat in a view (Insert Model Items). */
export function modelDimensions(project: Project, v: DrawingView, cam: Camera, getBuilt: GetBuilt): DrawingDim[] {
  const part = findDoc(project, v.model);
  if (part?.kind !== 'part') return [];
  const built = getBuilt(part, v.config);
  if (!built) return [];
  const out: DrawingDim[] = [];
  let n = 0;
  const hidden = new Set(v.hiddenDims ?? []);
  const push = (key: string, d: Omit<DrawingDim, 'id' | 'model'>) => {
    if (!hidden.has(key)) out.push({ ...d, id: `model:${key}`, model: key });
  };
  for (const f of part.features) {
    if (f.suppressed) continue;
    if (f.type === 'sketch') {
      const placed = built.sketches[f.id];
      if (!placed || Math.abs(dot(placed.frame.n, cam.dir)) < 0.999) continue;
      const sk = placed.sketch;
      const P = (q: [number, number]): P2 => project2(cam, to3(placed.frame, q[0], q[1]));
      for (const d of sk.dims) {
        if (d.driven) continue;
        const key = `${d.name}@${f.name}`;
        if (d.type === 'radius' || d.type === 'diameter') {
          const e = sk.entities.find((x) => x.id === d.items[0]);
          if (!e || (e.type !== 'circle' && e.type !== 'arc')) continue;
          const c = sk.points.find((x) => x.id === e.c);
          if (!c) continue;
          const r = d.type === 'diameter' ? d.value / 2 : d.value;
          const cc = P([c.x, c.y]);
          const edge = P([c.x + r * 0.7071, c.y + r * 0.7071]);
          push(key, { kind: d.type, a: cc, b: edge, dir: 'a', off: 8 });
          continue;
        }
        if (d.type === 'angle') continue;
        const an = dimAnchors(sk.points, sk.entities, d);
        if (!an) continue;
        const a = P(an[0]);
        const b = P(an[1]);
        const dx = Math.abs(a[0] - b[0]);
        const dy = Math.abs(a[1] - b[1]);
        const dir = dy < 1e-6 ? 'h' : dx < 1e-6 ? 'v' : d.type === 'hdistance' || d.type === 'vdistance' ? (dx > dy ? 'h' : 'v') : 'a';
        n += 1;
        push(key, { kind: 'linear', a, b, dir, off: dir === 'a' ? 8 + 6 * (n % 3) : -(8 + 6 * (n % 4)) });
      }
    } else if (f.type === 'extrude' && f.end === 'blind') {
      const placed = built.sketches[f.sketchId];
      if (!placed || Math.abs(dot(placed.frame.n, cam.dir)) > 1e-3) continue;
      const p0 = placed.sketch.points.find((q) => q.id !== 'origin') ?? placed.sketch.points[0];
      if (!p0) continue;
      const base = to3(placed.frame, p0.x, p0.y);
      const sign = (f.op === 'cut' ? -1 : 1) * (f.flip ? -1 : 1);
      const tip: [number, number, number] = [base[0] + placed.frame.n[0] * f.depth * sign, base[1] + placed.frame.n[1] * f.depth * sign, base[2] + placed.frame.n[2] * f.depth * sign];
      const a = project2(cam, base);
      const b = project2(cam, tip);
      const dir = Math.abs(a[1] - b[1]) < 1e-6 ? 'h' : Math.abs(a[0] - b[0]) < 1e-6 ? 'v' : 'a';
      n += 1;
      push(`D1@${f.name}`, { kind: 'linear', a, b, dir, off: 8 + 6 * (n % 4) });
    }
  }
  return out;
}

// ---------------------------------------------------------------- tables, annotations, sheet furniture

export interface TableLayout {
  cols: { title: string; w: number; get: (r: BomRow) => string }[];
  rows: BomRow[];
  rowH: number;
  w: number;
  h: number;
}

export function tableLayout(project: Project, t: BomTable, getBuilt: GetBuilt, unit: UnitSystem): TableLayout {
  const doc = findDoc(project, t.model);
  const rows = doc && doc.kind !== 'drawing' ? bomRows(project, doc, getBuilt, t.mode) : [];
  const f = (v?: number) => (v === undefined ? '' : dimText(v, unit));
  // A weldment part gets SolidWorks' Weldment Cut List: description, length and the two end cut angles.
  if (t.cutList && rows.length && rows.every((r) => r.weld)) {
    const ang = (r: BomRow, v?: number) => (r.weld === 'member' ? `${v ?? 0}°` : '');
    const wc: TableLayout['cols'] = [
      { title: 'ITEM NO.', w: 16, get: (r) => String(r.item) },
      { title: 'QTY.', w: 12, get: (r) => String(r.qty) },
      { title: 'DESCRIPTION', w: 58, get: (r) => (r.weld === 'plate' ? `${r.description} ${f(r.thickness)} x ${f(r.width)}` : r.description) },
      { title: 'LENGTH', w: 22, get: (r) => f(r.length) },
      { title: 'ANGLE1', w: 16, get: (r) => ang(r, r.angle1) },
      { title: 'ANGLE2', w: 16, get: (r) => ang(r, r.angle2) },
      { title: 'MATERIAL', w: 30, get: (r) => r.material ?? '' },
    ];
    return { cols: wc, rows, rowH: 6, w: wc.reduce((s, c) => s + c.w, 0), h: 6 * (rows.length + 1) };
  }
  const cols: TableLayout['cols'] = [
    { title: 'ITEM NO.', w: 16, get: (r) => String(r.item) },
    { title: 'PART NAME', w: 46, get: (r) => (r.weld || (r.body && r.description) ? `${r.name}: ${r.description}` : r.name) },
  ];
  if (t.cutList)
    cols.push(
      { title: 'LENGTH', w: 20, get: (r) => f(r.length) },
      { title: 'WIDTH', w: 20, get: (r) => f(r.width) },
      { title: 'THICK', w: 16, get: (r) => f(r.thickness) },
      { title: 'MATERIAL', w: 34, get: (r) => (r.hardware ? 'Hardware' : (r.material ?? '')) },
    );
  else cols.push({ title: 'DESCRIPTION', w: 44, get: (r) => r.description });
  cols.push({ title: 'QTY.', w: 12, get: (r) => String(r.qty) });
  const rowH = 6;
  return { cols, rows, rowH, w: cols.reduce((s, c) => s + c.w, 0), h: rowH * (rows.length + 1) };
}

function tablePrims(L: TableLayout, x: number, y: number): Prim[] {
  // x, y is the top-right corner.
  const out: Prim[] = [];
  const x0 = x - L.w;
  out.push({ t: 'line', pts: [x0, y, x, y, x, y - L.h, x0, y - L.h, x0, y], w: THICK });
  for (let r = 1; r <= L.rows.length; r++) out.push({ t: 'line', pts: [x0, y - r * L.rowH, x, y - r * L.rowH], w: THIN });
  let cx = x0;
  for (const c of L.cols) {
    if (cx > x0) out.push({ t: 'line', pts: [cx, y, cx, y - L.h], w: THIN });
    out.push({ t: 'text', x: cx + c.w / 2, y: y - L.rowH + 1.8, text: c.title, size: 2.5, anchor: 'middle', bold: true });
    L.rows.forEach((row, i) => {
      const text = c.get(row);
      const max = Math.floor(c.w / 1.55);
      out.push({ t: 'text', x: cx + c.w / 2, y: y - L.rowH * (i + 2) + 1.8, text: text.length > max ? `${text.slice(0, max - 1)}…` : text, size: 2.6, anchor: 'middle' });
    });
    cx += c.w;
  }
  return out;
}

export function annotationPrims(a: Annotation): { prims: Prim[]; box: [number, number, number, number] } {
  const prims: Prim[] = [];
  const leader = (from: P2, to: P2) => {
    prims.push({ t: 'line', pts: [from[0], from[1], to[0], to[1]], w: THIN });
    prims.push(arrow(to, [to[0] - from[0], to[1] - from[1]]));
  };
  switch (a.kind) {
    case 'note': {
      const size = a.size ?? 3.5;
      const lines = a.text.split('\n');
      lines.forEach((t, i) => prims.push({ t: 'text', x: a.x, y: a.y - i * size * 1.3, text: t, size, anchor: 'start' }));
      if (a.leader) leader([a.x - 1, a.y + size * 0.3], a.leader);
      const w = Math.max(...lines.map((l) => l.length)) * size * 0.6;
      return { prims, box: [a.x - 1, a.y - (lines.length - 1) * size * 1.3 - 1, a.x + w + 1, a.y + size + 1] };
    }
    case 'balloon': {
      const r = 5;
      a.items.forEach((item, i) => {
        const cx = a.x + i * r * 2;
        prims.push({ t: 'circle', cx, cy: a.y, r, w: THIN });
        prims.push({ t: 'text', x: cx, y: a.y - 1.3, text: item, size: 3.5, anchor: 'middle' });
      });
      const d = Math.hypot(a.leader[0] - a.x, a.leader[1] - a.y) || 1;
      const from: P2 = [a.x + ((a.leader[0] - a.x) / d) * r, a.y + ((a.leader[1] - a.y) / d) * r];
      prims.push({ t: 'line', pts: [from[0], from[1], a.leader[0], a.leader[1]], w: THIN });
      prims.push({ t: 'circle', cx: a.leader[0], cy: a.leader[1], r: 0.6, w: 1 });
      return { prims, box: [a.x - r, a.y - r, a.x + r * (2 * a.items.length - 1), a.y + r] };
    }
    case 'finish':
      prims.push({ t: 'line', pts: [a.x - 3, a.y + 3, a.x, a.y, a.x + 5, a.y + 8, a.x + 14, a.y + 8], w: THIN });
      prims.push({ t: 'line', pts: [a.x - 3, a.y + 3, a.x + 1.9, a.y + 3], w: THIN });
      prims.push({ t: 'text', x: a.x + 6, y: a.y + 9, text: a.text, size: 2.8, anchor: 'start' });
      return { prims, box: [a.x - 4, a.y - 1, a.x + 15, a.y + 13] };
    case 'datum':
      prims.push({ t: 'line', pts: [a.x - 4, a.y + 4, a.x + 4, a.y + 4, a.x + 4, a.y + 12, a.x - 4, a.y + 12, a.x - 4, a.y + 4], w: THIN });
      prims.push({ t: 'text', x: a.x, y: a.y + 6.6, text: a.text, size: 4, anchor: 'middle' });
      prims.push({ t: 'line', pts: [a.x, a.y + 4, a.x, a.y + 2], w: THIN });
      prims.push({ t: 'fill', pts: [a.x - 2, a.y + 2, a.x + 2, a.y + 2, a.x, a.y] });
      return { prims, box: [a.x - 5, a.y - 1, a.x + 5, a.y + 13] };
    case 'gtol': {
      const w = [9, 16, 9];
      let x = a.x;
      prims.push({ t: 'line', pts: [a.x, a.y, a.x + 34, a.y, a.x + 34, a.y + 8, a.x, a.y + 8, a.x, a.y], w: THIN });
      [a.symbol, a.tol, a.datum].forEach((t, i) => {
        if (i) prims.push({ t: 'line', pts: [x, a.y, x, a.y + 8], w: THIN });
        prims.push({ t: 'text', x: x + w[i] / 2, y: a.y + 2.6, text: t, size: 3.5, anchor: 'middle' });
        x += w[i];
      });
      return { prims, box: [a.x - 1, a.y - 1, a.x + 35, a.y + 9] };
    }
    case 'weld':
      prims.push({ t: 'line', pts: [a.x, a.y, a.x + 22, a.y], w: THIN });
      prims.push({ t: 'line', pts: [a.x + 8, a.y, a.x + 11, a.y - 4, a.x + 11, a.y], w: THIN });
      prims.push({ t: 'text', x: a.x + 13, y: a.y + 1.2, text: a.text, size: 2.8, anchor: 'start' });
      if (a.leader) leader([a.x, a.y], a.leader);
      return { prims, box: [a.x - 1, a.y - 5, a.x + 23, a.y + 5] };
    default:
      prims.push({ t: 'line', pts: [a.a[0], a.a[1], a.b[0], a.b[1]], w: THIN, dash: [8, 2, 2, 2] });
      return { prims, box: [Math.min(a.a[0], a.b[0]) - 1, Math.min(a.a[1], a.b[1]) - 1, Math.max(a.a[0], a.b[0]) + 1, Math.max(a.a[1], a.b[1]) + 1] };
  }
}

function sheetFurniture(drawing: DrawingDoc, sheet: Sheet, unit: UnitSystem): Prim[] {
  const [W, H] = SHEET_SIZES[sheet.size];
  const m = 10;
  const out: Prim[] = [{ t: 'line', pts: [m, m, W - m, m, W - m, H - m, m, H - m, m, m], w: 0.5 }];
  // Title block, bottom right.
  const tw = Math.min(170, W - 2 * m);
  const th = 32;
  const x0 = W - m - tw;
  const y0 = m;
  out.push({ t: 'line', pts: [x0, y0, x0, y0 + th, W - m, y0 + th], w: 0.5 });
  out.push({ t: 'line', pts: [x0, y0 + 16, W - m, y0 + 16], w: THIN }, { t: 'line', pts: [x0, y0 + 8, W - m, y0 + 8], w: THIN }, { t: 'line', pts: [x0 + tw * 0.55, y0, x0 + tw * 0.55, y0 + 16], w: THIN }, { t: 'line', pts: [x0 + tw * 0.78, y0, x0 + tw * 0.78, y0 + 16], w: THIN });
  const cell = (x: number, y: number, label: string, value: string, size = 3.2) => {
    out.push({ t: 'text', x: x + 1.5, y: y + 5.4, text: label, size: 1.8, anchor: 'start' });
    out.push({ t: 'text', x: x + 1.5, y: y + 1.6, text: value, size, anchor: 'start', bold: true });
  };
  out.push({ t: 'text', x: x0 + 1.5, y: y0 + 29, text: 'TITLE', size: 1.8, anchor: 'start' });
  out.push({ t: 'text', x: x0 + 3, y: y0 + 20, text: drawing.title.description || drawing.name, size: 6, anchor: 'start', bold: true });
  out.push({ t: 'text', x: W - m - 2, y: y0 + 27, text: drawing.title.company, size: 3.2, anchor: 'end' });
  cell(x0, y0 + 8, 'DRAWN BY', drawing.title.drawnBy);
  cell(x0 + tw * 0.55, y0 + 8, 'DWG NO.', drawing.title.number || drawing.name);
  cell(x0 + tw * 0.78, y0 + 8, 'REV', drawing.title.revision);
  cell(x0, y0, 'SCALE / UNITS / PROJECTION', `${scaleLabel(sheet.scale)}   ${unit === 'in' ? 'inches' : 'mm'}   ${sheet.projection === 'third' ? 'third angle' : 'first angle'}`, 2.8);
  cell(x0 + tw * 0.55, y0, 'SIZE', sheet.size);
  cell(x0 + tw * 0.78, y0, 'SHEET', `${drawing.sheets.indexOf(sheet) + 1} OF ${drawing.sheets.length}`, 2.8);
  return out;
}

function hatchPrims(tris: number[][], map: (q: P2) => P2, spacing = 2.2): Prim[] {
  const out: Prim[] = [];
  for (const t of tris) {
    const p = [map([t[0], t[1]]), map([t[2], t[3]]), map([t[4], t[5]])];
    // Hatch lines are x - y = k * spacing * sqrt(2).
    const key = (q: P2) => (q[0] - q[1]) / Math.SQRT2;
    const ks = p.map(key);
    const k0 = Math.ceil(Math.min(...ks) / spacing);
    const k1 = Math.floor(Math.max(...ks) / spacing);
    for (let k = k0; k <= k1; k++) {
      const v = k * spacing;
      const hits: P2[] = [];
      for (let i = 0; i < 3; i++) {
        const a = p[i];
        const b = p[(i + 1) % 3];
        const ka = ks[i];
        const kb = ks[(i + 1) % 3];
        if ((ka - v) * (kb - v) <= 0 && Math.abs(ka - kb) > 1e-9) {
          const s = (v - ka) / (kb - ka);
          hits.push([a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s]);
        }
      }
      if (hits.length >= 2) {
        let far = hits[1];
        for (const h of hits) if (Math.hypot(h[0] - hits[0][0], h[1] - hits[0][1]) > Math.hypot(far[0] - hits[0][0], far[1] - hits[0][1])) far = h;
        if (Math.hypot(far[0] - hits[0][0], far[1] - hits[0][1]) > 0.05) out.push({ t: 'line', pts: [hits[0][0], hits[0][1], far[0], far[1]], w: 0.13 });
      }
    }
  }
  return out;
}

export interface LayoutInput {
  project: Project;
  drawing: DrawingDoc;
  sheet: Sheet;
  unit: UnitSystem;
  projector: Projector;
  getBuilt: GetBuilt;
}

/** Everything on a sheet, as groups of primitives. */
export function layoutSheet({ project, drawing, sheet, unit, projector, getBuilt }: LayoutInput): Group[] {
  const groups: Group[] = [{ prims: sheetFurniture(drawing, sheet, unit) }];
  for (const v of sheet.views) {
    const p = viewLines(sheet, v, projector);
    const s = viewScale(sheet, v);
    const map = (q: P2) => toSheet(sheet, v, p, q);
    const prims: Prim[] = [];
    const poly = (l: number[]): number[] => {
      const out: number[] = [];
      for (let i = 0; i < l.length; i += 2) out.push(...map([l[i], l[i + 1]]));
      return out;
    };
    if (v.display !== 'hlr' && v.display !== 'shaded') for (const l of p.hidden) prims.push({ t: 'line', pts: poly(l), w: THIN, dash: v.display === 'wireframe' ? undefined : [1.6, 0.9] });
    prims.push(...hatchPrims(p.hatch, map));
    for (const l of p.visible) prims.push({ t: 'line', pts: poly(l), w: THICK });
    // Flat patterns: bend lines (dash-dot) with their direction, angle and radius.
    for (const b of p.bends ?? []) {
      const a = map(b.a);
      const c = map(b.b);
      prims.push({ t: 'line', pts: [a[0], a[1], c[0], c[1]], w: THIN, dash: [6, 1.5, 1, 1.5] });
      let rot = (Math.atan2(c[1] - a[1], c[0] - a[0]) * 180) / Math.PI;
      if (rot > 90.01 || rot < -89.99) rot += 180;
      prims.push({ t: 'text', x: (a[0] + c[0]) / 2, y: (a[1] + c[1]) / 2 + 1.2, text: b.text, size: 2.5, anchor: 'middle', rot });
    }
    if (v.centerMarks)
      for (const c of p.circles) {
        if (!c.full) continue;
        const m = map(c.c);
        const r = c.r * s + 1.5;
        prims.push({ t: 'line', pts: [m[0] - r, m[1], m[0] + r, m[1]], w: 0.13, dash: [4, 1, 1, 1] }, { t: 'line', pts: [m[0], m[1] - r, m[0], m[1] + r], w: 0.13, dash: [4, 1, 1, 1] });
      }
    const box = viewBox(sheet, v, p);
    if (v.derived === 'detail' && v.detail) prims.push({ t: 'circle', cx: v.x, cy: v.y, r: v.detail.r * s, w: THIN });
    // Labels under derived views.
    const label = v.derived === 'section' && v.section ? `SECTION ${v.section.label}-${v.section.label}` : v.derived === 'detail' && v.detail ? `DETAIL ${v.detail.label}` : null;
    if (label) {
      prims.push({ t: 'text', x: v.x, y: box[1] - 5, text: label, size: 3.5, anchor: 'middle', bold: true });
      prims.push({ t: 'text', x: v.x, y: box[1] - 9.5, text: `SCALE ${scaleLabel(s)}`, size: 2.8, anchor: 'middle' });
    } else if (v.scale && v.scale !== sheet.scale) prims.push({ t: 'text', x: v.x, y: box[1] - 5, text: `SCALE ${scaleLabel(s)}`, size: 2.8, anchor: 'middle' });
    // Section lines and detail circles drawn on this view by its children.
    for (const child of sheet.views) {
      if (child.parent !== v.id) continue;
      if (child.derived === 'section' && child.section) {
        const a = map(child.section.a);
        const b = map(child.section.b);
        const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const u: P2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
        // Arrows point the way the section is looked at: to the right of a→b.
        const n: P2 = [u[1], -u[0]];
        const a2: P2 = [a[0] - u[0] * 6, a[1] - u[1] * 6];
        const b2: P2 = [b[0] + u[0] * 6, b[1] + u[1] * 6];
        prims.push({ t: 'line', pts: [a2[0], a2[1], b2[0], b2[1]], w: 0.3, dash: [8, 2, 2, 2] });
        for (const e of [a2, b2]) {
          prims.push({ t: 'line', pts: [e[0], e[1], e[0] + n[0] * 7, e[1] + n[1] * 7], w: THICK });
          prims.push(arrow([e[0] + n[0] * 7, e[1] + n[1] * 7], n, 3.2));
          prims.push({ t: 'text', x: e[0] + n[0] * 11, y: e[1] + n[1] * 11 - 1.5, text: child.section.label, size: 4.5, anchor: 'middle', bold: true });
        }
      }
      if (child.derived === 'detail' && child.detail) {
        const c = map(child.detail.c);
        prims.push({ t: 'circle', cx: c[0], cy: c[1], r: child.detail.r * s, w: THIN, dash: [3, 1] });
        prims.push({ t: 'text', x: c[0] + child.detail.r * s * 0.75 + 2, y: c[1] + child.detail.r * s * 0.75 + 1, text: child.detail.label, size: 4.5, anchor: 'start', bold: true });
      }
    }
    groups.push({ owner: { k: 'view', id: v.id }, prims, box });
    const dims = [...(v.showModelDims ? modelDimensions(project, v, effectiveCamera(sheet, v), getBuilt) : []), ...v.dims];
    for (const d of dims) groups.push({ owner: { k: 'ddim', viewId: v.id, id: d.id }, prims: dimPrims(d, map(d.a), map(d.b), unit, s) });
  }
  for (const a of sheet.annotations) {
    const r = annotationPrims(a);
    groups.push({ owner: { k: 'annot', id: a.id }, prims: r.prims, box: r.box });
  }
  for (const t of sheet.tables) {
    const L = tableLayout(project, t, getBuilt, unit);
    groups.push({ owner: { k: 'table', id: t.id }, prims: tablePrims(L, t.x, t.y), box: [t.x - L.w, t.y - L.h, t.x, t.y] });
  }
  return groups;
}

/** A sheet scale at which three views of something this big fit comfortably. */
export function fitScale(size: [number, number], model: { w: number; h: number; d: number }): number {
  const availW = size[0] - 20 - 60;
  const availH = size[1] - 20 - 32 - 50;
  for (const s of STANDARD_SCALES) if ((model.w + model.d) * s <= availW * 0.62 && (model.h + model.d) * s <= availH * 0.8) return s;
  return STANDARD_SCALES[STANDARD_SCALES.length - 1];
}

export { CAMERAS, projectedCamera };
