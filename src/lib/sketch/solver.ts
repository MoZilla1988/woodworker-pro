// The sketch solver: moves sketch points so every relation (horizontal,
// tangent, equal ...) and every driving dimension holds, and works out
// whether the sketch is under defined (blue), fully defined (black) or over
// defined (yellow), like SolidWorks.
//
// It is a small numeric solver (Levenberg-Marquardt). Every point's x and y
// and every circle radius is an unknown; every relation and dimension is one
// or two equations that must come out as zero.

import type { Id, SkDim, SkEntity, SkPoint, SkRelation } from '../doc';

export interface SketchData {
  points: SkPoint[];
  entities: SkEntity[];
  relations: SkRelation[];
  dims: SkDim[];
}

export type SketchStatus = 'under' | 'fully' | 'over';

export interface SolveResult {
  points: SkPoint[];
  entities: SkEntity[];
  /** False when the relations and dimensions fight each other. */
  ok: boolean;
  status: SketchStatus;
  /** Degrees of freedom left. */
  dof: number;
  /** Points and entities that can still move (drawn blue). */
  free: Set<Id>;
  /** Driving dimensions that are not needed (they over define the sketch). */
  redundant: Id[];
  /** Measured values of the driven dimensions. */
  driven: Record<Id, number>;
}

type Eq = (v: Float64Array) => number;

interface System {
  v: Float64Array;
  /** Indices into v that the solver may change. */
  vars: number[];
  eqs: Eq[];
  /** Which equations come from driving dimensions (dim id), for the redundancy check. */
  eqDim: (Id | null)[];
  px: Map<Id, number>;
  /** Radius slot for circles, rx slot for ellipses (ry, rot follow). */
  er: Map<Id, number>;
  ents: Map<Id, SkEntity>;
}

const hyp = Math.hypot;

function build(sk: SketchData): System {
  const n = sk.points.length * 2 + sk.entities.length * 3;
  const v = new Float64Array(n);
  const vars: number[] = [];
  const px = new Map<Id, number>();
  const er = new Map<Id, number>();
  const ents = new Map<Id, SkEntity>();
  const fixed = new Set<Id>(sk.points.filter((p) => p.fixed).map((p) => p.id));
  for (const e of sk.entities) ents.set(e.id, e);
  // "fix" relations pin points, or every point of an entity.
  const pointsOf = (e: SkEntity): Id[] => (e.type === 'line' ? [e.a, e.b] : e.type === 'arc' ? [e.c, e.a, e.b] : e.type === 'spline' ? e.pts : [e.c]);
  const fixedEnts = new Set<Id>();
  for (const r of sk.relations)
    if (r.type === 'fix')
      for (const id of r.items) {
        const e = ents.get(id);
        if (e) {
          fixedEnts.add(id);
          pointsOf(e).forEach((p) => fixed.add(p));
        } else fixed.add(id);
      }
  // Geometry taken from the model never moves.
  for (const e of sk.entities)
    if (e.ext) {
      fixedEnts.add(e.id);
      pointsOf(e).forEach((p) => fixed.add(p));
    }
  let k = 0;
  for (const p of sk.points) {
    px.set(p.id, k);
    v[k] = p.x;
    v[k + 1] = p.y;
    if (!fixed.has(p.id)) vars.push(k, k + 1);
    k += 2;
  }
  for (const e of sk.entities) {
    if (e.type === 'circle') {
      er.set(e.id, k);
      v[k] = e.r;
      if (!fixedEnts.has(e.id)) vars.push(k);
      k += 1;
    } else if (e.type === 'ellipse') {
      er.set(e.id, k);
      v[k] = e.rx;
      v[k + 1] = e.ry;
      v[k + 2] = e.rot;
      if (!fixedEnts.has(e.id)) vars.push(k, k + 1, k + 2);
      k += 3;
    }
  }
  const sys: System = { v, vars, eqs: [], eqDim: [], px, er, ents };
  addEquations(sys, sk);
  return sys;
}

