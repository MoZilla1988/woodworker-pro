// Builds the sheet metal features of a part (Base-Flange, Edge-Flange, Hem,
// Jog, Unfold ...) on top of the flange-and-bend model in sheetmetal.ts.

import type { Shape3D } from 'replicad';
import type { EdgeSig, FaceSig, Feature, Frame, Id, SheetMetalFeatureType } from './doc';
import { regionFace, sketchOf, smRefresh, type Ctx } from './build';
import { kernel } from './kernel';
import { add, cross, dot, len, normalize, scale, sub, type Vec3 } from './quat';
import {
  addFlange,
  DEFAULT_SHEET,
  extendPanel,
  fApply,
  fCompose,
  fDir,
  findBendByAxis,
  findEdge,
  findPanelByFace,
  fInverse,
  flangeSetback,
  flangeStraight,
  fLocal,
  jogMiddle,
  miterWalls,
  panelFrames,
  place,
  splitAndBend,
  XY,
  type EdgeHit,
  type SmState,
} from './sheetmetal';
import { sketchProfiles, type Loop, type P2 } from './sketch/profiles';
import { to3 } from './frames';
import { buildSheetFeature2 } from './sheetbuild2';

const SHEET_TYPES: SheetMetalFeatureType[] = [
  'sheetMetal',
  'baseFlange',
  'edgeFlange',
  'miterFlange',
  'hem',
  'sketchedBend',
  'jog',
  'unfold',
  'fold',
  'flatPattern',
  'breakCorner',
  'closedCorner',
  'convertSheet',
  'rip',
  'flattenBends',
  'processBends',
  'loftedBend',
  'formTool',
];

export const isSheetFeature = (f: Feature): boolean => (SHEET_TYPES as string[]).includes(f.type);

const RAD = Math.PI / 180;

function needSheet(ctx: Ctx): SmState {
  if (!ctx.sm) throw new Error('Start with a Base-Flange: this needs a sheet metal part.');
  return ctx.sm;
}

/** The straight lines of an open sketch outline, in order, as 2D points. */
function chainPoints(chain: Loop): P2[] {
  const pts: P2[] = [];
  for (const s of chain.segs) {
    if (s.type !== 'line') throw new Error('Sheet metal outlines are made of straight lines; the corners become bends.');
    if (!pts.length) pts.push(s.a);
    pts.push(s.b);
  }
  return pts;
}

function edgeHit(ctx: Ctx, st: SmState, e: EdgeSig): EdgeHit {
  if (e.kind !== 'line') throw new Error('Pick straight edges of the sheet.');
  const hit = findEdge(st, panelFrames(st, 'display'), e.a, e.b);
  if (!hit) throw new Error('One of the edges is not an edge along the sheet. Pick the long edges on the top or bottom of a flange.');
  void ctx;
  return hit;
}

function panelFromFace(st: SmState, sig: FaceSig | null | undefined): Id | null {
  if (!sig || sig.kind !== 'plane') return null;
  return findPanelByFace(st, panelFrames(st, 'display'), sig.p, sig.n);
}

