// Works out what is on screen from the app state (which solids, where, which
// planes and sketches) and finds what is under the pointer.

import { getBuilt, getBuiltWith } from '../app/built';
import { builtBefore, PICK_FROM_SOLID } from '../app/sheetActions';
import type { AppState, Sel } from '../app/store';
import { IDENTITY_POSE, instances, poseApply, type Pose } from '../lib/assembly';
import type { BuiltPart, PlacedSketch } from '../lib/build';
import { findAssembly, findDoc, materialFor, sketchesOf, type Frame, type Id, type PartDoc, type PlaneRef } from '../lib/doc';
import { bestMatch, edgeScore, faceScore, STD_FRAMES, STD_NAMES, to3 } from '../lib/frames';
import { qRotate, sub, type Quat, type Vec3 } from '../lib/quat';
import { segPoints, sketchProfiles } from '../lib/sketch/profiles';
import { assemblyOverride, faceAppearances, materialAppearance, partAppearance, type Appearance, type FaceAppearance } from '../lib/appearance';
import type { ViewApi } from './viewApi';
import { roomLooks, type Skip } from './roomView';

/** Along the grain: the side set on the part, else its longest side. */
function grainAxisOf(part: PartDoc, built: BuiltPart): number {
  if (part.grain && part.grain !== 'auto') return 'xyz'.indexOf(part.grain);
  const b = built.bbox;
  if (!b) return 0;
  const d = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
  return d.indexOf(Math.max(...d));
}

/** How a part looks: what an assembly forces on it, else its own appearance and faces, else its material. */
function looksOf(s: AppState, part: PartDoc, built: BuiltPart, forced?: Appearance): Pick<ShownPart, 'color' | 'look' | 'faceLooks' | 'grainAxis' | 'defaults'> {
  const color = part.room ? '#ece9e1' : materialFor(s.project, part.material).color;
  return {
    defaults: part.room && !forced ? roomLooks(part, built) : undefined,
    color,
    look: forced ?? partAppearance(s.project, part.id) ?? materialAppearance(part.material, color),
    faceLooks: forced ? [] : faceAppearances(s.project, part.id),
    grainAxis: grainAxisOf(part, built),
  };
}

export interface ShownPart {
  key: string;
  path: Id[];
  part: PartDoc;
  built: BuiltPart;
  pose: Pose;
  color: string;
  /** The appearance of the whole part here (from the assembly, the part, or its material). */
  look?: Appearance;
  /** Appearances on single faces (none when the assembly overrides the part). */
  faceLooks: FaceAppearance[];
  /** Which way the grain runs: 0, 1, 2 = along X, Y, Z of the part. */
  grainAxis: number;
  /** Drawn see-through (other components while a part is edited in context). */
  ghost: boolean;
  /** This is the part being modelled (its planes and sketches show). */
  work: boolean;
  /** Room walls: the look of the floor and trim until someone paints them (face index -> appearance). */
  defaults?: Map<number, Appearance>;
  /** Room walls: what the cutaway hides right now. Set by the view as the camera turns. */
  skip?: Skip | null;
}

export interface ShownPlane {
  ref: PlaneRef;
  name: string;
  frame: Frame;
  pose: Pose;
  /** Half size of the drawn rectangle, mm. */
  size: number;
}

export interface ShownSketch {
  id: Id;
  placed: PlacedSketch;
  pose: Pose;
  active: boolean;
}

export interface Shown {
  parts: ShownPart[];
  planes: ShownPlane[];
  sketches: ShownSketch[];
  /** Pose of the part being modelled (identity in a part document). */
  workPose: Pose;
  workBuilt: BuiltPart | null;
  workPart: PartDoc | null;
}

/** The part being modelled, built the way the current command needs (rolled back to the open sketch, or with a live preview). */
export function buildWork(s: AppState, part: PartDoc): BuiltPart | null {
  if (s.sketch && s.sketch.partId === part.id) {
    const i = part.features.findIndex((f) => f.id === s.sketch!.sketchId);
    return getBuiltWith(part, { upTo: i + 1 });
  }
  if (s.cmd?.t === 'feature') {
    const d = s.cmd.draft;
    const i = part.features.findIndex((f) => f.id === d.id);
    // Convert to Sheet Metal, Insert Bends and Rip pick faces and edges of the solid: show it as it is before them.
    if (PICK_FROM_SOLID.includes(d.type)) return builtBefore(part, d.id);
    // Editing an existing feature previews it in place; a new one goes where the rollback bar is.
    if (i >= 0) return getBuiltWith(part, { preview: [d] });
    return getBuiltWith(part, { upTo: part.rollback, preview: [d] });
  }
  return getBuilt(part);
}