function addEquations(sys: System, sk: SketchData): void {
  const { px, er, ents, eqs, eqDim } = sys;
  const add = (dim: Id | null, ...fs: Eq[]) => {
    for (const f of fs) {
      eqs.push(f);
      eqDim.push(dim);
    }
  };
  const P = (id: Id): number => {
    const i = px.get(id);
    if (i === undefined) throw new Error(`missing sketch point ${id}`);
    return i;
  };
  const isPoint = (id: Id) => px.has(id);
  const line = (id: Id) => {
    const e = ents.get(id);
    return e?.type === 'line' ? { a: P(e.a), b: P(e.b) } : null;
  };
  /** Centre index and a radius function for a circle or arc. */
  const round = (id: Id): { c: number; r: (v: Float64Array) => number } | null => {
    const e = ents.get(id);
    if (e?.type === 'circle') {
      const ri = er.get(id)!;
      return { c: P(e.c), r: (v) => v[ri] };
    }
    if (e?.type === 'arc') {
      const c = P(e.c);
      const a = P(e.a);
      return { c, r: (v) => hyp(v[a] - v[c], v[a + 1] - v[c + 1]) };
    }
    return null;
  };
  /** Signed distance from point p to the line through a, b. */
  const pl = (v: Float64Array, p: number, a: number, b: number) => {
    const dx = v[b] - v[a];
    const dy = v[b + 1] - v[a + 1];
    return (dx * (v[p + 1] - v[a + 1]) - dy * (v[p] - v[a])) / (hyp(dx, dy) || 1);
  };
  const v0 = sys.v;

  // An arc's two ends are the same distance from its centre.
  for (const e of sk.entities)
    if (e.type === 'arc') {
      const c = P(e.c);
      const a = P(e.a);
      const b = P(e.b);
      add(null, (v) => hyp(v[a] - v[c], v[a + 1] - v[c + 1]) - hyp(v[b] - v[c], v[b + 1] - v[c + 1]));
    }

  for (const r of sk.relations) {
    const [i0, i1, i2] = r.items;
    try {
      switch (r.type) {
        case 'horizontal':
        case 'vertical': {
          const o = r.type === 'horizontal' ? 1 : 0;
          const l = line(i0);
          const a = l ? l.a : P(i0);
          const b = l ? l.b : P(i1);
          add(null, (v) => v[a + o] - v[b + o]);
          break;
        }
        case 'coincident': {
          // point-point, point-line or point-circle, in either order
          const [pid, other] = isPoint(i0) ? [i0, i1] : [i1, i0];
          const p = P(pid);
          if (isPoint(other)) {
            const q = P(other);
            add(null, (v) => v[p] - v[q], (v) => v[p + 1] - v[q + 1]);
          } else {
            const l = line(other);
            const c = round(other);
            if (l) add(null, (v) => pl(v, p, l.a, l.b));
            else if (c) add(null, (v) => hyp(v[p] - v[c.c], v[p + 1] - v[c.c + 1]) - c.r(v));
          }
          break;
        }
        case 'parallel':
        case 'perpendicular': {
          const l1 = line(i0);
          const l2 = line(i1);
          if (!l1 || !l2) break;
          const par = r.type === 'parallel';
          add(null, (v) => {
            const ax = v[l1.b] - v[l1.a];
            const ay = v[l1.b + 1] - v[l1.a + 1];
            const bx = v[l2.b] - v[l2.a];
            const by = v[l2.b + 1] - v[l2.a + 1];
            return (par ? ax * by - ay * bx : ax * bx + ay * by) / (hyp(bx, by) || 1);
          });
          break;
        }
        case 'equal': {
          const l1 = line(i0);
          const l2 = line(i1);
          const c1 = round(i0);
          const c2 = round(i1);
          if (l1 && l2)
            add(null, (v) => hyp(v[l1.b] - v[l1.a], v[l1.b + 1] - v[l1.a + 1]) - hyp(v[l2.b] - v[l2.a], v[l2.b + 1] - v[l2.a + 1]));
          else if (c1 && c2) add(null, (v) => c1.r(v) - c2.r(v));
          break;
        }
        case 'tangent': {
          const l = line(i0) ?? line(i1);
          const c1 = round(i0);
          const c2 = round(i1);
          if (l && (c1 || c2)) {
            const c = (c1 ?? c2)!;
            const s = Math.sign(pl(v0, c.c, l.a, l.b)) || 1;
            add(null, (v) => s * pl(v, c.c, l.a, l.b) - c.r(v));
          } else if (c1 && c2) {
            const d = hyp(v0[c1.c] - v0[c2.c], v0[c1.c + 1] - v0[c2.c + 1]);
            const r1 = c1.r(v0);
            const r2 = c2.r(v0);
            // Outside each other, or one inside the other: keep whichever it is closest to now.
            const outside = Math.abs(d - (r1 + r2)) <= Math.abs(d - Math.abs(r1 - r2));
            const s = Math.sign(r1 - r2) || 1;
            add(null, (v) => hyp(v[c1.c] - v[c2.c], v[c1.c + 1] - v[c2.c + 1]) - (outside ? c1.r(v) + c2.r(v) : s * (c1.r(v) - c2.r(v))));
          }
          break;
        }
        case 'concentric': {
          const c1 = round(i0)?.c ?? (isPoint(i0) ? P(i0) : undefined);
          const c2 = round(i1)?.c ?? (isPoint(i1) ? P(i1) : undefined);
          if (c1 !== undefined && c2 !== undefined && c1 !== c2) add(null, (v) => v[c1] - v[c2], (v) => v[c1 + 1] - v[c2 + 1]);
          break;
        }
        case 'midpoint': {
          const [pid, lid] = isPoint(i0) ? [i0, i1] : [i1, i0];
          const p = P(pid);
          const l = line(lid);
          if (l) add(null, (v) => v[p] - (v[l.a] + v[l.b]) / 2, (v) => v[p + 1] - (v[l.a + 1] + v[l.b + 1]) / 2);
          break;
        }
        case 'collinear': {
          const l1 = line(i0);
          const l2 = line(i1);
          if (l1 && l2) add(null, (v) => pl(v, l2.a, l1.a, l1.b), (v) => pl(v, l2.b, l1.a, l1.b));
          break;
        }
        case 'symmetric': {
          // two points about a line
          const p = P(i0);
          const q = P(i1);
          const l = line(i2);
          if (!l) break;
          add(
            null,
            (v) => pl(v, p, l.a, l.b) + pl(v, q, l.a, l.b),
            (v) => {
              const dx = v[l.b] - v[l.a];
              const dy = v[l.b + 1] - v[l.a + 1];
              return ((v[q] - v[p]) * dx + (v[q + 1] - v[p + 1]) * dy) / (hyp(dx, dy) || 1);
            },
          );
          break;
        }
        default:
          break;
      }
    } catch {
      // A relation that points at something deleted is ignored.
    }
  }

  for (const d of sk.dims) {
    if (d.driven) continue;
    const m = measureFn(sys, d);
    if (m) add(d.id, (v) => m(v) - d.value * (d.type === 'angle' ? Math.PI / 180 : 1));
  }
}