/** Flanges of one feature that meet at a corner of the same panel get mitred with a gap. */
function cornerPass(st0: SmState, made: { hit: EdgeHit; up: boolean; setback: number; xs: number; xe: number; bendId: Id; walls: Id[] }[], gap: number): SmState {
  let st = st0;
  const t = st.params.thickness;
  for (let i = 0; i < made.length; i++)
    for (let j = i + 1; j < made.length; j++) {
      const a = made[i];
      const b = made[j];
      if (a.hit.panel !== b.hit.panel || a.up !== b.up) continue;
      const ends = (m: typeof a): [Vec3, Vec3] => [add(m.hit.A, scale(m.hit.E, m.hit.x0)), add(m.hit.A, scale(m.hit.E, m.hit.x1))];
      const [a0, a1] = ends(a);
      const [b0, b1] = ends(b);
      let aEnd: boolean | null = null;
      let bEnd: boolean | null = null;
      for (const [pa, ae] of [
        [a0, false],
        [a1, true],
      ] as const)
        for (const [pb, be] of [
          [b0, false],
          [b1, true],
        ] as const)
          if (len(sub(pa, pb)) < 1e-3) {
            aEnd = ae;
            bEnd = be;
          }
      if (aEnd === null || bEnd === null) continue;
      const sin = Math.max(0.2, len(cross(a.hit.E, b.hit.E)));
      // Bends stop at the other flange's bend line, leaving a corner relief.
      const trim = (m: typeof a, atEnd: boolean, by: number) => {
        st = { ...st, bends: st.bends.map((x) => (x.id !== m.bendId ? x : atEnd ? { ...x, x1: Math.min(x.x1, m.hit.x1 - by) } : { ...x, x0: Math.max(x.x0, m.hit.x0 + by) })) };
      };
      trim(a, aEnd, b.setback / sin);
      trim(b, bEnd, a.setback / sin);
      const full = (m: typeof a, atEnd: boolean) => (atEnd ? m.xe >= m.hit.x1 - 1e-6 : m.xs <= m.hit.x0 + 1e-6);
      // Walls reach past the corner, then get mitred.
      const n = Math.min(a.walls.length, b.walls.length);
      for (let w = 0; w < n; w++) {
        const over = 2 * (t + st.params.radius) + t;
        if (full(a, aEnd)) st = extendPanel(st, a.walls[w], aEnd, over);
        if (full(b, bEnd)) st = extendPanel(st, b.walls[w], bEnd, over);
        st = miterWalls(st, a.walls[w], b.walls[w], gap);
      }
    }
  return st;
}