export function computeShown(s: AppState): Shown {
  const doc = findDoc(s.project, s.active);
  const out: Shown = { parts: [], planes: [], sketches: [], workPose: IDENTITY_POSE, workBuilt: null, workPart: null };
  if (!doc || doc.kind === 'drawing') return out;
  if (doc.kind === 'part') {
    const built = buildWork(s, doc);
    out.workPart = doc;
    out.workBuilt = built;
    if (built) out.parts.push({ key: doc.id, path: [], part: doc, built, pose: IDENTITY_POSE, ...looksOf(s, doc, built), ghost: false, work: true });
  } else {
    const asm = findAssembly(s.project, doc.id)!;
    for (const inst of instances(s.project, asm, s.explodeT)) {
      if (inst.hidden) continue;
      const work = !!s.context && s.context.path.join('/') === inst.path.join('/');
      const built = work ? buildWork(s, inst.part) : getBuilt(inst.part, inst.configId);
      if (!built) continue;
      if (work) {
        out.workPart = inst.part;
        out.workBuilt = built;
        out.workPose = inst.pose;
      }
      out.parts.push({ key: inst.path.join('/'), path: inst.path, part: inst.part, built, pose: inst.pose, ...looksOf(s, inst.part, built, assemblyOverride(s.project, asm, inst.path)), ghost: !!s.context && !work, work });
    }
  }
  const part = out.workPart;
  const built = out.workBuilt;
  if (part && built) {
    const box = built.bbox;
    const size = box ? Math.max(60, Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]) * 0.6) : 100;
    const pickingPlane = s.cmd?.t === 'sketchPlane' || (s.cmd?.t === 'feature' && (s.cmd.draft.type === 'plane' || s.cmd.draft.type === 'mirror' || s.cmd.draft.type === 'draft' || s.cmd.draft.type === 'surfaceTrim'));
    const selectedPlanes = s.sel.flatMap((x) => (x.k === 'geo' && x.ref.t === 'plane' && x.ref.plane.kind === 'std' ? [x.ref.plane.which] : []));
    if (!s.sketch) {
      for (const which of ['front', 'top', 'right'] as const) {
        if (s.showPlanes || pickingPlane || selectedPlanes.includes(which) || (!built.shape && part.features.length === 0))
          out.planes.push({ ref: { kind: 'std', which }, name: STD_NAMES[which], frame: STD_FRAMES[which], pose: out.workPose, size });
      }
    }
    for (const f of part.features) {
      if (f.type === 'plane' && built.planes[f.id] && !f.hidden && !f.suppressed) out.planes.push({ ref: { kind: 'plane', featureId: f.id }, name: f.name, frame: built.planes[f.id], pose: out.workPose, size });
    }
    const used = new Set(part.features.flatMap(sketchesOf));
    const selected = new Set(s.sel.flatMap((x) => (x.k === 'feature' ? [x.id] : [])));
    // While a feature that takes sketches is open, show them all so they can be clicked.
    const wantsSketch = s.cmd?.t === 'feature' && ['sweep', 'loft', 'revolve', 'extrude', 'rib', 'surfaceExtrude', 'surfaceRevolve', 'surfacePlanar', 'surfaceTrim', 'structuralMember'].includes(s.cmd.draft.type);
    const draftUses = new Set(s.cmd?.t === 'feature' ? sketchesOf(s.cmd.draft) : []);
    for (const f of part.features) {
      if (f.type !== 'sketch') continue;
      const placed = built.sketches[f.id];
      if (!placed) continue;
      const active = s.sketch?.sketchId === f.id;
      const show = active || (!f.hidden && s.showSketches && (!used.has(f.id) || selected.has(f.id) || wantsSketch || draftUses.has(f.id)));
      if (show) out.sketches.push({ id: f.id, placed, pose: out.workPose, active });
    }
  }
  return out;
}

// ---------------------------------------------------------------- picking

export interface Hit {
  sel: Sel;
  /** World point under the pointer. */
  at: Vec3;
  depth: number;
  part?: ShownPart;
}

const qInv = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