/** A function that measures what a dimension is attached to (radians for angles). */
function measureFn(sys: System, d: SkDim): Eq | null {
  const { px, er, ents, v: v0 } = sys;
  const P = (id: Id) => px.get(id);
  const [i0, i1] = d.items;
  const e0 = ents.get(i0);
  const e1 = i1 ? ents.get(i1) : undefined;
  const lineOf = (e: SkEntity | undefined) => (e?.type === 'line' ? { a: P(e.a)!, b: P(e.b)! } : null);
  const centre = (id: Id): number | undefined => {
    const e = ents.get(id);
    if (!e) return P(id);
    return e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse' ? P(e.c) : undefined;
  };
  const sdist = (v: Float64Array, p: number, a: number, b: number) => {
    const dx = v[b] - v[a];
    const dy = v[b + 1] - v[a + 1];
    return (dx * (v[p + 1] - v[a + 1]) - dy * (v[p] - v[a])) / (hyp(dx, dy) || 1);
  };
  switch (d.type) {
    case 'radius':
    case 'diameter': {
      const k = d.type === 'diameter' ? 2 : 1;
      if (e0?.type === 'circle') {
        const ri = er.get(i0)!;
        return (v) => v[ri] * k;
      }
      if (e0?.type === 'arc') {
        const c = P(e0.c)!;
        const a = P(e0.a)!;
        return (v) => hyp(v[a] - v[c], v[a + 1] - v[c + 1]) * k;
      }
      return null;
    }
    case 'angle': {
      const l1 = lineOf(e0);
      const l2 = lineOf(e1);
      if (!l1 || !l2) return null;
      const raw = (v: Float64Array) => {
        const ax = v[l1.b] - v[l1.a];
        const ay = v[l1.b + 1] - v[l1.a + 1];
        const bx = v[l2.b] - v[l2.a];
        const by = v[l2.b + 1] - v[l2.a + 1];
        return Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
      };
      // Measure on the side it is on now, so the angle is always positive.
      const s = raw(v0) < 0 ? -1 : 1;
      return (v) => s * raw(v);
    }
    case 'hdistance':
    case 'vdistance': {
      const o = d.type === 'hdistance' ? 0 : 1;
      const l = lineOf(e0);
      const a = l && !i1 ? l.a : centre(i0);
      const b = l && !i1 ? l.b : centre(i1);
      if (a === undefined || b === undefined) return null;
      const s = v0[b + o] - v0[a + o] < 0 ? -1 : 1;
      return (v) => s * (v[b + o] - v[a + o]);
    }
    case 'distance': {
      const l0 = lineOf(e0);
      const l1 = lineOf(e1);
      if (l0 && !i1) return (v) => hyp(v[l0.b] - v[l0.a], v[l0.b + 1] - v[l0.a + 1]);
      // line + (point | circle centre | parallel line): perpendicular distance
      if (l0 || l1) {
        const l = (l0 ?? l1)!;
        const otherId = l0 ? i1 : i0;
        const other = ents.get(otherId);
        const p = other?.type === 'line' ? P(other.a) : centre(otherId);
        if (p === undefined) return null;
        const s = sdist(v0, p, l.a, l.b) < 0 ? -1 : 1;
        return (v) => s * sdist(v, p, l.a, l.b);
      }
      const a = centre(i0);
      const b = centre(i1);
      if (a === undefined || b === undefined) return null;
      return (v) => hyp(v[b] - v[a], v[b + 1] - v[a + 1]);
    }
    default:
      return null;
  }
}