export function buildSheetFeature(ctx: Ctx, f: Feature): void {
  const k = kernel();
  switch (f.type) {
    case 'sheetMetal': {
      ctx.smParams = f.params;
      return;
    }
    case 'baseFlange': {
      const params = f.params ?? ctx.smParams ?? DEFAULT_SHEET;
      const t = params.thickness;
      if (!(t > 0)) throw new Error('The sheet thickness must be more than zero.');
      const { frame, sketch } = sketchOf(ctx, f.sketchId);
      const prof = sketchProfiles(sketch.points, sketch.entities);
      if (ctx.sm) {
        // A closed outline on a face of the sheet: a Tab, added to that flange.
        const st = ctx.sm;
        if (!prof.regions.length) throw new Error('A Tab needs a closed outline sketched on a face of the sheet.');
        const frames = panelFrames(st, 'display');
        const id = findPanelByFace(st, frames, frame.o, frame.n) ?? findPanelByFace(st, frames, add(frame.o, scale(frame.x, 0)), frame.n);
        const pan = id ?? st.panels.find((p) => {
          const l = fLocal(frames[p.id], frame.o);
          return Math.abs(Math.abs(dot(frame.n, frames[p.id].n)) - 1) < 1e-4 && (Math.abs(l[2]) < 1e-3 || Math.abs(l[2] - t) < 1e-3);
        })?.id;
        if (!pan) throw new Error('Sketch the Tab on a flat face of the sheet.');
        const local = fCompose(fInverse(frames[pan]), frame);
        const flat: Frame = { ...local, o: [local.o[0], local.o[1], 0] };
        let slab = st.panels.find((p) => p.id === pan)!.slab;
        for (const r of prof.regions) slab = slab.fuse(k.basicFaceExtrusion(regionFace(flat, r), new k.Vector([0, 0, t])) as Shape3D);
        ctx.sm = { ...st, panels: st.panels.map((p) => (p.id === pan ? { ...p, slab } : p)) };
        smRefresh(ctx);
        return;
      }
      if (prof.regions.length) {
        // A closed outline: a flat plate.
        let slab: Shape3D | null = null;
        for (const r of prof.regions) {
          const s = k.basicFaceExtrusion(regionFace(XY, r), new k.Vector([0, 0, t])) as Shape3D;
          slab = slab ? slab.fuse(s) : s;
        }
        let rootFrame: Frame = f.reverse ? { ...frame, o: sub(frame.o, scale(frame.n, t)) } : frame;
        if (f.flip) rootFrame = { ...rootFrame, o: sub(rootFrame.o, scale(frame.n, f.reverse ? -t : t)) };
        ctx.sm = { params, panels: [{ id: `${f.id}p`, slab: slab! }], bends: [], root: `${f.id}p`, rootFrame, flat: [], fixed: null, flatPattern: false, flatFixed: null };
        smRefresh(ctx);
        return;
      }
      const chain = prof.open[0];
      if (!chain) throw new Error('The sketch is empty.');
      // An open outline of lines: pulled to a depth, with a bend at every corner.
      const pts2 = chainPoints(chain);
      const pts = pts2.map((p) => to3(frame, p[0], p[1]));
      const D = f.depth;
      if (!(D > 0)) throw new Error('The depth must be more than zero.');
      const xdir = scale(frame.n, f.flip ? -1 : 1);
      const dirs = pts.slice(1).map((p, i) => normalize(sub(p, pts[i])));
      const lens = pts.slice(1).map((p, i) => len(sub(p, pts[i])));
      const R = params.radius;
      const turns = dirs.slice(1).map((d, i) => {
        const nPrev = cross(xdir, dirs[i]);
        const angle = Math.acos(Math.max(-1, Math.min(1, dot(dirs[i], d)))) / RAD;
        const up = dot(d, nPrev) > 0;
        const outer = up !== !!f.reverse;
        return { angle, up, sb: (outer ? R + t : R) * Math.tan(Math.min(angle, 179) * RAD * 0.5) };
      });
      const straight = lens.map((L, i) => L - (i > 0 ? turns[i - 1].sb : 0) - (i < turns.length ? turns[i].sb : 0));
      if (straight.some((s) => s <= 1e-6)) throw new Error('A line of the outline is too short for the bend radius. Make it longer or use a smaller radius.');
      const n1 = cross(xdir, dirs[0]);
      let o = pts[0];
      if (f.end === 'midplane') o = sub(o, scale(xdir, D / 2));
      if (f.reverse) o = sub(o, scale(n1, t));
      const rootId = `${f.id}p`;
      let st: SmState = {
        params,
        panels: [{ id: rootId, slab: k.makeBox([0, 0, 0], [D, straight[0], t]) as Shape3D }],
        bends: [],
        root: rootId,
        rootFrame: { o, x: xdir, y: dirs[0], n: n1 },
        flat: [],
        fixed: null,
        flatPattern: false,
        flatFixed: null,
      };
      let prev = rootId;
      turns.forEach((tn, i) => {
        if (tn.angle < 1e-6) return;
        const hit: EdgeHit = { panel: prev, A: [0, straight[i], 0], E: [1, 0, 0], W: [0, 1, 0], x0: 0, x1: D, top: tn.up };
        const r = addFlange(st, { hit, angle: tn.angle, radius: R, straight: straight[i + 1], setback: 0, up: tn.up, xs: 0, xe: D, id: `${f.id}.${i + 1}`, feature: f.id });
        st = r.st;
        prev = r.child!;
      });
      ctx.sm = st;
      smRefresh(ctx);
      return;
    }
    case 'edgeFlange':
    case 'hem': {
      let st = needSheet(ctx);
      const t = st.params.thickness;
      if (!f.edges.length) throw new Error('Pick at least one edge of the sheet.');
      const made: Parameters<typeof cornerPass>[1] = [];
      const hits = f.edges.map((e) => edgeHit(ctx, st, e));
      hits.forEach((hit, i) => {
        let angle: number;
        let R: number;
        let straight: number;
        let setback: number;
        if (f.type === 'edgeFlange') {
          angle = f.angle;
          R = f.radius ?? st.params.radius;
          if (!(angle > 0 && angle < 180)) throw new Error('The flange angle must be between 0 and 180 degrees.');
          straight = flangeStraight(f.length, f.lengthRef, angle, R, t);
          setback = flangeSetback(f.position, angle, R, t, f.lengthRef);
        } else {
          angle = f.kind === 'closed' || f.kind === 'open' ? 180 : f.angle;
          R = f.kind === 'closed' ? 0.0001 : f.kind === 'open' ? f.gap / 2 : f.radius;
          if (!(R > 0)) throw new Error('The hem gap or radius must be more than zero.');
          straight = f.kind === 'rolled' ? 0 : f.kind === 'tearDrop' ? f.length : f.length - (R + t);
          setback = f.position === 'materialInside' ? R + t : 0;
        }
        if (f.type === 'edgeFlange' && straight <= 1e-6) throw new Error('The flange is too short for its bend. Make it longer.');
        const xs = hit.x0 + (f.type === 'edgeFlange' ? (f.offsetStart ?? 0) : 0);
        const xe = hit.x1 - (f.type === 'edgeFlange' ? (f.offsetEnd ?? 0) : 0);
        if (xe - xs <= 1e-6) throw new Error('The flange offsets leave no width.');
        const up = hit.top !== !!f.reverse;
        const r = addFlange(st, { hit, angle, radius: R, straight: Math.max(0, straight), setback, up, xs, xe, id: `${f.id}.${i}`, feature: f.id });
        st = r.st;
        made.push({ hit, up, setback, xs, xe, bendId: r.bend.id, walls: r.child ? [r.child] : [] });
      });
      if (f.type === 'edgeFlange') st = cornerPass(st, made, Math.max(f.gap, 0.001));
      ctx.sm = st;
      smRefresh(ctx);
      return;
    }
    case 'miterFlange': {
      let st = needSheet(ctx);
      const t = st.params.thickness;
      const R = f.radius ?? st.params.radius;
      if (!f.edges.length) throw new Error('Pick the edges the miter flange runs along.');
      const { frame, sketch } = sketchOf(ctx, f.sketchId);
      const chain = sketchProfiles(sketch.points, sketch.entities).open[0];
      if (!chain) throw new Error('The miter flange needs an open profile sketch of lines, drawn at the end of an edge.');
      const world = chainPoints(chain).map((p) => to3(frame, p[0], p[1]));
      const hits = f.edges.map((e) => edgeHit(ctx, st, e));
      const frames = panelFrames(st, 'display');
      const h0 = hits[0];
      const f0 = frames[h0.panel];
      const toWN = (p: Vec3): [number, number] => {
        const l = fLocal(f0, p);
        const d = sub(l, h0.A);
        return [dot(d, h0.W), l[2]];
      };
      let prof = world.map(toWN);
      // Start from the end that touches the edge.
      const off = (q: [number, number]) => Math.hypot(q[0], Math.min(Math.abs(q[1]), Math.abs(q[1] - t)));
      if (off(prof[prof.length - 1]) < off(prof[0])) prof = prof.reverse();
      const segs = prof.slice(1).map((p, i) => [p[0] - prof[i][0], p[1] - prof[i][1]] as [number, number]);
      const lens = segs.map((s) => Math.hypot(s[0], s[1]));
      const dirs = segs.map((s, i) => [s[0] / lens[i], s[1] / lens[i]] as [number, number]);
      const steps: { angle: number; up: boolean }[] = [];
      steps.push({ angle: Math.atan2(Math.abs(dirs[0][1]), dirs[0][0]) / RAD, up: dirs[0][1] > 0 });
      for (let i = 1; i < dirs.length; i++) {
        const a = dirs[i - 1];
        const b = dirs[i];
        const turn = Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]) / RAD;
        steps.push({ angle: Math.abs(turn), up: turn > 0 });
      }
      // The profile line runs on one face of the sheet all the way: inside some bends, outside others.
      const onTop = prof[0][1] > t / 2;
      const sb = (i: number) => (onTop === steps[i].up ? R : R + t) * Math.tan(Math.min(steps[i].angle, 179) * RAD * 0.5);
      const straight = lens.map((L, i) => L - sb(i) - (i + 1 < steps.length ? sb(i + 1) : 0));
      if (straight.some((s) => s <= 1e-6)) throw new Error('A line of the miter profile is too short for the bend radius.');
      const made: Parameters<typeof cornerPass>[1] = [];
      hits.forEach((hit, ei) => {
        const xs = hit.x0 + (f.offsetStart ?? 0);
        const xe = hit.x1 - (f.offsetEnd ?? 0);
        const setback = flangeSetback(f.position, steps[0].angle, R, t);
        const up0 = hits[0].top === hit.top ? steps[0].up : !steps[0].up;
        const r = addFlange(st, { hit, angle: steps[0].angle, radius: R, straight: straight[0], setback, up: up0, xs, xe, id: `${f.id}.${ei}`, feature: f.id });
        st = r.st;
        const walls = [r.child!];
        let prev = r.child!;
        for (let i = 1; i < steps.length; i++) {
          const h: EdgeHit = { panel: prev, A: [0, straight[i - 1], 0], E: [1, 0, 0], W: [0, 1, 0], x0: xs, x1: xe, top: steps[i].up };
          const ri = addFlange(st, { hit: h, angle: steps[i].angle, radius: R, straight: straight[i], setback: 0, up: steps[i].up, xs, xe, id: `${f.id}.${ei}.${i}`, feature: f.id });
          st = ri.st;
          prev = ri.child!;
          walls.push(prev);
        }
        made.push({ hit, up: up0, setback, xs, xe, bendId: r.bend.id, walls });
      });
      st = cornerPass(st, made, Math.max(f.gap, 0.001));
      ctx.sm = st;
      smRefresh(ctx);
      return;
    }
    case 'sketchedBend':
    case 'jog': {
      let st = needSheet(ctx);
      const t = st.params.thickness;
      const R = f.radius ?? st.params.radius;
      const { frame, sketch } = sketchOf(ctx, f.sketchId);
      const line = sketch.entities.find((e) => e.type === 'line' && !e.construction);
      if (line?.type !== 'line') throw new Error('Sketch one straight line across a face of the sheet.');
      const P = (id: Id) => {
        const p = sketch.points.find((x) => x.id === id)!;
        return to3(frame, p.x, p.y);
      };
      const a = P(line.a);
      const b = P(line.b);
      const frames = panelFrames(st, 'display');
      const panel = findPanelByFace(st, frames, scale(add(a, b), 0.5), frame.n);
      if (!panel) throw new Error('Sketch the bend line on a flat face of the sheet.');
      const pf = frames[panel];
      const la = fLocal(pf, a);
      const lb = fLocal(pf, b);
      const onTop = la[2] > t / 2;
      const up = onTop !== !!f.reverse;
      let fixedAt: Vec3 | null = null;
      if (f.fixed) {
        const fp = panelFromFace(st, f.fixed);
        if (fp === panel) fixedAt = fLocal(pf, f.fixed.p);
      }
      if (!(f.angle > 0 && f.angle < 180)) throw new Error('The bend angle must be between 0 and 180 degrees.');
      const lineOn = { panel, p: [la[0], la[1], 0] as Vec3, d: [lb[0] - la[0], lb[1] - la[1], 0] as Vec3, fixedAt };
      if (f.type === 'sketchedBend') st = splitAndBend(st, lineOn, { angle: f.angle, radius: R, up, position: f.position, id: f.id, feature: f.id });
      else {
        const middle = jogMiddle(f.offset, f.dimPos, f.angle, R, up, t);
        st = splitAndBend(st, lineOn, { angle: f.angle, radius: R, up, position: f.position, id: f.id, feature: f.id, jog: { middle, fixProjected: f.fixProjected } });
      }
      ctx.sm = st;
      smRefresh(ctx);
      return;
    }
    case 'unfold':
    case 'fold': {
      const st = needSheet(ctx);
      const all = st.bends.map((b) => b.id);
      const ids = f.bends === 'all' ? all : f.bends.filter((b) => all.includes(b));
      if (!ids.length) throw new Error('Pick the bends (the round faces).');
      if (f.type === 'unfold') {
        const fixed = panelFromFace(st, f.fixed) ?? st.fixed ?? st.root;
        ctx.sm = { ...st, flat: [...new Set([...st.flat, ...ids])], fixed };
      } else {
        const flat = st.flat.filter((b) => !ids.includes(b));
        ctx.sm = { ...st, flat, fixed: flat.length ? st.fixed : null };
      }
      smRefresh(ctx);
      return;
    }
    case 'flatPattern': {
      const st = needSheet(ctx);
      ctx.sm = { ...st, flatPattern: true, flatFixed: panelFromFace(st, f.fixed) ?? st.root };
      smRefresh(ctx);
      return;
    }
    case 'breakCorner': {
      let st = needSheet(ctx);
      const t = st.params.thickness;
      const frames = panelFrames(st, 'display');
      if (!f.edges.length) throw new Error('Pick the corner edges (the short edges through the thickness).');
      if (!(f.size > 0)) throw new Error('The size must be more than zero.');
      for (const e of f.edges) {
        let done = false;
        for (const p of st.panels) {
          const fr = frames[p.id];
          if (!fr) continue;
          const a = fLocal(fr, e.a);
          const b = fLocal(fr, e.b);
          if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-3 || Math.abs(Math.abs(a[2] - b[2]) - t) > 1e-3) continue;
          const pick = (edge: { startPoint: { x: number; y: number }; endPoint: { x: number; y: number } }): number | null =>
            Math.hypot(edge.startPoint.x - a[0], edge.startPoint.y - a[1]) < 1e-3 && Math.hypot(edge.endPoint.x - a[0], edge.endPoint.y - a[1]) < 1e-3 ? f.size : null;
          try {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const slab = f.kind === 'fillet' ? p.slab.fillet(pick as any) : p.slab.chamfer(pick as any);
            st = { ...st, panels: st.panels.map((x) => (x.id === p.id ? { ...x, slab } : x)) };
            done = true;
          } catch {
            throw new Error('The corner could not be broken that much. Try a smaller size.');
          }
          break;
        }
        if (!done) throw new Error('Pick corner edges: the short edges that run through the thickness of the sheet.');
      }
      ctx.sm = st;
      smRefresh(ctx);
      return;
    }
    case 'closedCorner': {
      let st = needSheet(ctx);
      const t = st.params.thickness;
      if (!f.faces.length) throw new Error('Pick the end faces of the flanges to close.');
      for (const face of f.faces) {
        const frames = panelFrames(st, 'folded');
        // The flange whose end this face is.
        let pId: Id | null = null;
        let atEnd = true;
        for (const p of st.panels) {
          const fr = frames[p.id];
          const l = fLocal(fr, face.p);
          const n = [dot(face.n, fr.x), dot(face.n, fr.y), dot(face.n, fr.n)];
          if (Math.abs(Math.abs(n[0]) - 1) > 1e-3 || l[2] < -1e-3 || l[2] > t + 1e-3) continue;
          const bb = p.slab.boundingBox.bounds;
          if (Math.abs(l[0] - bb[1][0]) < 1e-3 || Math.abs(l[0] - bb[0][0]) < 1e-3) {
            pId = p.id;
            atEnd = n[0] > 0;
            break;
          }
        }
        if (!pId) throw new Error('Pick the narrow end face of a flange, at the corner.');
        // The nearest other flange is the one to close against.
        const centre = (id: Id) => {
          const bb = st.panels.find((p) => p.id === id)!.slab.boundingBox.bounds;
          return fApply(frames[id], scale(add(bb[0] as Vec3, bb[1] as Vec3), 0.5));
        };
        let qId: Id | null = null;
        let best = Infinity;
        for (const q of st.panels) {
          if (q.id === pId) continue;
          const d = len(sub(centre(q.id), face.p));
          const parallelish = Math.abs(dot(frames[q.id].n, frames[pId].n));
          if (parallelish > 0.99) continue;
          if (d < best) {
            best = d;
            qId = q.id;
          }
        }
        if (!qId) throw new Error('There is no other flange at this corner.');
        const reach = 3 * (t + st.params.radius) + t;
        st = extendPanel(st, pId, atEnd, reach);
        const fq = frames[qId];
        const lq = fLocal(fq, face.p);
        const bbq = st.panels.find((p) => p.id === qId)!.slab.boundingBox.bounds;
        const qEnd = Math.abs(lq[0] - bbq[1][0]) < Math.abs(lq[0] - bbq[0][0]);
        st = extendPanel(st, qId, qEnd, reach);
        if (f.kind === 'butt') st = miterWalls(st, pId, qId, Math.max(f.gap, 0.001));
        else {
          const [over, under] = f.kind === 'overlap' ? [pId, qId] : [qId, pId];
          const fr = panelFrames(st, 'folded');
          const planes = (id: Id): { p: Vec3; n: Vec3 }[] => [
            { p: fr[id].o, n: fr[id].n },
            { p: fApply(fr[id], [0, 0, t]), n: fr[id].n },
          ];
          const oc = centre(over);
          const uc = centre(under);
          const dist = (pl: { p: Vec3; n: Vec3 }, c: Vec3) => Math.abs(dot(sub(c, pl.p), pl.n));
          // The overlapping flange runs to the outside of the other one.
          const uPl = planes(under).sort((x, y) => dist(y, oc) - dist(x, oc))[0];
          const outward = dot(sub(oc, uPl.p), uPl.n) > 0 ? scale(uPl.n, -1) : uPl.n;
          st = cutWorld(st, fr, over, uPl.p, outward);
          // The other one stops short of its inside face, leaving the gap.
          const oPl = planes(over).sort((x, y) => dist(x, uc) - dist(y, uc))[0];
          const toward = dot(sub(uc, oPl.p), oPl.n) > 0 ? oPl.n : scale(oPl.n, -1);
          st = cutWorld(st, fr, under, add(oPl.p, scale(toward, Math.max(f.gap, 0.001))), scale(toward, -1));
        }
      }
      ctx.sm = st;
      smRefresh(ctx);
      return;
    }
    default:
      buildSheetFeature2(ctx, f);
  }
}

/** Cut a panel with everything on the +m side of a world plane. */
function cutWorld(st: SmState, frames: Record<Id, Frame>, id: Id, p: Vec3, m: Vec3): SmState {
  const n = normalize(m);
  const helper: Vec3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const x = normalize(cross(helper, n));
  const y = cross(n, x);
  const L = 1e5;
  const box = place(kernel().makeBox([-L, -L, 0], [L, L, L]) as Shape3D, { o: p, x, y, n });
  const local = place(box, fInverse(frames[id]));
  return { ...st, panels: st.panels.map((q) => (q.id === id ? { ...q, slab: q.slab.cut(local) } : q)) };
}

/** Which bend a picked round face is (for Unfold and Fold). */
export function bendAtFace(st: SmState, sig: FaceSig): Id | null {
  if (sig.kind !== 'cylinder') return null;
  return findBendByAxis(st, panelFrames(st, 'display'), sig.p, sig.n);
}

export { fDir };