export function rayTriangle(o: Vec3, d: Vec3, p: Float32Array, a: number, b: number, c: number): number | null {
  const ax = p[a * 3];
  const ay = p[a * 3 + 1];
  const az = p[a * 3 + 2];
  const e1x = p[b * 3] - ax;
  const e1y = p[b * 3 + 1] - ay;
  const e1z = p[b * 3 + 2] - az;
  const e2x = p[c * 3] - ax;
  const e2y = p[c * 3 + 1] - ay;
  const e2z = p[c * 3 + 2] - az;
  const px = d[1] * e2z - d[2] * e2y;
  const py = d[2] * e2x - d[0] * e2z;
  const pz = d[0] * e2y - d[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return null;
  const inv = 1 / det;
  const tx = o[0] - ax;
  const ty = o[1] - ay;
  const tz = o[2] - az;
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < -1e-9 || u > 1 + 1e-9) return null;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (d[0] * qx + d[1] * qy + d[2] * qz) * inv;
  if (v < -1e-9 || u + v > 1 + 1e-9) return null;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 0 ? t : null;
}

const segDist = (px: number, py: number, ax: number, ay: number, bx: number, by: number): [number, number] => {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return [Math.hypot(px - ax - dx * t, py - ay - dy * t), t];
};

export interface PickOptions {
  filter?: 'face' | 'edge' | 'vertex' | null;
  /** Leave planes out. */
  noPlanes?: boolean;
  /** Only solids (no sketches or planes). */
  solidsOnly?: boolean;
}

/** What is under the pointer: a corner beats an edge beats a face, like SolidWorks. */
export function pick(api: ViewApi, shown: Shown, x: number, y: number, opts: PickOptions = {}): Hit | null {
  const ray = api.ray(x, y);
  const o: Vec3 = [ray.origin.x, ray.origin.y, ray.origin.z];
  const d: Vec3 = [ray.direction.x, ray.direction.y, ray.direction.z];
  let face: Hit | null = null;
  for (const sp of shown.parts) {
    if (sp.ghost && !opts.solidsOnly && false) continue;
    const b = sp.built;
    if (!b.bbox) continue;
    const inv = qInv(sp.pose.quat);
    const lo = qRotate(inv, sub(o, sp.pose.pos));
    const ld = qRotate(inv, d);
    let bestT = Infinity;
    let bestTri = -1;
    const idx = b.indices;
    const hiddenFaces = sp.skip?.faces;
    for (let t = 0; t < idx.length; t += 3) {
      if (hiddenFaces?.has(b.triFace[t / 3])) continue;
      const hit = rayTriangle(lo, ld, b.positions, idx[t], idx[t + 1], idx[t + 2]);
      if (hit !== null && hit < bestT) {
        bestT = hit;
        bestTri = t / 3;
      }
    }
    if (bestTri >= 0 && (!face || bestT < face.depth)) {
      const fi = b.triFace[bestTri];
      const at: Vec3 = [o[0] + d[0] * bestT, o[1] + d[1] * bestT, o[2] + d[2] * bestT];
      face = { sel: { k: 'geo', path: sp.path, ref: { t: 'face', sig: b.faces[fi].sig }, at }, at, depth: bestT, part: sp };
    }
  }
  const limit = face ? face.depth + 0.6 : Infinity;
  const camDepth = (p: Vec3) => api.project(p);
  let vertex: Hit | null = null;
  let vBest = 6;
  let edge: Hit | null = null;
  let eBest = 4.5;
  if (opts.filter !== 'face') {
    for (const sp of shown.parts) {
      const b = sp.built;
      if (opts.filter !== 'edge')
        for (const v of b.vertices) {
          if (sp.skip?.point(v)) continue;
          const w = poseApply(sp.pose, v);
          const [sx, sy, depth] = camDepth(w);
          const dist = Math.hypot(sx - x, sy - y);
          if (dist < vBest && depth - 20000 * 0 <= limitDepth(api, limit)) {
            vBest = dist;
            vertex = { sel: { k: 'geo', path: sp.path, ref: { t: 'vertex', p: v }, at: w }, at: w, depth, part: sp };
          }
        }
      if (opts.filter !== 'vertex')
        for (const e of b.edges) {
          if (sp.skip?.point(e.sig.m)) continue;
          let prev: [number, number, number] | null = null;
          let prevW: Vec3 | null = null;
          for (let i = 0; i < e.pts.length; i += 3) {
            const w = poseApply(sp.pose, [e.pts[i], e.pts[i + 1], e.pts[i + 2]]);
            const cur = camDepth(w);
            if (prev && prevW) {
              const [dist, t] = segDist(x, y, prev[0], prev[1], cur[0], cur[1]);
              const depth = prev[2] + (cur[2] - prev[2]) * t;
              if (dist < eBest && depth <= limitDepth(api, limit)) {
                eBest = dist;
                const at: Vec3 = [prevW[0] + (w[0] - prevW[0]) * t, prevW[1] + (w[1] - prevW[1]) * t, prevW[2] + (w[2] - prevW[2]) * t];
                edge = { sel: { k: 'geo', path: sp.path, ref: { t: 'edge', sig: e.sig }, at }, at, depth, part: sp };
              }
            }
            prev = cur;
            prevW = w;
          }
        }
    }
  }
  if (vertex && opts.filter !== 'edge') return vertex;
  if (edge) return edge;
  if (opts.filter === 'edge' || opts.filter === 'vertex') return null;
  if (opts.solidsOnly) return face;
  // Sketch lines (of sketches that are not open) select the sketch.
  let sk: Hit | null = null;
  let sBest = 6;
  for (const s of shown.sketches) {
    if (s.active) continue;
    for (const pts of sketchPolylines(s.placed)) {
      let prev: [number, number, number] | null = null;
      for (const p of pts) {
        const cur = camDepth(poseApply(s.pose, p));
        if (prev) {
          const [dist] = segDist(x, y, prev[0], prev[1], cur[0], cur[1]);
          if (dist < sBest) {
            sBest = dist;
            sk = { sel: { k: 'feature', id: s.id }, at: poseApply(s.pose, p), depth: cur[2] };
          }
        }
        prev = cur;
      }
    }
  }
  if (sk) return sk;
  if (face) return face;
  if (opts.noPlanes) return null;
  // Planes: the nearest one whose rectangle is under the pointer.
  let plane: Hit | null = null;
  for (const p of shown.planes) {
    const o3 = poseApply(p.pose, p.frame.o);
    const n = qRotate(p.pose.quat, p.frame.n);
    const fx = qRotate(p.pose.quat, p.frame.x);
    const fy = qRotate(p.pose.quat, p.frame.y);
    const denom = d[0] * n[0] + d[1] * n[1] + d[2] * n[2];
    if (Math.abs(denom) < 1e-6) continue;
    const t = ((o3[0] - o[0]) * n[0] + (o3[1] - o[1]) * n[1] + (o3[2] - o[2]) * n[2]) / denom;
    const at: Vec3 = [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];
    const rel = sub(at, o3);
    const u = rel[0] * fx[0] + rel[1] * fx[1] + rel[2] * fx[2];
    const v = rel[0] * fy[0] + rel[1] * fy[1] + rel[2] * fy[2];
    if (Math.abs(u) > p.size || Math.abs(v) > p.size) continue;
    // Prefer the plane whose border is nearest the pointer, so stacked planes can all be reached.
    const border = Math.min(p.size - Math.abs(u), p.size - Math.abs(v));
    if (!plane || border < plane.depth) plane = { sel: { k: 'geo', path: [], ref: { t: 'plane', plane: p.ref }, at }, at, depth: border };
  }
  return plane;
}