/** Measure a dimension on the sketch as it stands (mm, or degrees for angles). */
export function measureDim(sk: SketchData, d: SkDim): number | null {
  const sys = build({ ...sk, relations: [], dims: [] });
  const m = measureFn(sys, d);
  if (!m) return null;
  const val = m(sys.v);
  return d.type === 'angle' ? (val * 180) / Math.PI : val;
}

// ---------------------------------------------------------------- numeric core

function residuals(sys: System, extra: Eq[], out: Float64Array): void {
  const { eqs, v } = sys;
  for (let i = 0; i < eqs.length; i++) out[i] = eqs[i](v);
  for (let i = 0; i < extra.length; i++) out[eqs.length + i] = extra[i](v);
}

function jacobian(sys: System, extra: Eq[], r0: Float64Array): Float64Array[] {
  const { v, vars } = sys;
  const m = r0.length;
  const J: Float64Array[] = [];
  for (let i = 0; i < m; i++) J.push(new Float64Array(vars.length));
  const r1 = new Float64Array(m);
  const r2 = new Float64Array(m);
  // Central differences: accurate enough to tell real freedoms from rounding noise.
  for (let j = 0; j < vars.length; j++) {
    const k = vars[j];
    const old = v[k];
    const h = 1e-4 * Math.max(1, Math.abs(old));
    v[k] = old + h;
    residuals(sys, extra, r1);
    v[k] = old - h;
    residuals(sys, extra, r2);
    v[k] = old;
    for (let i = 0; i < m; i++) J[i][j] = (r1[i] - r2[i]) / (2 * h);
  }
  return J;
}

/** Solve A x = b for a small symmetric positive matrix (Gaussian elimination with pivoting). */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-14) return null;
    [A[c], A[p]] = [A[p], A[c]];
    [b[c], b[p]] = [b[p], b[c]];
    for (let r = c + 1; r < n; r++) {
      const f = A[r][c] / A[c][c];
      if (!f) continue;
      for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = b[r];
    for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
    x[r] = s / A[r][r];
  }
  return x;
}

