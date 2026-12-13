// The drawing sheet: views, dimensions, annotations and tables drawn as SVG,
// with the mouse handling for placing and moving them.

import { usePinch } from './usePinch';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getBuilt } from '../app/built';
import { addAnnotation, addDim, addSheet, deleteSelectedDrawing, drawingOf, itemNumber, linesOf, movedViews, patchView, placeDetail, placeModelView, placeProjected, placeSection, projector, sheetOf, updateSheet } from '../app/drawingActions';
import { commitFrom, getState, sameSel, select, setState, toast, transient, useApp, replaceDoc, type Sel } from '../app/store';
import { newId, SHEET_SIZES, type DrawingDim, type DrawingDoc, type DrawingView, type Id, type Project, type Sheet } from '../lib/doc';
import { dimPrims, fromSheet, layoutSheet, toSheet, viewBox, type Group, type Prim } from '../lib/drawing';
import type { P2, Projected } from '../lib/drawingView';
import { textWidth } from '../lib/export2d';

/** Which way ordinate dimensions run; set from the PropertyManager. */
export const ordinate = { dir: 'h' as 'h' | 'v' };

function primBox(prims: Prim[]): [number, number, number, number] | null {
  let b: [number, number, number, number] | null = null;
  const add = (x: number, y: number) => {
    b = b ? [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)] : [x, y, x, y];
  };
  for (const p of prims) {
    if (p.t === 'line' || p.t === 'fill') for (let i = 0; i < p.pts.length; i += 2) add(p.pts[i], p.pts[i + 1]);
    else if (p.t === 'circle') {
      add(p.cx - p.r, p.cy - p.r);
      add(p.cx + p.r, p.cy + p.r);
    } else {
      const w = textWidth(p.text, p.size);
      if (p.rot) {
        add(p.x - p.size, p.y - w);
        add(p.x + p.size, p.y + w);
      } else {
        const x0 = p.anchor === 'middle' ? p.x - w / 2 : p.anchor === 'end' ? p.x - w : p.x;
        add(x0, p.y - 1);
        add(x0 + w, p.y + p.size);
      }
    }
  }
  return b;
}

function distToPrims(prims: Prim[], x: number, y: number): number {
  let best = Infinity;
  for (const p of prims) {
    if (p.t === 'line') {
      for (let i = 0; i + 3 < p.pts.length; i += 2) {
        const ax = p.pts[i];
        const ay = p.pts[i + 1];
        const dx = p.pts[i + 2] - ax;
        const dy = p.pts[i + 3] - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
        best = Math.min(best, Math.hypot(x - ax - dx * t, y - ay - dy * t));
      }
    } else if (p.t === 'text') {
      const b = primBox([p]);
      if (b && x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3]) best = 0;
    } else if (p.t === 'circle') best = Math.min(best, Math.abs(Math.hypot(x - p.cx, y - p.cy) - p.r));
  }
  return best;
}

function PrimView({ p, H, color }: { p: Prim; H: number; color: string }) {
  switch (p.t) {
    case 'line': {
      let d = '';
      for (let i = 0; i < p.pts.length; i += 2) d += `${i ? 'L' : 'M'}${p.pts[i].toFixed(3)} ${(H - p.pts[i + 1]).toFixed(3)}`;
      return <path d={d} fill="none" stroke={color} strokeWidth={p.w} strokeDasharray={p.dash?.join(' ')} strokeLinecap="round" strokeLinejoin="round" />;
    }
    case 'fill': {
      let d = '';
      for (let i = 0; i < p.pts.length; i += 2) d += `${i ? 'L' : 'M'}${p.pts[i].toFixed(3)} ${(H - p.pts[i + 1]).toFixed(3)}`;
      return <path d={`${d}Z`} fill={color} stroke="none" />;
    }
    case 'circle':
      return <circle cx={p.cx} cy={H - p.cy} r={p.r} fill={p.r < 1 ? color : 'none'} stroke={color} strokeWidth={p.r < 1 ? 0 : p.w} strokeDasharray={p.dash?.join(' ')} />;
    default:
      return (
        <text x={p.x} y={H - p.y} fontSize={p.size} textAnchor={p.anchor ?? 'start'} fontWeight={p.bold ? 700 : 400} fill={color} transform={p.rot ? `rotate(${-p.rot} ${p.x} ${H - p.y})` : undefined}>
          {p.text}
        </text>
      );
  }
}