/** Depth from `project` that matches a distance along the pick ray (they share the view direction). */
function limitDepth(api: ViewApi, rayT: number): number {
  if (!Number.isFinite(rayT)) return Infinity;
  // In the parallel view the ray starts on the near plane, 1 mm in front of the camera position along the view.
  return api.depthAlongRay(rayT);
}

/** A sketch's lines as 3D polylines (in the part's space). */
export function sketchPolylines(placed: PlacedSketch, includeConstruction = true): Vec3[][] {
  const { frame, sketch } = placed;
  const P = new Map(sketch.points.map((p) => [p.id, [p.x, p.y] as [number, number]]));
  const out: Vec3[][] = [];
  for (const e of sketch.entities) {
    if (e.construction && !includeConstruction) continue;
    const prof = sketchProfiles(sketch.points, [{ ...e, construction: false, refOnly: false }]);
    const loops = [...prof.regions.flatMap((r) => [r.outer, ...r.holes]), ...prof.open];
    for (const l of loops)
      for (const s of l.segs) {
        const pts = segPoints(s);
        if (s.type === 'circle' || s.type === 'ellipse' || (s.type === 'spline' && s.closed)) pts.push(pts[0]);
        out.push(pts.map((p) => to3(frame, p[0], p[1])));
      }
    void P;
  }
  return out;
}

/** Index of the face / edge a selection points at on a built part (-1 if gone). */
export function faceIndex(built: BuiltPart, sel: Extract<Sel, { k: 'geo' }>): number {
  if (sel.ref.t !== 'face') return -1;
  const sig = sel.ref.sig;
  const i = bestMatch(built.faces, (f) => faceScore(sig, f.sig));
  return i >= 0 && faceScore(sig, built.faces[i].sig) < 5 ? i : i;
}

export function edgeIndex(built: BuiltPart, sel: Extract<Sel, { k: 'geo' }>): number {
  if (sel.ref.t !== 'edge') return -1;
  const sig = sel.ref.sig;
  return bestMatch(built.edges, (e) => edgeScore(sig, e.sig));
}
