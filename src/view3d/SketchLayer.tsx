// The open sketch: draws its lines, points, relations and dimensions, and
// runs the sketch tools (line, rectangle, circle, arc, Smart Dimension ...).

import { Html, Line } from '@react-three/drei';
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { commitSketchStep, currentSketch, setSketch } from '../app/actions';
import { dropOffsetHelpers, noteOffsetHelpers, offsetArgs } from '../app/sketchActions';
import { getState, select, setState, toast, useApp, type SketchTool } from '../app/store';
import { poseApply, poseInverse } from '../lib/assembly';
import type { DimType, Id, SkDim, SkEntity, SketchFeature } from '../lib/doc';
import { to2, to3 } from '../lib/frames';
import type { Vec3 } from '../lib/quat';
import { dimDrawing } from '../lib/sketch/dims';
import {
  addArc,
  addArc3,
  addCenterRectangle,
  addCircle,
  addDim,
  addEllipse,
  addLine,
  addPoint,
  addRectangle,
  addRelation,
  addSlot,
  addSpline,
  addTangentArc,
  circumcentre,
  deleteItems,
  entityPoints,
  mirrorEntities,
  offsetEntities,
  ORIGIN,
  type PtIn,
} from '../lib/sketch/edit';
import { arcTargetPoints, referenceOutline, referenceSnap, snapTargets, snapToModel, type ModelSnap } from '../lib/sketch/modelSnap';
import { segPoints, sketchProfiles, type P2 } from '../lib/sketch/profiles';
import { addPolygon, chamferCorner, filletCorner } from '../lib/sketch/corner';
import { setDimension, solveSketch, type SolveResult } from '../lib/sketch/solver';
import { trimEntity } from '../lib/sketch/trim';
import { formatForInput, formatLength, parseLength, type UnitSystem } from '../lib/units';
import { pick, type Shown, type ShownSketch } from './scene';
import type { ViewApi } from './viewApi';

export interface SketchHandlers {
  down(e: PointerEvent): boolean;
  move(e: PointerEvent): void;
  up(e: PointerEvent): void;
  dbl(e: MouseEvent): void;
  key(e: KeyboardEvent): boolean;
}

interface Snap {
  x: number;
  y: number;
  /** Landed on this existing point. */
  id?: Id;
  /** Landed on this line or circle (a coincident relation is added). */
  on?: Id;
  /** Landed on the middle of this line. */
  mid?: Id;
  /** Landed on the model: a corner, the middle of an edge or along an edge of the part. */
  model?: ModelSnap;
  h?: boolean;
  v?: boolean;
}

const statusCache = new WeakMap<SketchFeature, SolveResult>();
/** Blue / black / yellow analysis of a sketch, remembered per sketch. */
export function sketchStatus(sk: SketchFeature): SolveResult {
  let r = statusCache.get(sk);
  if (!r) {
    r = solveSketch(sk);
    statusCache.set(sk, r);
  }
  return r;
}

const RELATION_GLYPH: Record<string, string> = {
  horizontal: '—',
  vertical: '|',
  coincident: '•',
  parallel: '∥',
  perpendicular: '⊥',
  equal: '=',
  tangent: '⌒',
  concentric: '◎',
  midpoint: '⟊',
  collinear: '⋰',
  symmetric: '⇔',
  fix: '⚓',
};

/** One entity as a polyline in sketch coordinates. */
function entityPolyline(sk: SketchFeature, e: SkEntity): P2[] {
  const prof = sketchProfiles(sk.points, [{ ...e, construction: false, refOnly: false }]);
  const loops = [...prof.regions.flatMap((r) => [r.outer, ...r.holes]), ...prof.open];
  const out: P2[] = [];
  for (const l of loops)
    for (const s of l.segs) {
      const pts = segPoints(s);
      if (s.type === 'circle' || s.type === 'ellipse' || (s.type === 'spline' && s.closed)) pts.push(pts[0]);
      out.push(...pts);
    }
  return out;
}

const circlePts = (ctr: P2, r: number): P2[] => Array.from({ length: 49 }, (_, i) => [ctr[0] + r * Math.cos((i / 48) * Math.PI * 2), ctr[1] + r * Math.sin((i / 48) * Math.PI * 2)] as P2);

const distToPolyline = (p: P2, pts: P2[]): number => {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
    best = Math.min(best, Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t));
  }
  return best;
};

interface Props {
  api: ViewApi;
  shown: Shown;
  item: ShownSketch;
  handlers: MutableRefObject<SketchHandlers | null>;
  unit: UnitSystem;
}