function levenbergMarquardt(sys: System, extra: Eq[] = [], maxIter = 60): boolean {
  const { v, vars } = sys;
  const n = vars.length;
  const m = sys.eqs.length + extra.length;
  if (!n || !m) return true;
  let r = new Float64Array(m);
  residuals(sys, extra, r);
  let cost = r.reduce((s, x) => s + x * x, 0);
  let lambda = 1e-3;
  for (let iter = 0; iter < maxIter; iter++) {
    if (cost < 1e-18) break;
    const J = jacobian(sys, extra, r);
    const JtJ: number[][] = [];
    const g: number[] = [];
    for (let a = 0; a < n; a++) {
      JtJ.push(new Array<number>(n).fill(0));
      let s = 0;
      for (let i = 0; i < m; i++) s += J[i][a] * r[i];
      g.push(-s);
    }
    for (let i = 0; i < m; i++) {
      const row = J[i];
      for (let a = 0; a < n; a++) {
        const ra = row[a];
        if (!ra) continue;
        for (let b = a; b < n; b++) JtJ[a][b] += ra * row[b];
      }
    }
    for (let a = 0; a < n; a++) for (let b = 0; b < a; b++) JtJ[a][b] = JtJ[b][a];
    let improved = false;
    for (let tries = 0; tries < 8; tries++) {
      const A = JtJ.map((row, a) => row.map((x, b) => (a === b ? x + lambda * (1 + x) : x)));
      const step = solveLinear(A, [...g]);
      if (!step) {
        lambda *= 10;
        continue;
      }
      const saved = vars.map((k) => v[k]);
      for (let a = 0; a < n; a++) v[vars[a]] += step[a];
      const r2 = new Float64Array(m);
      residuals(sys, extra, r2);
      const cost2 = r2.reduce((s, x) => s + x * x, 0);
      if (cost2 < cost) {
        const done = cost - cost2 < 1e-22;
        cost = cost2;
        r = r2;
        lambda = Math.max(lambda / 10, 1e-12);
        improved = !done;
        break;
      }
      for (let a = 0; a < n; a++) v[vars[a]] = saved[a];
      lambda *= 10;
    }
    if (!improved) break;
  }
  // Only the real equations decide whether it worked (not the drag pull).
  let worst = 0;
  for (let i = 0; i < sys.eqs.length; i++) worst = Math.max(worst, Math.abs(r[i]));
  return worst < 1e-5;
}

/** Row-reduce and return the rank and which columns are pivots; rows are changed in place. */
function rowReduce(rows: number[][], n: number): { rank: number; pivots: number[] } {
  const pivots: number[] = [];
  let rank = 0;
  for (let c = 0; c < n && rank < rows.length; c++) {
    let p = rank;
    for (let r = rank + 1; r < rows.length; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[p][c])) p = r;
    if (Math.abs(rows[p][c]) < 1e-7) continue;
    [rows[rank], rows[p]] = [rows[p], rows[rank]];
    const pv = rows[rank][c];
    for (let k = c; k < n; k++) rows[rank][k] /= pv;
    for (let r = 0; r < rows.length; r++) {
      if (r === rank) continue;
      const f = rows[r][c];
      if (Math.abs(f) < 1e-14) continue;
      for (let k = c; k < n; k++) rows[r][k] -= f * rows[rank][k];
    }
    pivots.push(c);
    rank++;
  }
  return { rank, pivots };
}

function normalisedRows(J: Float64Array[]): number[][] {
  return J.map((row) => {
    const s = Math.sqrt(row.reduce((t, x) => t + x * x, 0)) || 1;
    return Array.from(row, (x) => x / s);
  });
}

function writeBack(sys: System, sk: SketchData): { points: SkPoint[]; entities: SkEntity[] } {
  const { v, px, er } = sys;
  const tidy = (x: number) => (Math.abs(x) < 1e-9 ? 0 : Math.round(x * 1e8) / 1e8);
  const points = sk.points.map((p) => {
    const i = px.get(p.id)!;
    const x = tidy(v[i]);
    const y = tidy(v[i + 1]);
    return x === p.x && y === p.y ? p : { ...p, x, y };
  });
  const entities = sk.entities.map((e): SkEntity => {
    const i = er.get(e.id);
    if (i === undefined) return e;
    if (e.type === 'circle') return tidy(v[i]) === e.r ? e : { ...e, r: Math.abs(tidy(v[i])) };
    if (e.type === 'ellipse') return { ...e, rx: Math.abs(tidy(v[i])), ry: Math.abs(tidy(v[i + 1])), rot: tidy(v[i + 2]) };
    return e;
  });
  return { points, entities };
}

export interface SolveOptions {
  /** Pull these points toward a place while keeping every relation (dragging). */
  drag?: { id: Id; x: number; y: number }[];
  /** Skip the blue/black analysis (faster, used while dragging). */
  quick?: boolean;
}