interface Snap {
  viewId: Id;
  /** Model mm in the view. */
  p: P2;
  /** Clicking an edge gives both of its ends; a circle gives its centre and radius. */
  q?: P2;
  circle?: { c: P2; r: number; full: boolean };
}

type Drag =
  | { t: 'pan'; x: number; y: number; vb: [number, number, number, number] }
  | { t: 'move'; sel: Sel; start: P2; before: Project; moved: boolean; orig: { x: number; y: number; leader?: [number, number] } }
  | { t: 'dim'; viewId: Id; id: Id; before: Project; moved: boolean };

export function DrawingSheet() {
  const project = useApp((s) => s.project);
  const unit = useApp((s) => s.unit);
  const sel = useApp((s) => s.sel);
  const cmd = useApp((s) => s.cmd);
  const kernel = useApp((s) => s.kernel);
  useApp((s) => s.active);
  const drawing = drawingOf() as DrawingDoc;
  const sheet = sheetOf(drawing) as Sheet;
  const [W, H] = SHEET_SIZES[sheet.size];
  const svg = useRef<SVGSVGElement>(null);
  const [vb, setVb] = useState<[number, number, number, number]>([-15, -15, W + 30, H + 30]);
  const drag = useRef<Drag | null>(null);
  const [pending, setPending] = useState<Snap[]>([]);
  const [cursor, setCursor] = useState<P2 | null>(null);

  useEffect(() => setVb([-15, -15, W + 30, H + 30]), [W, H, sheet.id]);
  useEffect(() => setPending([]), [cmd?.t, (cmd as { kind?: string } | null)?.kind]);

  const groups = useMemo<Group[]>(() => {
    if (kernel !== 'ready') return [];
    try {
      return layoutSheet({ project, drawing, sheet, unit, projector: projector(), getBuilt });
    } catch (err) {
      console.error(err);
      return [];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, drawing, sheet, unit, kernel]);

  /** Pointer position in sheet mm (y up). */
  const at = (e: { clientX: number; clientY: number }): P2 => {
    const r = svg.current!.getBoundingClientRect();
    const s = Math.min(r.width / vb[2], r.height / vb[3]);
    const ox = (r.width - vb[2] * s) / 2;
    const oy = (r.height - vb[3] * s) / 2;
    return [vb[0] + (e.clientX - r.left - ox) / s, H - (vb[1] + (e.clientY - r.top - oy) / s)];
  };
  const mmPerPx = (): number => {
    const r = svg.current?.getBoundingClientRect();
    return r ? 1 / Math.min(r.width / vb[2], r.height / vb[3]) : 1;
  };

  const lines = (v: DrawingView): Projected => linesOf(sheet, v);
  const viewAt = (p: P2): DrawingView | null => {
    for (let i = sheet.views.length - 1; i >= 0; i--) {
      const b = viewBox(sheet, sheet.views[i], lines(sheet.views[i]));
      if (p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3]) return sheet.views[i];
    }
    return null;
  };

  const hit = (p: P2): Sel | null => {
    const tol = 5 * mmPerPx();
    let best: { sel: Sel; d: number } | null = null;
    for (const g of groups) {
      if (!g.owner || g.owner.k === 'view') continue;
      const d = g.box && p[0] >= g.box[0] && p[0] <= g.box[2] && p[1] >= g.box[1] && p[1] <= g.box[3] ? 0 : distToPrims(g.prims, p[0], p[1]);
      if (d <= tol && (!best || d < best.d)) best = { sel: g.owner as Sel, d };
    }
    if (best) return best.sel;
    const v = viewAt(p);
    return v ? { k: 'view', id: v.id } : null;
  };

  /** Nearest corner, edge or circle of any view to a sheet point. */
  const snap = (p: P2): Snap | null => {
    const tol = 8 * mmPerPx();
    let best: (Snap & { d: number }) | null = null;
    for (const v of sheet.views) {
      const L = lines(v);
      const b = viewBox(sheet, v, L);
      if (p[0] < b[0] - 5 || p[0] > b[2] + 5 || p[1] < b[1] - 5 || p[1] > b[3] + 5) continue;
      const m = fromSheet(sheet, v, L, p);
      const s = (v.scale ?? sheet.scale) || 1;
      for (const q of L.points) {
        const d = Math.hypot(q[0] - m[0], q[1] - m[1]) * s;
        if (d < tol && (!best || d < best.d - 1e-9)) best = { viewId: v.id, p: q, d: d * 0.5 };
      }
      for (const c of L.circles) {
        const d = Math.abs(Math.hypot(c.c[0] - m[0], c.c[1] - m[1]) - c.r) * s;
        if (d < tol && (!best || d < best.d)) best = { viewId: v.id, p: c.c, circle: c, d };
        const dc = Math.hypot(c.c[0] - m[0], c.c[1] - m[1]) * s;
        if (dc < tol && (!best || dc * 0.5 < best.d)) best = { viewId: v.id, p: c.c, d: dc * 0.5 };
      }
      for (const l of L.visible) {
        if (l.length !== 4) continue;
        const dx = l[2] - l[0];
        const dy = l[3] - l[1];
        const l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((m[0] - l[0]) * dx + (m[1] - l[1]) * dy) / l2)) : 0;
        const d = Math.hypot(m[0] - l[0] - dx * t, m[1] - l[1] - dy * t) * s;
        if (d < tol && (!best || d < best.d)) best = { viewId: v.id, p: [l[0], l[1]], q: [l[2], l[3]], d };
      }
    }
    return best;
  };

  /** The dimension the pending picks and the pointer make. */
  const draftDim = (picks: Snap[], p: P2, isRef: boolean): { viewId: Id; dim: DrawingDim } | null => {
    const first = picks[0];
    if (!first) return null;
    const v = sheet.views.find((x) => x.id === first.viewId);
    if (!v) return null;
    const L = lines(v);
    const id = newId('n');
    if (first.circle) {
      const C = toSheet(sheet, v, L, first.circle.c);
      const d = Math.hypot(p[0] - C[0], p[1] - C[1]) || 1;
      const dir: P2 = [(p[0] - C[0]) / d, (p[1] - C[1]) / d];
      const s = (v.scale ?? sheet.scale) || 1;
      return { viewId: v.id, dim: { id, kind: first.circle.full ? 'diameter' : 'radius', a: first.circle.c, b: [first.circle.c[0] + dir[0] * first.circle.r, first.circle.c[1] + dir[1] * first.circle.r], dir: 'a', off: Math.max(3, d - first.circle.r * s), ...(isRef ? { ref: true } : {}) } };
    }
    const a = first.p;
    const b = first.q ?? picks[1]?.p;
    if (!b || picks[1]?.viewId === undefined ? !first.q : picks[1].viewId !== first.viewId) return null;
    const A = toSheet(sheet, v, L, a);
    const B = toSheet(sheet, v, L, b!);
    const minX = Math.min(A[0], B[0]);
    const maxX = Math.max(A[0], B[0]);
    const minY = Math.min(A[1], B[1]);
    const maxY = Math.max(A[1], B[1]);
    let dir: 'h' | 'v' | 'a';
    if (maxX - minX < 1e-6) dir = 'v';
    else if (maxY - minY < 1e-6) dir = 'h';
    else {
      const outX = p[0] < minX ? minX - p[0] : p[0] > maxX ? p[0] - maxX : 0;
      const outY = p[1] < minY ? minY - p[1] : p[1] > maxY ? p[1] - maxY : 0;
      dir = outX === 0 && outY === 0 ? 'a' : outY >= outX ? 'h' : 'v';
    }
    let off: number;
    if (dir === 'h') off = p[1] >= (minY + maxY) / 2 ? Math.max(2, p[1] - maxY) : Math.min(-2, p[1] - minY);
    else if (dir === 'v') off = p[0] >= (minX + maxX) / 2 ? Math.max(2, p[0] - maxX) : Math.min(-2, p[0] - minX);
    else {
      const l = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
      off = ((p[0] - A[0]) * -(B[1] - A[1]) + (p[1] - A[1]) * (B[0] - A[0])) / l;
    }
    return { viewId: v.id, dim: { id, kind: 'linear', a, b: b!, dir, off, ...(isRef ? { ref: true } : {}) } };
  };

  const clickCommand = (p: P2): boolean => {
    const c = getState().cmd;
    if (!c) return false;
    if (c.t === 'placeView') {
      if (c.kind === 'model' && c.model) placeModelView(c.model, c.orient as DrawingView['orient'], c.display as DrawingView['display'], p, c.exploded);
      else if (c.kind === 'projected' && c.parent) placeProjected(c.parent, p);
      else if ((c.kind === 'section' || c.kind === 'detail') && c.parent) {
        const parent = sheet.views.find((v) => v.id === c.parent);
        if (!parent) return true;
        const L = lines(parent);
        const sn = snap(p);
        let m = sn && sn.viewId === parent.id && !sn.q && !sn.circle ? sn.p : fromSheet(sheet, parent, L, p);
        if (!pending.length) {
          setPending([{ viewId: parent.id, p: m }]);
          return true;
        }
        const a = pending[0].p;
        if (c.kind === 'section') {
          // Nearly upright or nearly flat lines snap straight.
          if (Math.abs(m[0] - a[0]) < Math.abs(m[1] - a[1]) * 0.15) m = [a[0], m[1]];
          else if (Math.abs(m[1] - a[1]) < Math.abs(m[0] - a[0]) * 0.15) m = [m[0], a[1]];
          placeSection(parent.id, a, m);
        } else placeDetail(parent.id, a, Math.hypot(m[0] - a[0], m[1] - a[1]));
        setPending([]);
      }
      return true;
    }
    if (c.t === 'drawDim') {
      if (c.kind === 'ordinate') {
        const sn = snap(p);
        if (!sn) return true;
        const pt = sn.q && Math.hypot(...(fromSheet(sheet, sheet.views.find((v) => v.id === sn.viewId)!, lines(sheet.views.find((v) => v.id === sn.viewId)!), p).map((x, i) => x - sn.q![i]) as [number, number])) < Math.hypot(...(fromSheet(sheet, sheet.views.find((v) => v.id === sn.viewId)!, lines(sheet.views.find((v) => v.id === sn.viewId)!), p).map((x, i) => x - sn.p[i]) as [number, number])) ? sn.q : sn.p;
        const datum = pending[0]?.viewId === sn.viewId ? pending[0].p : pt;
        if (!pending.length || pending[0].viewId !== sn.viewId) setPending([{ viewId: sn.viewId, p: pt }]);
        addDim(sn.viewId, { id: newId('n'), kind: 'ordinate', a: datum, b: pt, dir: ordinate.dir, off: -14 });
        return true;
      }
      const sn = snap(p);
      const ready = pending[0] && (pending[0].circle || pending[0].q || pending.length >= 2);
      if (ready) {
        const d = draftDim(pending, p, c.ref);
        if (d) addDim(d.viewId, d.dim);
        setPending([]);
        return true;
      }
      if (!sn) return true;
      if (pending.length === 1 && (sn.viewId !== pending[0].viewId || sn.circle)) {
        toast('Pick the second point in the same view.');
        return true;
      }
      // A second click on an edge uses its nearer end.
      if (pending.length === 1 && sn.q) {
        const v = sheet.views.find((x) => x.id === sn.viewId)!;
        const m = fromSheet(sheet, v, lines(v), p);
        const near = Math.hypot(m[0] - sn.p[0], m[1] - sn.p[1]) <= Math.hypot(m[0] - sn.q[0], m[1] - sn.q[1]) ? sn.p : sn.q;
        setPending([pending[0], { viewId: sn.viewId, p: near }]);
      } else setPending([...pending, sn]);
      return true;
    }
    if (c.t === 'annotate') {
      const v = viewAt(p);
      const id = newId('n');
      switch (c.kind) {
        case 'note':
          addAnnotation({ id, kind: 'note', x: v ? p[0] + 14 : p[0], y: v ? p[1] + 10 : p[1], text: 'Note', ...(v ? { leader: p } : {}) });
          setState({ cmd: null, leftTab: 'pm' });
          break;
        case 'balloon':
        case 'stacked': {
          if (!v) {
            toast('Click a part in a view to attach the balloon.');
            return true;
          }
          const L = lines(v);
          const m = fromSheet(sheet, v, L, p);
          const near = [...L.parts].sort((x, y) => Math.hypot(x.c[0] - m[0], x.c[1] - m[1]) - Math.hypot(y.c[0] - m[0], y.c[1] - m[1]));
          const items = (c.kind === 'stacked' ? near.slice(0, 2) : near.slice(0, 1)).map((n) => itemNumber(v.model, n.docId, n.configId));
          addAnnotation({ id, kind: 'balloon', x: p[0] + 14, y: p[1] + 12, leader: p, items: items.length ? [...new Set(items)] : ['1'], viewId: v.id });
          break;
        }
        case 'finish':
          addAnnotation({ id, kind: 'finish', x: p[0], y: p[1], text: '3.2' });
          setState({ cmd: null, leftTab: 'pm' });
          break;
        case 'datum':
          addAnnotation({ id, kind: 'datum', x: p[0], y: p[1], text: 'ABCDEFGH'[sheet.annotations.filter((a) => a.kind === 'datum').length % 8] });
          setState({ cmd: null, leftTab: 'pm' });
          break;
        case 'gtol':
          addAnnotation({ id, kind: 'gtol', x: p[0], y: p[1], symbol: 'PERP', tol: '0.1', datum: 'A' });
          setState({ cmd: null, leftTab: 'pm' });
          break;
        case 'weld':
          addAnnotation({ id, kind: 'weld', x: p[0] + 14, y: p[1] + 10, text: 'glue joint', leader: p });
          setState({ cmd: null, leftTab: 'pm' });
          break;
        case 'centerline':
          if (!pending.length) setPending([{ viewId: '', p }]);
          else {
            addAnnotation({ id, kind: 'centerline', a: pending[0].p, b: p });
            setPending([]);
          }
          break;
        case 'centermark':
          if (v) patchView(v.id, { centerMarks: !v.centerMarks });
          break;
      }
      return true;
    }
    return false;
  };

  const onDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    if (e.button === 1 || e.button === 2) {
      drag.current = { t: 'pan', x: e.clientX, y: e.clientY, vb };
      return;
    }
    const p = at(e);
    if (clickCommand(p)) return;
    const h = hit(p);
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    if (!h) {
      if (!additive) select(null);
      drag.current = { t: 'pan', x: e.clientX, y: e.clientY, vb };
      return;
    }
    if (!sel.some((s) => sameSel(s, h)) || additive) select(h, additive);
    if (h.k === 'ddim') {
      if (!h.id.startsWith('model:')) drag.current = { t: 'dim', viewId: h.viewId, id: h.id, before: project, moved: false };
      return;
    }
    const v = h.k === 'view' ? sheet.views.find((x) => x.id === h.id) : null;
    const a = h.k === 'annot' ? sheet.annotations.find((x) => x.id === h.id) : null;
    const t = h.k === 'table' ? sheet.tables.find((x) => x.id === h.id) : null;
    const o = v ?? t ?? (a && a.kind !== 'centerline' ? a : null);
    if (o) drag.current = { t: 'move', sel: h, start: p, before: project, moved: false, orig: { x: o.x, y: o.y } };
  };

  const liveSheet = (fn: (s: Sheet) => Sheet) => {
    const s = getState();
    const d = drawingOf();
    const sh = sheetOf(d);
    if (!d || !sh) return;
    transient(replaceDoc(s.project, { ...d, sheets: d.sheets.map((x) => (x.id === sh.id ? fn(x) : x)) }));
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const p = at(e);
    if (cmd) setCursor(p);
    if (!d) return;
    if (d.t === 'pan') {
      const k = mmPerPx();
      setVb([d.vb[0] - (e.clientX - d.x) * k, d.vb[1] - (e.clientY - d.y) * k, d.vb[2], d.vb[3]]);
      return;
    }
    if (d.t === 'move') {
      const dx = p[0] - d.start[0];
      const dy = p[1] - d.start[1];
      if (!d.moved && Math.hypot(dx, dy) < 3 * mmPerPx()) return;
      d.moved = true;
      const x = d.orig.x + dx;
      const y = d.orig.y + dy;
      const s = d.sel;
      if (s.k === 'view') liveSheet((sh) => ({ ...sh, views: movedViews(sh, s.id, x, y) }));
      else if (s.k === 'annot') liveSheet((sh) => ({ ...sh, annotations: sh.annotations.map((a) => (a.id === s.id && a.kind !== 'centerline' ? { ...a, x, y } : a)) }));
      else if (s.k === 'table') liveSheet((sh) => ({ ...sh, tables: sh.tables.map((t) => (t.id === s.id ? { ...t, x, y } : t)) }));
      return;
    }
    if (d.t === 'dim') {
      d.moved = true;
      liveSheet((sh) => ({
        ...sh,
        views: sh.views.map((v) => {
          if (v.id !== d.viewId) return v;
          const L = linesOf(sh, v);
          return {
            ...v,
            dims: v.dims.map((dm) => {
              if (dm.id !== d.id) return dm;
              const A = toSheet(sh, v, L, dm.a);
              const B = toSheet(sh, v, L, dm.b);
              if (dm.kind === 'radius' || dm.kind === 'diameter') {
                const r = Math.hypot(dm.b[0] - dm.a[0], dm.b[1] - dm.a[1]);
                const dist = Math.hypot(p[0] - A[0], p[1] - A[1]) || 1;
                const dir: P2 = [(p[0] - A[0]) / dist, (p[1] - A[1]) / dist];
                return { ...dm, b: [dm.a[0] + dir[0] * r, dm.a[1] + dir[1] * r] as P2, off: Math.max(3, dist - Math.hypot(B[0] - A[0], B[1] - A[1])) };
              }
              if (dm.kind === 'ordinate') return { ...dm, off: dm.dir === 'h' ? p[1] - A[1] : p[0] - A[0] };
              if (dm.dir === 'h') return { ...dm, off: p[1] >= (A[1] + B[1]) / 2 ? Math.max(2, p[1] - Math.max(A[1], B[1])) : Math.min(-2, p[1] - Math.min(A[1], B[1])) };
              if (dm.dir === 'v') return { ...dm, off: p[0] >= (A[0] + B[0]) / 2 ? Math.max(2, p[0] - Math.max(A[0], B[0])) : Math.min(-2, p[0] - Math.min(A[0], B[0])) };
              const l = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
              return { ...dm, off: ((p[0] - A[0]) * -(B[1] - A[1]) + (p[1] - A[1]) * (B[0] - A[0])) / l };
            }),
          };
        }),
      }));
    }
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d && d.t !== 'pan' && d.moved) commitFrom(d.before);
  };

  const zoomAbout = (e: { clientX: number; clientY: number }, f: number) => {
    const p = at(e);
    const py = H - p[1];
    setVb([p[0] - (p[0] - vb[0]) * f, py - (py - vb[1]) * f, vb[2] * f, vb[3] * f]);
  };
  const onWheel = (e: React.WheelEvent) => zoomAbout(e, Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)));
  usePinch(svg, (f, clientX, clientY) => zoomAbout({ clientX, clientY }, 1 / f));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea')) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && !getState().cmd && getState().sel.length) {
        e.preventDefault();
        deleteSelectedDrawing();
      }
      if (e.key === 'Escape') setPending([]);
      if (e.key === 'f' || e.key === 'F') setVb([-15, -15, W + 30, H + 30]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [W, H]);

  // Preview of what the pending clicks will make.
  const preview: Prim[] = [];
  if (cursor && cmd?.t === 'drawDim' && cmd.kind === 'smart' && pending.length) {
    const d = draftDim(pending, cursor, cmd.ref);
    const v = d && sheet.views.find((x) => x.id === d.viewId);
    if (d && v) {
      const L = lines(v);
      preview.push(...dimPrims(d.dim, toSheet(sheet, v, L, d.dim.a), toSheet(sheet, v, L, d.dim.b), unit));
    } else {
      const v0 = sheet.views.find((x) => x.id === pending[0].viewId);
      if (v0) {
        const A = toSheet(sheet, v0, lines(v0), pending[0].p);
        preview.push({ t: 'circle', cx: A[0], cy: A[1], r: 1.2, w: 0.3 });
      }
    }
  }
  if (cursor && cmd?.t === 'placeView' && pending.length && cmd.parent) {
    const parent = sheet.views.find((v) => v.id === cmd.parent);
    if (parent) {
      const A = toSheet(sheet, parent, lines(parent), pending[0].p);
      if (cmd.kind === 'section') preview.push({ t: 'line', pts: [A[0], A[1], cursor[0], cursor[1]], w: 0.35, dash: [6, 2, 1, 2] });
      else preview.push({ t: 'circle', cx: A[0], cy: A[1], r: Math.hypot(cursor[0] - A[0], cursor[1] - A[1]), w: 0.3 });
    }
  }
  if (cursor && cmd?.t === 'annotate' && cmd.kind === 'centerline' && pending.length) preview.push({ t: 'line', pts: [pending[0].p[0], pending[0].p[1], cursor[0], cursor[1]], w: 0.2, dash: [8, 2, 2, 2] });
  const hot = cursor && cmd?.t === 'drawDim' ? snap(cursor) : null;
  const hotView = hot ? sheet.views.find((v) => v.id === hot.viewId) : null;

  const isSel = (g: Group) => !!g.owner && sel.some((s) => sameSel(s, g.owner as Sel));

  return (
    <div className="viewport sheet-area">
      <svg
        ref={svg}
        className="sheet-svg"
        data-testid="sheet"
        viewBox={vb.join(' ')}
        style={{ cursor: cmd ? 'crosshair' : 'default' }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onWheel={onWheel}
        onContextMenu={(e) => e.preventDefault()}
        onDoubleClick={() => getState().sel.length && setState({ leftTab: 'pm' })}
      >
        <rect x={1.5} y={1.5} width={W} height={H} fill="#00000030" />
        <rect x={0} y={0} width={W} height={H} fill="#fff" stroke="#888" strokeWidth={0.2} />
        {groups.map((g, i) => {
          const on = isSel(g);
          const color = on ? '#0a6fd8' : g.owner?.k === 'ddim' && g.owner.id.startsWith('model:') ? '#444' : '#000';
          return (
            <g key={i}>
              {on && g.box && <rect x={g.box[0]} y={H - g.box[3]} width={g.box[2] - g.box[0]} height={g.box[3] - g.box[1]} fill="#0a6fd810" stroke="#0a6fd8" strokeWidth={0.25} strokeDasharray="2 1" />}
              {g.prims.map((p, j) => (
                <PrimView key={j} p={p} H={H} color={color} />
              ))}
            </g>
          );
        })}
        {preview.map((p, j) => (
          <PrimView key={`p${j}`} p={p} H={H} color="#0a6fd8" />
        ))}
        {hot && hotView && (
          <circle
            cx={toSheet(sheet, hotView, lines(hotView), hot.q && cursor && !hot.circle ? hot.p : hot.p)[0]}
            cy={H - toSheet(sheet, hotView, lines(hotView), hot.p)[1]}
            r={hot.q || hot.circle ? 0 : 1.3}
            fill="none"
            stroke="#e07a00"
            strokeWidth={0.4}
          />
        )}
        {hot && hotView && hot.q && (
          <path
            d={`M${toSheet(sheet, hotView, lines(hotView), hot.p)[0]} ${H - toSheet(sheet, hotView, lines(hotView), hot.p)[1]}L${toSheet(sheet, hotView, lines(hotView), hot.q)[0]} ${H - toSheet(sheet, hotView, lines(hotView), hot.q)[1]}`}
            stroke="#e07a00"
            strokeWidth={0.7}
          />
        )}
        {hot && hotView && hot.circle && <circle cx={toSheet(sheet, hotView, lines(hotView), hot.circle.c)[0]} cy={H - toSheet(sheet, hotView, lines(hotView), hot.circle.c)[1]} r={hot.circle.r * (hotView.scale ?? sheet.scale)} fill="none" stroke="#e07a00" strokeWidth={0.7} />}
      </svg>
      {kernel !== 'ready' && <div className="kernel-note">Loading the geometry engine…</div>}
      {kernel === 'ready' && sheet.views.length === 0 && !cmd && <div className="kernel-note">This sheet is empty. Click Standard 3 View or Model View on the Drawing tab to add views of a part or assembly.</div>}
      <div className="sheet-tabs">
        {drawing.sheets.map((sh) => (
          <button key={sh.id} className={sh.id === sheet.id ? 'on' : ''} onClick={() => updateSheetActive(sh.id)}>
            {sh.name}
          </button>
        ))}
        <button title="Add Sheet" onClick={addSheet}>
          +
        </button>
      </div>
    </div>
  );
}

function updateSheetActive(id: Id): void {
  const d = drawingOf();
  if (!d) return;
  const s = getState();
  setState({ project: replaceDoc(s.project, { ...d, activeSheet: id }), sel: [] });
}

export { updateSheet };