export function SketchLayer({ api, shown, item, handlers, unit }: Props) {
  const session = useApp((s) => s.sketch)!;
  const sel = useApp((s) => s.sel);
  const part = useApp((s) => s.project.docs.find((d) => d.id === session.partId));
  const sk = (part?.kind === 'part' ? (part.features.find((f) => f.id === session.sketchId) as SketchFeature | undefined) : undefined) ?? item.placed.sketch;
  const frame = item.placed.frame;
  const tool = session.tool;
  const [draft, setDraft] = useState<Snap[]>([]);
  const [cursor, setCursor] = useState<Snap | null>(null);
  const [dimPick, setDimPick] = useState<Id[]>([]);
  const [modify, setModify] = useState<{ id: Id; text: string } | null>(null);
  const focusedModify = useRef<Id | null>(null);
  if (!modify) focusedModify.current = null;
  const [, force] = useState(0);
  const drag = useRef<{ ids: Id[]; start: P2; orig: Map<Id, P2>; moved: boolean; base: SketchFeature } | null>(null);
  const downAt = useRef<{ x: number; y: number } | null>(null);
  const status = useMemo(() => sketchStatus(sk), [sk]);
  const selIds = useMemo(() => new Set(sel.flatMap((s) => (s.k === 'sk' ? [s.id] : []))), [sel]);
  // Offset Entities: show where the offset outline will land before the green check is pressed.
  const offsetCmd = useApp((s) => (s.cmd?.t === 'offsetEntities' ? s.cmd : null));
  const offsetPreview = useMemo((): P2[][] => {
    if (!offsetCmd || !selIds.size || !(offsetCmd.distance > 0)) return [];
    try {
      const next = offsetEntities(sk, [...selIds], ...offsetArgs(offsetCmd));
      const old = new Set(sk.entities.map((e) => e.id));
      return next.entities.filter((e) => !old.has(e.id)).map((e) => entityPolyline(next, e));
    } catch {
      return [];
    }
  }, [sk, selIds, offsetCmd]);
  // However Offset Entities is left, the reference edges it brought in go again.
  const offsetOpen = !!offsetCmd;
  useEffect(() => {
    if (!offsetOpen) dropOffsetHelpers();
  }, [offsetOpen]);

  // Model edges the sketch follows may have moved since it was last open.
  useEffect(() => {
    if (item.placed.sketch !== sk && item.placed.sketch.id === sk.id && item.placed.sketch.entities.some((e) => e.ext)) {
      const a = JSON.stringify(item.placed.sketch.points);
      if (a !== JSON.stringify(sk.points)) setSketch({ ...sk, points: item.placed.sketch.points, entities: item.placed.sketch.entities }, false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setDraft([]);
    setDimPick([]);
  }, [tool]);
  // Keep on-screen sizes right when the view zooms.
  useEffect(() => {
    const prev = api.onChange;
    api.onChange = () => {
      prev?.();
      force((n) => n + 1);
    };
    return () => {
      api.onChange = prev;
    };
  }, [api]);

  const px = api.mmPerPx();
  // The part's edges, laid onto the sketch plane, for snapping to the face being sketched on.
  const workEdges = shown.workBuilt?.edges;
  const modelTargets = useMemo(() => snapTargets(frame, workEdges ?? []), [frame, workEdges]);
  const P3 = (p: P2): Vec3 => to3(frame, p[0], p[1]);
  const pointAt = (id: Id): P2 => {
    const p = sk.points.find((q) => q.id === id);
    return p ? [p.x, p.y] : [0, 0];
  };

  /** Pointer position in sketch coordinates. */
  const at2 = (e: { clientX: number; clientY: number }): P2 | null => {
    const inv = poseInverse(item.pose);
    const ray = api.ray(e.clientX, e.clientY);
    const o = poseApply(inv, [ray.origin.x, ray.origin.y, ray.origin.z]);
    const far = poseApply(inv, [ray.origin.x + ray.direction.x, ray.origin.y + ray.direction.y, ray.origin.z + ray.direction.z]);
    const d: Vec3 = [far[0] - o[0], far[1] - o[1], far[2] - o[2]];
    const den = d[0] * frame.n[0] + d[1] * frame.n[1] + d[2] * frame.n[2];
    if (Math.abs(den) < 1e-9) return null;
    const t = ((frame.o[0] - o[0]) * frame.n[0] + (frame.o[1] - o[1]) * frame.n[1] + (frame.o[2] - o[2]) * frame.n[2]) / den;
    return to2(frame, [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]);
  };

  const hitPoint = (p: P2, skip: Id[] = []): Id | null => {
    let best: Id | null = null;
    let bd = 9 * px;
    for (const q of sk.points) {
      if (skip.includes(q.id)) continue;
      const d = Math.hypot(q.x - p[0], q.y - p[1]);
      if (d < bd) {
        bd = d;
        best = q.id;
      }
    }
    return best;
  };
  const hitEntity = (p: P2, skip: Id[] = []): Id | null => {
    let best: Id | null = null;
    let bd = 7 * px;
    for (const e of sk.entities) {
      if (skip.includes(e.id)) continue;
      // A reference edge taken from the model often lies right under a drawn line: the drawn line wins.
      const d = distToPolyline(p, entityPolyline(sk, e)) + (e.refOnly ? 3 * px : 0);
      if (d < bd) {
        bd = d;
        best = e.id;
      }
    }
    return best;
  };

  const snapAt = (p: P2, skipPoints: Id[] = []): Snap => {
    const id = hitPoint(p, skipPoints);
    if (id) {
      const q = pointAt(id);
      return { x: q[0], y: q[1], id };
    }
    // Middle of a line.
    for (const e of sk.entities) {
      if (e.type !== 'line' || skipPoints.includes(e.a) || skipPoints.includes(e.b)) continue;
      const a = pointAt(e.a);
      const b = pointAt(e.b);
      const m: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (Math.hypot(m[0] - p[0], m[1] - p[1]) < 7 * px) return { x: m[0], y: m[1], mid: e.id };
    }
    const on = hitEntity(p, sk.entities.filter((e) => entityPoints(e).some((q) => skipPoints.includes(q))).map((e) => e.id));
    if (on) {
      const e = sk.entities.find((x) => x.id === on)!;
      if (e.type === 'line') {
        const a = pointAt(e.a);
        const b = pointAt(e.b);
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1);
        return { x: a[0] + dx * t, y: a[1] + dy * t, on };
      }
      if (e.type === 'circle' || e.type === 'arc') {
        const c = pointAt(e.c);
        const r = e.type === 'circle' ? e.r : Math.hypot(pointAt(e.a)[0] - c[0], pointAt(e.a)[1] - c[1]);
        const l = Math.hypot(p[0] - c[0], p[1] - c[1]) || 1;
        return { x: c[0] + ((p[0] - c[0]) / l) * r, y: c[1] + ((p[1] - c[1]) / l) * r, on };
      }
    }
    // Corners, middles and edges of the part itself.
    const m = snapToModel(p, modelTargets, 9 * px, 7 * px);
    if (m) return { x: m.x, y: m.y, model: m };
    // Level or plumb with the last point placed, or with the origin.
    const out: Snap = { x: p[0], y: p[1] };
    const refs: P2[] = [...draft.slice(-1).map((s): P2 => [s.x, s.y]), [0, 0]];
    for (const r of refs) {
      if (!out.h && Math.abs(p[1] - r[1]) < 6 * px) {
        out.y = r[1];
        out.h = true;
      }
      if (!out.v && Math.abs(p[0] - r[0]) < 6 * px) {
        out.x = r[0];
        out.v = true;
      }
    }
    return out;
  };

  const ptIn = (s: Snap): PtIn => ({ x: s.x, y: s.y, id: s.id });

  /** Tie a freshly made point to what it was dropped on. */
  const tie = (s: SketchFeature, pointId: Id | undefined, snap: Snap): SketchFeature => {
    if (!pointId) return s;
    if (snap.on) return addRelation(s, 'coincident', [pointId, snap.on]);
    if (snap.mid) return addRelation(s, 'midpoint', [pointId, snap.mid]);
    return s;
  };

  const commitSketch = (next: SketchFeature, newIds: Id[] = []) => {
    let s = next;
    const line = getState().sketch?.mirrorLine;
    if (line && newIds.length && s.entities.some((e) => e.id === line)) s = mirrorEntities(s, newIds, line);
    setSketch(s);
  };

  const entity = <T extends SkEntity['type']>(s: SketchFeature, id: Id) => s.entities.find((e) => e.id === id) as Extract<SkEntity, { type: T }>;

  /**
   * Clicks that landed on the model: its edge goes into the sketch as a
   * reference edge, and the click becomes a click on that edge or its corner.
   */
  const onModel = (snaps: Snap[]): [SketchFeature, Snap[]] => {
    let base = sk;
    const out = snaps.map((s): Snap => {
      if (!s.model) return s;
      const r = referenceSnap(base, s.model);
      base = r.sk;
      const hit: Snap = { x: s.x, y: s.y, model: s.model };
      if (r.point) hit.id = r.point;
      else if (s.model.at === 'mid') hit.mid = r.entity;
      else hit.on = r.entity;
      return hit;
    });
    return [base, out];
  };

  /** A click with a drawing tool. */
  const place = (snap: Snap, pts: Snap[] = draft): void => {
    const [base, all] = onModel([...pts, snap]);
    placeIn(base, all);
  };

  const placeIn = (sk: SketchFeature, all: Snap[]): void => {
    const snap = all[all.length - 1];
    const [a, b, c] = all;
    switch (tool) {
      case 'line':
      case 'centerline': {
        if (all.length < 2) return setDraft(all);
        if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) return;
        let [s, id] = addLine(sk, ptIn(a), ptIn(b), { construction: tool === 'centerline' });
        const l = entity<'line'>(s, id);
        s = tie(tie(s, a.id ? undefined : l.a, a), b.id ? undefined : l.b, b);
        commitSketch(s, [id]);
        // Carry on from the end of this line, like SolidWorks' click-click mode.
        const closed = !!b.id && b.id !== l.a && !b.model;
        setDraft(closed ? [] : [{ x: b.x, y: b.y, id: l.b }]);
        return;
      }
      case 'rect':
      case 'centerRect': {
        if (all.length < 2) return setDraft(all);
        if (Math.abs(b.x - a.x) < 1e-6 || Math.abs(b.y - a.y) < 1e-6) return;
        const [s, ids] = tool === 'rect' ? addRectangle(sk, ptIn(a), ptIn(b)) : addCenterRectangle(sk, ptIn(a), ptIn(b));
        commitSketch(s, ids);
        setDraft([]);
        return;
      }
      case 'circle': {
        if (all.length < 2) return setDraft(all);
        const r = Math.hypot(b.x - a.x, b.y - a.y);
        if (r < 1e-6) return;
        let [s, id] = addCircle(sk, ptIn(a), r);
        s = tie(s, a.id ? undefined : entity<'circle'>(s, id).c, a);
        if (b.id) s = addRelation(s, 'coincident', [b.id, id]);
        commitSketch(s, [id]);
        setDraft([]);
        return;
      }
      case 'arc3': {
        if (all.length < 3) return setDraft(all);
        const res = addArc3(sk, ptIn(a), ptIn(b), [c.x, c.y]);
        if (res) commitSketch(res[0], [res[1]]);
        setDraft([]);
        return;
      }
      case 'centerArc': {
        if (all.length < 3) return setDraft(all);
        const r = Math.hypot(b.x - a.x, b.y - a.y);
        const l = Math.hypot(c.x - a.x, c.y - a.y) || 1;
        const end: PtIn = { x: a.x + ((c.x - a.x) / l) * r, y: a.y + ((c.y - a.y) / l) * r, id: c.id };
        const ccw = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) > 0;
        const [s, id] = ccw ? addArc(sk, ptIn(a), ptIn(b), end) : addArc(sk, ptIn(a), end, ptIn(b));
        commitSketch(s, [id]);
        setDraft([]);
        return;
      }
      case 'tangentArc': {
        if (all.length < 2) {
          const line = a.id ? sk.entities.find((e) => e.type === 'line' && (e.a === a.id || e.b === a.id)) : undefined;
          if (!line) {
            toast('Start a tangent arc on the end of a line.');
            return;
          }
          return setDraft(all);
        }
        const line = sk.entities.find((e) => e.type === 'line' && (e.a === a.id || e.b === a.id)) as Extract<SkEntity, { type: 'line' }>;
        const other = pointAt(line.a === a.id ? line.b : line.a);
        const res = addTangentArc(sk, ptIn(a), [a.x - other[0], a.y - other[1]], ptIn(b), line.id);
        if (res) commitSketch(res[0], [res[1]]);
        setDraft([]);
        return;
      }
      case 'ellipse': {
        if (all.length < 3) return setDraft(all);
        const rx = Math.hypot(b.x - a.x, b.y - a.y);
        const rot = Math.atan2(b.y - a.y, b.x - a.x);
        // Minor radius: how far the third click is from the major axis.
        const ry = Math.abs(-(c.x - a.x) * Math.sin(rot) + (c.y - a.y) * Math.cos(rot));
        if (rx < 1e-6 || ry < 1e-6) return;
        const [s, id] = addEllipse(sk, ptIn(a), rx, ry, rot);
        commitSketch(s, [id]);
        setDraft([]);
        return;
      }
      case 'slot': {
        if (all.length < 3) return setDraft(all);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const l = Math.hypot(dx, dy) || 1;
        const w = 2 * Math.abs((-(c.x - a.x) * dy + (c.y - a.y) * dx) / l);
        if (w < 1e-6 || l < 1e-6) return;
        const [s, ids] = addSlot(sk, { x: a.x, y: a.y }, { x: b.x, y: b.y }, w);
        commitSketch(s, ids);
        setDraft([]);
        return;
      }
      case 'polygon': {
        if (all.length < 2) return setDraft(all);
        const o = getState().sketch?.opts;
        const made = addPolygon(sk, ptIn(a), ptIn(b), o?.sides ?? 6, o?.circumscribed ? 'circumscribed' : 'inscribed');
        if (made) commitSketch(made[0], made[1]);
        setDraft([]);
        return;
      }
      case 'spline':
        return setDraft(all);
      case 'point': {
        let [s, id] = addPoint(sk, { x: snap.x, y: snap.y });
        s = tie(s, id, snap);
        commitSketch(s);
        return;
      }
      default:
        return;
    }
  };

  const finishChain = () => {
    // A double-click to finish lands two points on the same spot: keep one.
    const [base, placed] = onModel(draft);
    const pts = placed.filter((p, i) => i === 0 || Math.hypot(p.x - placed[i - 1].x, p.y - placed[i - 1].y) > 1e-6);
    if (tool === 'spline' && pts.length >= 2) {
      const [s, id] = addSpline(base, pts.map(ptIn));
      commitSketch(s, [id]);
    }
    setDraft([]);
  };

  /** Take a model edge as a reference line in the sketch (for dimensions to edges). */
  const referenceEdge = (e: PointerEvent): Id | null => {
    const hit = pick(api, shown, e.clientX, e.clientY, { filter: 'edge', solidsOnly: true });
    if (!hit || hit.sel.k !== 'geo' || hit.sel.ref.t !== 'edge' || hit.sel.ref.sig.kind !== 'line') return null;
    const sig = hit.sel.ref.sig;
    const existing = sk.entities.find((x) => x.ext && JSON.stringify(x.ext) === JSON.stringify(sig));
    if (existing) return existing.id;
    const a = to2(frame, sig.a);
    const b = to2(frame, sig.b);
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) return null;
    const [s, id] = addLine(sk, { x: a[0], y: a[1] }, { x: b[0], y: b[1] }, { infer: false });
    setSketch({ ...s, entities: s.entities.map((x) => (x.id === id ? { ...x, ext: sig, refOnly: true } : x)) }, false);
    return id;
  };

  const placeDim = (items: Id[], pos: P2) => {
    const cur = currentSketch() ?? sk;
    const ents = items.map((i) => cur.entities.find((e) => e.id === i));
    let type: DimType = 'distance';
    if (items.length === 1) {
      const e = ents[0];
      if (!e) return;
      if (e.type === 'circle') type = 'diameter';
      else if (e.type === 'arc') type = 'radius';
      else if (e.type !== 'line') return;
    } else {
      const [e0, e1] = ents;
      const centre = (i: number): P2 | null => {
        const e = ents[i];
        if (!e) {
          const p = cur.points.find((q) => q.id === items[i]);
          return p ? [p.x, p.y] : null;
        }
        if (e.type === 'circle' || e.type === 'arc' || e.type === 'ellipse') {
          const p = cur.points.find((q) => q.id === e.c)!;
          return [p.x, p.y];
        }
        return null;
      };
      if (e0?.type === 'line' && e1?.type === 'line') {
        const pa = (id: Id) => cur.points.find((q) => q.id === id)!;
        const d1: P2 = [pa(e0.b).x - pa(e0.a).x, pa(e0.b).y - pa(e0.a).y];
        const d2: P2 = [pa(e1.b).x - pa(e1.a).x, pa(e1.b).y - pa(e1.a).y];
        const sin = Math.abs(d1[0] * d2[1] - d1[1] * d2[0]) / ((Math.hypot(...d1) || 1) * (Math.hypot(...d2) || 1));
        type = sin > 0.02 ? 'angle' : 'distance';
      } else if (e0?.type !== 'line' && e1?.type !== 'line') {
        const a = centre(0);
        const b = centre(1);
        if (!a || !b) return;
        // Where the number is dropped decides horizontal, vertical or point-to-point.
        const inX = pos[0] > Math.min(a[0], b[0]) && pos[0] < Math.max(a[0], b[0]);
        const inY = pos[1] > Math.min(a[1], b[1]) && pos[1] < Math.max(a[1], b[1]);
        if (inX && !inY) type = 'hdistance';
        else if (inY && !inX) type = 'vdistance';
      }
    }
    let [s, id] = addDim(cur, type, items, undefined, pos);
    const dim = s.dims.find((d) => d.id === id)!;
    if (dim.value < 1e-9 && type !== 'angle') {
      toast('Those two are in the same place, so there is nothing to dimension.');
      return;
    }
    // A dimension that adds nothing new would over define the sketch: make it driven instead.
    const res = solveSketch(s);
    if (res.redundant.includes(id)) {
      s = { ...s, dims: s.dims.map((d) => (d.id === id ? { ...d, driven: true } : d)) };
      toast('That size is already set by other dimensions, so this one is driven (grey) and only reports.');
      setSketch(s, false);
    } else {
      setSketch(s, false);
      setModify({ id, text: type === 'angle' ? String(Math.round(dim.value * 100) / 100) : formatForInput(dim.value, unit) });
    }
    select({ k: 'sk', id });
  };

  const applyModify = () => {
    if (!modify) return;
    const cur = currentSketch() ?? sk;
    const dim = cur.dims.find((d) => d.id === modify.id);
    if (!dim) return setModify(null);
    const val = dim.type === 'angle' ? Number(modify.text) : parseLength(modify.text, unit);
    if (val === null || !Number.isFinite(val) || val <= 0) {
      toast('Type a size bigger than zero.');
      return;
    }
    const res = setDimension(cur, dim.id, val);
    if (!res.ok) {
      toast('The sketch cannot take that size with its other dimensions and relations.');
      return;
    }
    setSketch({ ...cur, points: res.points, entities: res.entities, dims: cur.dims.map((d) => (d.id === dim.id ? { ...d, value: val } : d)) }, false);
    setModify(null);
  };

  handlers.current = {
    down(e) {
      if (e.button !== 0 || e.altKey) return false;
      const p = at2(e);
      if (!p) return false;
      downAt.current = { x: e.clientX, y: e.clientY };
      if (modify) applyModify();
      const offsetting = getState().cmd;
      if (offsetting?.t === 'offsetEntities') {
        // Offset Entities: a click on a line picks it (or lets it go), an edge of the part can be picked
        // the same way, and a click beside the lines says which side the copy goes on.
        const eid = hitEntity(p);
        const edge = eid ? null : snapToModel(p, modelTargets, 0, 7 * px);
        if (eid) select({ k: 'sk', id: eid }, true);
        else if (edge) {
          // The edge comes into the sketch as a reference edge, with the rest of the face outline so Select chain can follow it.
          const one = referenceSnap(sk, edge);
          const all = edge.target.flat ? referenceOutline(one.sk, modelTargets) : { sk: one.sk, made: [] as Id[] };
          noteOffsetHelpers([...(one.sk !== sk ? [one.entity] : []), ...all.made]);
          if (all.sk !== sk) setSketch(all.sk, false);
          select({ k: 'sk', id: one.entity }, true);
        } else setState({ cmd: { ...offsetting, side: p, reverse: false } });
        return true;
      }
      if (tool === 'select') {
        const pid = hitPoint(p);
        const eid = pid ? null : hitEntity(p);
        const id = pid ?? eid;
        if (!id) {
          if (!e.shiftKey && !e.ctrlKey && !e.metaKey) select(null);
          return false;
        }
        const additive = e.shiftKey || e.ctrlKey || e.metaKey;
        if (!selIds.has(id) || additive) select({ k: 'sk', id }, additive);
        // Like SolidWorks, picking sketch items shows their PropertyManager (existing and possible relations).
        if (getState().leftTab !== 'pm') setState({ leftTab: 'pm' });
        const ent = eid ? sk.entities.find((x) => x.id === eid) : null;
        const ids = pid ? [pid] : ent ? entityPoints(ent) : [];
        drag.current = { ids, start: p, orig: new Map(ids.map((i) => [i, pointAt(i)])), moved: false, base: sk };
        return true;
      }
      if (tool === 'trim') {
        const eid = hitEntity(p);
        // Only the clicked piece goes, back to the nearest crossings (the whole thing if it crosses nothing).
        if (eid) setSketch(trimEntity(sk, eid, p));
        return true;
      }
      if (tool === 'dimension') {
        const pid = hitPoint(p);
        const eid = pid ? null : hitEntity(p);
        let id = pid ?? eid;
        if (!id) id = referenceEdge(e);
        if (id && dimPick.length < 2 && !dimPick.includes(id)) {
          setDimPick([...dimPick, id]);
          return true;
        }
        if (dimPick.length) {
          placeDim(dimPick, p);
          setDimPick([]);
        }
        return true;
      }
      if (tool === 'sketchFillet' || tool === 'sketchChamfer') {
        // Click a corner: the two lines are trimmed back and joined by an arc (or a straight cut).
        const pid = hitPoint(p);
        const o = getState().sketch?.opts;
        const size = tool === 'sketchFillet' ? (o?.radius ?? 10) : (o?.chamfer ?? 10);
        const next = pid ? (tool === 'sketchFillet' ? filletCorner(sk, pid, size) : chamferCorner(sk, pid, size)) : null;
        if (next) setSketch(next);
        else toast(pid ? 'That size does not fit this corner. Only corners where two lines meet can be rounded; try a smaller size.' : 'Click a corner where two lines meet.');
        return true;
      }
      place(snapAt(p));
      return true;
    },
    move(e) {
      const p = at2(e);
      if (!p) return;
      const d = drag.current;
      if (d) {
        const dx = p[0] - d.start[0];
        const dy = p[1] - d.start[1];
        if (!d.moved && Math.hypot(dx, dy) < 3 * px) return;
        d.moved = true;
        const targets = d.ids.filter((id) => id !== ORIGIN).map((id) => ({ id, x: d.orig.get(id)![0] + dx, y: d.orig.get(id)![1] + dy }));
        const cur = currentSketch() ?? sk;
        const res = solveSketch(cur, { drag: targets, quick: true });
        if (res.ok) setSketch({ ...cur, points: res.points, entities: res.entities }, false);
        return;
      }
      if (!['select', 'dimension', 'trim', 'sketchFillet', 'sketchChamfer'].includes(tool)) setCursor(snapAt(p));
      else if (cursor) setCursor(null);
    },
    up(e) {
      const d = drag.current;
      drag.current = null;
      const start = downAt.current;
      downAt.current = null;
      if (d) {
        // Dragging a point or a line is one sketch undo step.
        if (d.moved) commitSketchStep(d.base);
        return;
      }
      // Press, drag, release also works for two-click shapes (rectangle, circle, line).
      if (start && draft.length >= 1 && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8 && !['select', 'dimension', 'trim', 'spline', 'point'].includes(tool)) {
        const p = at2(e);
        if (p) place(snapAt(p));
      }
    },
    dbl() {
      if (tool === 'line' || tool === 'centerline' || tool === 'spline') finishChain();
    },
    key(e) {
      if (modify) return false;
      if (e.key === 'Escape') {
        if (draft.length || dimPick.length) {
          if (tool === 'spline') finishChain();
          setDraft([]);
          setDimPick([]);
          return true;
        }
        if (tool !== 'select') {
          setState({ sketch: { ...session, tool: 'select' } });
          return true;
        }
        if (selIds.size) {
          select(null);
          return true;
        }
        return true;
      }
      if (e.key === 'Enter' && (draft.length || tool === 'spline')) {
        finishChain();
        return true;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selIds.size) {
        setSketch(deleteItems(sk, [...selIds]));
        select(null);
        return true;
      }
      return false;
    },
  };

  // ------------------------------------------------------------ what to draw

  const ghost: P2[][] = [];
  if (cursor && draft.length) {
    const [a, b] = draft;
    const c: P2 = [cursor.x, cursor.y];
    if (tool === 'line' || tool === 'centerline') ghost.push([[a.x, a.y], c]);
    else if (tool === 'rect')
      ghost.push([
        [a.x, a.y],
        [c[0], a.y],
        c,
        [a.x, c[1]],
        [a.x, a.y],
      ]);
    else if (tool === 'centerRect')
      ghost.push([
        [2 * a.x - c[0], 2 * a.y - c[1]],
        [c[0], 2 * a.y - c[1]],
        c,
        [2 * a.x - c[0], c[1]],
        [2 * a.x - c[0], 2 * a.y - c[1]],
      ]);
    else if (tool === 'circle') ghost.push(circlePts([a.x, a.y], Math.hypot(c[0] - a.x, c[1] - a.y)));
    else if (tool === 'polygon') {
      const n = Math.max(3, Math.min(40, Math.round(session.opts?.sides ?? 6)));
      const R = Math.hypot(c[0] - a.x, c[1] - a.y);
      const a0 = Math.atan2(c[1] - a.y, c[0] - a.x);
      ghost.push(Array.from({ length: n + 1 }, (_, i): P2 => [a.x + R * Math.cos(a0 + (i / n) * Math.PI * 2), a.y + R * Math.sin(a0 + (i / n) * Math.PI * 2)]));
      ghost.push(circlePts([a.x, a.y], session.opts?.circumscribed ? R : R * Math.cos(Math.PI / n)));
    }
    else if (tool === 'arc3' && b) {
      const ctr = circumcentre([a.x, a.y], [b.x, b.y], c);
      if (ctr) ghost.push(circlePts(ctr, Math.hypot(a.x - ctr[0], a.y - ctr[1])));
    } else if (tool === 'arc3' || tool === 'tangentArc' || tool === 'slot') ghost.push([[a.x, a.y], b ? [b.x, b.y] : c]);
    else if (tool === 'centerArc') {
      ghost.push([[a.x, a.y], c]);
      if (b) ghost.push(circlePts([a.x, a.y], Math.hypot(b.x - a.x, b.y - a.y)));
    } else if (tool === 'ellipse') ghost.push([[a.x, a.y], b ? [b.x, b.y] : c]);
    else if (tool === 'spline') ghost.push([...draft.map((s): P2 => [s.x, s.y]), c]);
    if (tool === 'slot' && b) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l = Math.hypot(dx, dy) || 1;
      const w = Math.abs((-(c[0] - a.x) * dy + (c[1] - a.y) * dx) / l);
      const n: P2 = [(-dy / l) * w, (dx / l) * w];
      ghost.push([
        [a.x + n[0], a.y + n[1]],
        [b.x + n[0], b.y + n[1]],
      ]);
      ghost.push([
        [a.x - n[0], a.y - n[1]],
        [b.x - n[0], b.y - n[1]],
      ]);
    }
  }

  const over = status.status === 'over';
  const colorOf = (e: SkEntity): string => {
    if (selIds.has(e.id) || dimPick.includes(e.id)) return '#ff8a00';
    if (e.refOnly || e.ext) return '#8a6d3b';
    if (over) return '#c9a200';
    return status.free.has(e.id) ? '#1f5fd6' : '#111111';
  };
  const fmt = (d: SkDim): string => {
    const v = d.driven ? (status.driven[d.id] ?? d.value) : d.value;
    const text = d.type === 'angle' ? `${Math.round(v * 100) / 100}°` : `${d.type === 'radius' ? 'R' : d.type === 'diameter' ? '⌀' : ''}${formatLength(v, unit)}`;
    return d.driven ? `(${text})` : text;
  };
  const gap = 14 * px;
  const pts = sk.points.filter((p) => p.id !== ORIGIN);
  const ptColor = (id: Id) => (selIds.has(id) || dimPick.includes(id) ? '#ff8a00' : status.free.has(id) ? '#1f5fd6' : '#111111');
  // Stack relation icons so several on one line sit side by side.
  const glyphAt = new Map<string, number>();
  const lineProps = { depthTest: false, transparent: true } as const;

  return (
    <group position={item.pose.pos} quaternion={item.pose.quat} renderOrder={20}>
      {/* sketch origin */}
      <Line points={[P3([0, 0]), P3([18 * px, 0])]} color="#d22" lineWidth={2} {...lineProps} />
      <Line points={[P3([0, 0]), P3([0, 18 * px])]} color="#d22" lineWidth={2} {...lineProps} />
      {sk.entities.map((e) => {
        const line = entityPolyline(sk, e).map(P3);
        if (line.length < 2) return null;
        const dashed = !!e.construction || !!e.refOnly;
        return <Line key={e.id} points={line} color={colorOf(e)} lineWidth={selIds.has(e.id) ? 3 : 2} dashed={dashed} dashSize={6 * px} gapSize={4 * px} {...lineProps} />;
      })}
      {pts.map((p) => (
        <mesh key={p.id} position={P3([p.x, p.y])} quaternion={api.quat} renderOrder={21}>
          <circleGeometry args={[(selIds.has(p.id) ? 4.5 : 3) * px, 12]} />
          <meshBasicMaterial color={ptColor(p.id)} depthTest={false} transparent />
        </mesh>
      ))}
      {ghost.map((g, i) => (
        <Line key={`g${i}`} points={g.map(P3)} color="#1f5fd6" lineWidth={1.5} {...lineProps} />
      ))}
      {offsetPreview.map((g, i) => (g.length > 1 ? <Line key={`o${i}`} points={g.map(P3)} color="#e0b000" lineWidth={2} {...lineProps} /> : null))}
      {draft.length > 0 && cursor && (cursor.h || cursor.v) && (
        <Line points={[P3([draft[draft.length - 1].x, draft[draft.length - 1].y]), P3([cursor.x, cursor.y])]} color="#e0b000" lineWidth={1} dashed dashSize={4 * px} gapSize={4 * px} {...lineProps} />
      )}
      {cursor?.model && (
        <Line
          points={(cursor.model.target.type === 'line' ? [cursor.model.target.a, cursor.model.target.b] : cursor.model.target.type === 'arc' ? arcTargetPoints(cursor.model.target) : circlePts(cursor.model.target.c, cursor.model.target.r)).map(P3)}
          color="#e08a00"
          lineWidth={3}
          {...lineProps}
        />
      )}
      {cursor && (cursor.id || cursor.on || cursor.mid || cursor.model) && (
        <mesh position={P3([cursor.x, cursor.y])} quaternion={api.quat} renderOrder={22}>
          <ringGeometry args={[4 * px, 6 * px, 16]} />
          <meshBasicMaterial color="#e08a00" depthTest={false} transparent />
        </mesh>
      )}
      {sk.relations.map((r) => {
        const first = r.items[0];
        const e = sk.entities.find((x) => x.id === first);
        let at: P2;
        if (e) {
          const pl = entityPolyline(sk, e);
          at = pl[Math.floor(pl.length / 2)] ?? [0, 0];
          if (e.type === 'line') {
            const a = pointAt(e.a);
            const b = pointAt(e.b);
            at = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          }
        } else at = pointAt(first);
        const key = `${Math.round(at[0] / px / 4)}:${Math.round(at[1] / px / 4)}`;
        const n = glyphAt.get(key) ?? 0;
        glyphAt.set(key, n + 1);
        return (
          <Html key={r.id} position={P3([at[0] + (10 + n * 15) * px, at[1] + 10 * px])} center zIndexRange={[5, 0]}>
            <div
              className={`rel-glyph${selIds.has(r.id) ? ' selected' : ''}`}
              title={`${r.type[0].toUpperCase()}${r.type.slice(1)} relation. Click, then press Delete to remove it.`}
              onPointerDown={(ev) => {
                ev.stopPropagation();
                select({ k: 'sk', id: r.id });
              }}
            >
              {RELATION_GLYPH[r.type] ?? '?'}
            </div>
          </Html>
        );
      })}
      {sk.dims.map((d) => {
        const g = dimDrawing(sk.points, sk.entities, d, gap);
        if (!g) return null;
        const color = selIds.has(d.id) ? '#ff8a00' : d.driven ? '#888888' : status.redundant.includes(d.id) ? '#c9a200' : '#333333';
        return (
          <group key={d.id}>
            {g.lines.map((l, i) => (
              <Line key={i} points={l.map(P3)} color={color} lineWidth={1} {...lineProps} />
            ))}
            {g.arrows.map((a, i) => {
              const back: P2 = [a.tip[0] - a.dir[0] * 9 * px, a.tip[1] - a.dir[1] * 9 * px];
              const side: P2 = [-a.dir[1] * 3 * px, a.dir[0] * 3 * px];
              return (
                <Line
                  key={`a${i}`}
                  points={[P3([back[0] + side[0], back[1] + side[1]]), P3(a.tip), P3([back[0] - side[0], back[1] - side[1]])]}
                  color={color}
                  lineWidth={1}
                  {...lineProps}
                />
              );
            })}
            <Html position={P3(g.text)} center zIndexRange={[6, 0]}>
              {modify?.id === d.id ? (
                <div className="modify-box" onPointerDown={(ev) => ev.stopPropagation()}>
                  <div className="modify-title">Modify</div>
                  <input
                    autoFocus
                    // The click that placed the dimension is still finishing and would take the focus
                    // straight back to the page, so focus again once it is over: then typing goes in the box.
                    ref={(el) => {
                      if (el && focusedModify.current !== d.id) {
                        focusedModify.current = d.id;
                        setTimeout(() => (el.focus(), el.select()), 0);
                        setTimeout(() => document.activeElement !== el && (el.focus(), el.select()), 120);
                      }
                    }}
                    aria-label="Dimension value"
                    value={modify.text}
                    onFocus={(ev) => ev.target.select()}
                    onChange={(ev) => setModify({ id: d.id, text: ev.target.value })}
                    onKeyDown={(ev) => {
                      ev.stopPropagation();
                      if (ev.key === 'Enter') applyModify();
                      if (ev.key === 'Escape') setModify(null);
                    }}
                  />
                  <button className="ok" title="Save the value (Enter)" onClick={applyModify}>
                    ✓
                  </button>
                  <button className="no" title="Cancel (Esc)" onClick={() => setModify(null)}>
                    ✕
                  </button>
                </div>
              ) : (
                <div
                  className={`dim-label${selIds.has(d.id) ? ' selected' : ''}${d.driven ? ' driven' : ''}`}
                  title={`${d.name}@${sk.name}. Double-click to change it; drag to move it.`}
                  onPointerDown={(ev) => {
                    ev.stopPropagation();
                    select({ k: 'sk', id: d.id });
                    if (ev.button !== 0) return;
                    const startX = ev.clientX;
                    const startY = ev.clientY;
                    const before = currentSketch();
                    // Keep the spot of the number that was grabbed under the pointer, so it does not jump.
                    const grab = at2(ev);
                    const off: P2 = grab ? [g.text[0] - grab[0], g.text[1] - grab[1]] : [0, 0];
                    let moved = false;
                    const move = (m: PointerEvent) => {
                      if (!moved && Math.hypot(m.clientX - startX, m.clientY - startY) < 4) return;
                      moved = true;
                      const p = at2(m);
                      const cur = currentSketch();
                      if (p && cur) setSketch({ ...cur, dims: cur.dims.map((x) => (x.id === d.id ? { ...x, pos: [p[0] + off[0], p[1] + off[1]] } : x)) }, false);
                    };
                    const up = () => {
                      window.removeEventListener('pointermove', move);
                      window.removeEventListener('pointerup', up);
                      window.removeEventListener('pointercancel', up);
                      // The whole drag is one undo step.
                      if (moved && before) commitSketchStep(before);
                    };
                    window.addEventListener('pointermove', move);
                    window.addEventListener('pointerup', up);
                    window.addEventListener('pointercancel', up);
                  }}
                  onDoubleClick={(ev) => {
                    ev.stopPropagation();
                    if (!d.driven) setModify({ id: d.id, text: d.type === 'angle' ? String(d.value) : formatForInput(d.value, unit) });
                  }}
                >
                  {fmt(d)}
                </div>
              )}
            </Html>
          </group>
        );
      })}
    </group>
  );
}

export type { SketchTool };