export function solveSketch(sk: SketchData, opts: SolveOptions = {}): SolveResult {
  const sys = build(sk);
  const { v, vars } = sys;
  const extra: Eq[] = [];
  for (const d of opts.drag ?? []) {
    const i = sys.px.get(d.id);
    if (i === undefined) continue;
    const w = 0.02;
    extra.push(
      (x) => w * (x[i] - d.x),
      (x) => w * (x[i + 1] - d.y),
    );
  }
  const start = Float64Array.from(v);
  let ok = levenbergMarquardt(sys, extra);
  // The pull of a drag fights the relations a little, so after a drag it is the tidy-up pass that says whether they hold.
  if (extra.length) ok = levenbergMarquardt(sys, [], 20);
  if (!ok) {
    // Leave the sketch where it was rather than in a half-solved state.
    v.set(start);
  }
  const out = writeBack(sys, sk);
  const free = new Set<Id>();
  let dof = 0;
  const redundant: Id[] = [];
  if (!opts.quick) {
    const r0 = new Float64Array(sys.eqs.length);
    residuals(sys, [], r0);
    const J = jacobian(sys, [], r0);
    const n = vars.length;
    const rows = normalisedRows(J);
    const { rank, pivots } = rowReduce(rows, n);
    dof = n - rank;
    // A variable can still move if it shows up in the null space: it is a
    // free column, or a pivot row has a non-zero entry in some free column.
    const isPivot = new Array<boolean>(n).fill(false);
    pivots.forEach((c) => (isPivot[c] = true));
    const freeVar = new Array<boolean>(n).fill(false);
    for (let c = 0; c < n; c++) if (!isPivot[c]) freeVar[c] = true;
    pivots.forEach((pc, r) => {
      for (let c = 0; c < n; c++) if (!isPivot[c] && Math.abs(rows[r][c]) > 1e-6) freeVar[pc] = true;
    });
    const freeSlot = new Set<number>();
    vars.forEach((k, j) => freeVar[j] && freeSlot.add(k));
    for (const p of sk.points) {
      const i = sys.px.get(p.id)!;
      if (freeSlot.has(i) || freeSlot.has(i + 1)) free.add(p.id);
    }
    for (const e of sk.entities) {
      const ri = sys.er.get(e.id);
      const pts = e.type === 'line' ? [e.a, e.b] : e.type === 'arc' ? [e.c, e.a, e.b] : e.type === 'spline' ? e.pts : [e.c];
      if (pts.some((p) => free.has(p)) || (ri !== undefined && (freeSlot.has(ri) || freeSlot.has(ri + 1) || freeSlot.has(ri + 2)))) free.add(e.id);
    }
    // A driving dimension is redundant when taking it away loses no rank.
    const dimIds = [...new Set(sys.eqDim.filter((d): d is Id => d !== null))];
    for (const id of dimIds) {
      const without = normalisedRows(J.filter((_, i) => sys.eqDim[i] !== id));
      if (rowReduce(without, n).rank === rank) redundant.push(id);
    }
  }
  const driven: Record<Id, number> = {};
  const solved: SketchData = { ...sk, ...out };
  for (const d of sk.dims)
    if (d.driven) {
      const m = measureDim(solved, d);
      if (m !== null) driven[d.id] = Math.abs(m);
    }
  const status: SketchStatus = !ok || redundant.length ? 'over' : dof > 0 ? 'under' : 'fully';
  return { ...out, ok, status, dof, free, redundant, driven };
}

/**
 * Change a driving dimension. The value is walked there in small steps so the
 * sketch keeps its shape instead of flipping inside out.
 */
export function setDimension(sk: SketchData, dimId: Id, value: number): SolveResult {
  const dim = sk.dims.find((d) => d.id === dimId);
  if (!dim) return solveSketch(sk);
  const from = dim.value;
  const steps = Math.abs(value - from) > 1e-9 ? 8 : 1;
  let cur = sk;
  for (let s = 1; s <= steps; s++) {
    const val = from + ((value - from) * s) / steps;
    const next: SketchData = { ...cur, dims: cur.dims.map((d) => (d.id === dimId ? { ...d, value: val } : d)) };
    const res = solveSketch(next, { quick: true });
    cur = { ...next, points: res.points, entities: res.entities };
  }
  const final: SketchData = { ...cur, dims: cur.dims.map((d) => (d.id === dimId ? { ...d, value } : d)) };
  const res = solveSketch(final);
  return res;
}
