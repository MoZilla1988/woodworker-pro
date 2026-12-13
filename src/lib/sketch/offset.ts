// Offsetting outlines sideways: used by Offset Entities and by thin features.

import { arcMidpoint, type Loop, type P2, type Seg } from './profiles';

const TAU = Math.PI * 2;

/** True when an arc segment runs counter-clockwise from a to b. */
export function arcIsCcw(s: Extract<Seg, { type: 'arc' }>): boolean {
  const m = arcMidpoint(s.c, s.a, s.b);
  const other: P2 = [2 * s.c[0] - m[0], 2 * s.c[1] - m[1]];
  return Math.hypot(m[0] - s.mid[0], m[1] - s.mid[1]) <= Math.hypot(other[0] - s.mid[0], other[1] - s.mid[1]);
}

function offsetSeg(s: Seg, d: number): Seg | null {
  switch (s.type) {
    case 'line': {
      const dx = s.b[0] - s.a[0];
      const dy = s.b[1] - s.a[1];
      const l = Math.hypot(dx, dy) || 1;
      const nx = (-dy / l) * d;
      const ny = (dx / l) * d;
      return { ...s, a: [s.a[0] + nx, s.a[1] + ny], b: [s.b[0] + nx, s.b[1] + ny] };
    }
    case 'arc': {
      // Left of travel is toward the centre on a counter-clockwise arc.
      const r2 = arcIsCcw(s) ? s.r - d : s.r + d;
      if (r2 <= 1e-9) return null;
      const k = r2 / s.r;
      const sc = (p: P2): P2 => [s.c[0] + (p[0] - s.c[0]) * k, s.c[1] + (p[1] - s.c[1]) * k];
      return { ...s, a: sc(s.a), b: sc(s.b), mid: sc(s.mid), r: r2 };
    }
    case 'circle':
      return s.r - d > 1e-9 ? { ...s, r: s.r - d } : null;
    case 'ellipse':
      return s.rx - d > 1e-9 && s.ry - d > 1e-9 ? { ...s, rx: s.rx - d, ry: s.ry - d } : null;
    default:
      return null;
  }
}

const start = (s: Seg): P2 | null => (s.type === 'line' || s.type === 'arc' ? s.a : null);
const end = (s: Seg): P2 | null => (s.type === 'line' || s.type === 'arc' ? s.b : null);

function lineIntersection(a1: P2, a2: P2, b1: P2, b2: P2): P2 | null {
  const dax = a2[0] - a1[0];
  const day = a2[1] - a1[1];
  const dbx = b2[0] - b1[0];
  const dby = b2[1] - b1[1];
  const den = dax * dby - day * dbx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((b1[0] - a1[0]) * dby - (b1[1] - a1[1]) * dbx) / den;
  return [a1[0] + dax * t, a1[1] + day * t];
}

/**
 * Offset a chain `d` mm to the left of its direction of travel (negative =
 * right). For a counter-clockwise closed loop, left is inward. Returns null
 * when a piece cannot be offset (a spline, or an arc that would vanish).
 */
export function offsetLoop(loop: Loop, d: number): Loop | null {
  const segs: Seg[] = [];
  for (const s of loop.segs) {
    const o = offsetSeg(s, d);
    if (!o) return null;
    segs.push({ ...o, id: `${s.id}~o` });
  }
  const out: Seg[] = [];
  const n = segs.length;
  for (let i = 0; i < n; i++) {
    const cur = segs[i];
    out.push(cur);
    const next = i + 1 < n ? segs[i + 1] : loop.closed ? segs[0] : null;
    if (!next || next === cur) continue;
    const e = end(cur);
    const s = start(next);
    if (!e || !s || Math.hypot(e[0] - s[0], e[1] - s[1]) < 1e-7) continue;
    if (cur.type === 'line' && next.type === 'line') {
      const x = lineIntersection(cur.a, cur.b, next.a, next.b);
      if (x) {
        cur.b = x;
        next.a = x;
        continue;
      }
    }
    out.push({ type: 'line', a: e, b: s, id: `${cur.id}~j` });
  }
  return { segs: out, closed: loop.closed };
}

export function reverseLoop(loop: Loop): Loop {
  const segs = [...loop.segs].reverse().map((s): Seg => {
    if (s.type === 'line' || s.type === 'arc') return { ...s, a: s.b, b: s.a };
    if (s.type === 'spline') return { ...s, pts: [...s.pts].reverse() };
    return s;
  });
  return { segs, closed: loop.closed };
}

/** The closed outline of a wall `t` thick along an open chain (thin feature). */
export function thinOutline(chain: Loop, t: number): Loop | null {
  const off = offsetLoop(chain, t);
  if (!off) return null;
  const s0 = start(chain.segs[0]);
  const e0 = end(chain.segs[chain.segs.length - 1]);
  const s1 = start(off.segs[0]);
  const e1 = end(off.segs[off.segs.length - 1]);
  if (!s0 || !e0 || !s1 || !e1) return null;
  const back = reverseLoop(off).segs;
  return {
    closed: true,
    segs: [...chain.segs, { type: 'line', a: e0, b: e1, id: 'thin-cap-1' }, ...back, { type: 'line', a: s1, b: s0, id: 'thin-cap-2' }],
  };
}

export { TAU };
