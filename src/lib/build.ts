// Rebuilds a part from its feature list, top to bottom, the way SolidWorks
// regenerates a model: each sketch is placed on its plane, each feature adds
// or removes material, and the result is meshed for the screen together with
// a list of its faces, edges and corners so they can be picked.

import type { Edge, Face, Shape3D, Wire } from 'replicad';
import {
  resolveFeatures,
  type EdgeSig,
  type FaceSig,
  type Feature,
  type Frame,
  type HoleFeature,
  type Id,
  type PartDoc,
  type PlaneRef,
  type SketchFeature,
} from './doc';
import { circleFrom3, edgeScore, frameFor, matchEdge, matchFace, offsetFrame, stampMakers, STD_FRAMES, to2, to3, type Makers } from './frames';
import { boardBox, type BoardBox } from './boardSize';
import { kernel } from './kernel';
import { add, cross, dot, len, normalize, scale, sub, type Vec3 } from './quat';
import { offsetLoop, thinOutline } from './sketch/offset';
import { loopPoints, polygonArea, sketchProfiles, splinePoints, type Loop, type P2, type Region } from './sketch/profiles';
import { solveSketch } from './sketch/solver';
import { buildSheetFeature, isSheetFeature } from './sheetbuild';
import { jointTools } from './joinerybuild';
import type { SmState } from './sheetmetal';
import { composeBody, cutSheet } from './sheetmetal';
import type { SheetMetalParams } from './doc';
import { isMoreFeature } from './more';
import { buildMoreFeature, draftSolid, mergeTopo, solidsOf, type SurfBody } from './morebuild';
import { buildWeldFeature, weldRefresh, type WeldState } from './weldbuild';
import { isWeldFeature } from './weldment';
import { isRoomFeature } from './room';
import { buildRoomFeature } from './roombuild';

export interface FaceInfo {
  sig: FaceSig;
  /** First index and count in the mesh's index array. */
  start: number;
  count: number;
  /** For round faces: a point on the axis. */
  axis?: { o: Vec3; d: Vec3 };
}

export interface EdgeInfo {
  sig: EdgeSig;
  /** Points along the edge, x y z x y z ... */
  pts: number[];
  circle?: { c: Vec3; n: Vec3; r: number };
}

export interface PlacedSketch {
  frame: Frame;
  /** The sketch as built (model edges refreshed, relations solved). */
  sketch: SketchFeature;
}

/** One solid body of a part. A multibody part (several boards drawn in one part) has more than one. */
export interface BodyInfo {
  /** Where the body's faces sit in `faces`. */
  firstFace: number;
  faces: number;
  bbox: { min: Vec3; max: Vec3 };
  /** The body's own box when it does not sit square to X, Y and Z (a board drawn at an angle): the cut list uses it. */
  board?: BoardBox;
  volume: number;
  /** Named after the last feature that added material to it, like SolidWorks' Solid Bodies folder. */
  name?: string;
  featureId?: Id;
}

export interface BuiltPart {
  /** The solid; null for an empty part. */
  shape: Shape3D | null;
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  /** For each triangle, the face it belongs to. */
  triFace: Uint32Array;
  faces: FaceInfo[];
  edges: EdgeInfo[];
  vertices: Vec3[];
  bbox: { min: Vec3; max: Vec3 } | null;
  volume: number;
  /** Exact centre of mass and surface area from the kernel (the mesh only approximates round faces). */
  centre?: Vec3;
  area?: number;
  /** The solid bodies, in order. More than one for a multibody part. */
  bodies?: BodyInfo[];
  /** What went wrong, by feature id. */
  errors: Record<Id, string>;
  /** The features that are built (not suppressed, rolled back or failed): a remembered face whose maker is not here is gone. */
  alive?: ReadonlySet<Id>;
  planes: Record<Id, Frame>;
  sketches: Record<Id, PlacedSketch>;
  /** Sheet metal parts: the flanges and bends, for picking and the flat pattern. */
  sheet?: SmState;
  /** Surface bodies (sheets with no thickness), by the feature that made them. Their faces come after the solid's in `faces`. */
  surfaces?: { id: Id; firstFace: number; faces: number }[];
  /** Weldments: the structural members and plates, for picking and the cut list. */
  weld?: WeldState;
}

interface Tool {
  shape: Shape3D;
  op: 'boss' | 'cut';
  /** False when the feature's Merge result is off: copies of it stay separate bodies too. */
  merge?: boolean;
}

interface Stage extends Ctx {
  key: string;
}

const stageCache = new Map<string, Stage[]>();

export interface Topo {
  faces: FaceInfo[];
  edges: EdgeInfo[];
  vertices: Vec3[];
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  triFace: Uint32Array;
  bbox: { min: Vec3; max: Vec3 };
  volume: number;
  centre?: Vec3;
  area?: number;
  bodies?: BodyInfo[];
}
const topoCache = new WeakMap<object, Topo>();

/** Who made each face and edge of a body, by feature (see stampMakers in frames.ts). */
const makerCache = new WeakMap<object, Makers>();
/** Bodies with more faces than this are not tracked: their references are found by position alone, as before. */
const MAKER_LIMIT = 1500;
/** The features built so far in the rebuild that is running. */
let aliveNow: Set<Id> | undefined;

/** The face / edge of a body a remembered one points at during a rebuild (-1 when it is gone). */
export const faceAt = (faces: { sig: FaceSig }[], sig: FaceSig) => matchFace(faces, sig, aliveNow);
export const edgeAt = (edges: { sig: EdgeSig }[], sig: EdgeSig) => matchEdge(edges, sig, aliveNow);
export const GONE_FACE = 'A face this feature uses is gone: the feature that made it was deleted, suppressed or failed. Edit this feature and pick the face again.';
export const GONE_EDGE = 'An edge this feature uses is gone: the feature that made it was deleted, suppressed or failed. Edit this feature and pick the edge again.';

function recordMakers(body: Shape3D | null, before: Shape3D | null, id: Id) {
  if (!body || makerCache.has(body)) return;
  try {
    const topo = topoCache.get(body);
    const faces = topo ? topo.faces.map((f) => f.sig) : body.faces.map((f) => faceInfo(f).sig);
    if (faces.length > MAKER_LIMIT) return;
    const edges = topo ? topo.edges.map((e) => e.sig) : body.edges.map((e) => edgeInfo(e, []).sig);
    stampMakers((before && makerCache.get(before)) || null, { faces, edges }, id);
    makerCache.set(body, { faces, edges });
  } catch {
    // not tracked: references on this body are found by position alone
  }
}

const tup = (v: { x: number; y: number; z: number }): Vec3 => [v.x, v.y, v.z];
const canon = (d: Vec3): Vec3 => {
  const i = d.findIndex((c) => Math.abs(c) > 1e-6);
  return i >= 0 && d[i] < 0 ? scale(d, -1) : d;
};

function faceInfo(f: Face): Pick<FaceInfo, 'sig' | 'axis'> {
  const type = f.geomType;
  if (type === 'PLANE') {
    const c = f.center;
    return { sig: { kind: 'plane', p: tup(c), n: normalize(tup(f.normalAt(c))) } };
  }
  if (type === 'CYLINDRE') {
    const pts = [0.13, 0.41, 0.77].map((u) => f.pointOnSurface(u, 0.5));
    const ns = pts.map((p) => normalize(tup(f.normalAt(p))));
    const ps = pts.map(tup);
    let d = cross(ns[0], ns[1]);
    if (len(d) < 1e-6) d = cross(ns[0], ns[2]);
    if (len(d) > 1e-6) {
      d = canon(normalize(d));
      const perp = (v: Vec3) => sub(v, scale(d, dot(v, d)));
      const dp = perp(sub(ps[0], ps[1]));
      const dn = perp(sub(ns[0], ns[1]));
      const k = dot(dp, dn) / (dot(dn, dn) || 1);
      const o0 = sub(ps[0], scale(ns[0], k));
      // Slide the axis point to the middle of the face.
      const c = tup(f.center);
      const o = add(o0, scale(d, dot(sub(c, o0), d)));
      return { sig: { kind: 'cylinder', p: o, n: d, r: Math.abs(k) }, axis: { o, d } };
    }
  }
  const c = f.center;
  let n: Vec3 = [0, 0, 1];
  try {
    n = normalize(tup(f.normalAt(c)));
  } catch {
    // some surfaces have no normal at their centre
  }
  return { sig: { kind: 'other', p: tup(c), n } };
}

function edgeInfo(e: Edge, pts: number[]): EdgeInfo {
  const a = tup(e.startPoint);
  const b = tup(e.endPoint);
  const type = e.geomType;
  if (type === 'LINE') return { sig: { kind: 'line', a, b, m: scale(add(a, b), 0.5) }, pts };
  const m = tup(e.pointAt(0.5));
  if (type === 'CIRCLE') {
    const c = circleFrom3(tup(e.pointAt(0.1)), tup(e.pointAt(0.4)), tup(e.pointAt(0.8)));
    if (c) return { sig: { kind: 'circle', a, b, m }, pts, circle: { ...c, n: canon(c.n) } };
  }
  return { sig: { kind: 'other', a, b, m }, pts };
}

export function topoOf(shape: Shape3D): Topo {
  const hit = topoCache.get(shape);
  if (hit) return hit;
  const k = kernel();
  const mesh = shape.mesh({ tolerance: 0.05, angularTolerance: 0.25 });
  const em = shape.meshEdges({ tolerance: 0.05, angularTolerance: 0.25 });
  const sFaces = shape.faces;
  const sEdges = shape.edges;
  const indices = Uint32Array.from(mesh.triangles);
  const triFace = new Uint32Array(indices.length / 3);
  const faces: FaceInfo[] = sFaces.map((f, i) => {
    const g = mesh.faceGroups[i] ?? { start: 0, count: 0 };
    for (let t = g.start / 3; t < (g.start + g.count) / 3; t++) triFace[t] = i;
    return { ...faceInfo(f), start: g.start, count: g.count };
  });
  const edges: EdgeInfo[] = [];
  const seen: EdgeSig[] = [];
  sEdges.forEach((e, i) => {
    const g = em.edgeGroups[i];
    const pts = g ? em.lines.slice(g.start * 3, (g.start + g.count) * 3) : [];
    const info = edgeInfo(e, pts);
    if (len(sub(info.sig.a, info.sig.b)) < 1e-9 && info.sig.kind === 'line') return;
    // Each edge is listed once per face it borders; keep one.
    if (seen.some((s) => edgeScore(s, info.sig) < 1e-6)) return;
    seen.push(info.sig);
    edges.push(info);
  });
  const vertices: Vec3[] = [];
  for (const e of edges)
    for (const p of [e.sig.a, e.sig.b]) if (!vertices.some((v) => len(sub(v, p)) < 1e-6)) vertices.push(p);
  const [min, max] = shape.boundingBox.bounds;
  let volume = 0;
  try {
    volume = k.measureVolume(shape);
  } catch {
    volume = 0;
  }
  let centre: Vec3 | undefined;
  let area: number | undefined;
  try {
    centre = [...k.measureShapeVolumeProperties(shape).centerOfMass] as Vec3;
    area = k.measureArea(shape);
  } catch {
    // left to the mesh
  }
  // The separate solid bodies. Their faces come one body after another in the face list.
  let bodies: BodyInfo[] | undefined;
  try {
    const solids = solidsOf(shape);
    let at = 0;
    const list = solids.map((s): BodyInfo => {
      const n = solids.length === 1 ? sFaces.length : s.faces.length;
      const [bmin, bmax] = s.boundingBox.bounds;
      let v = 0;
      try {
        v = solids.length === 1 ? volume : k.measureVolume(s);
      } catch {
        v = 0;
      }
      const info: BodyInfo = { firstFace: at, faces: n, bbox: { min: [...bmin] as Vec3, max: [...bmax] as Vec3 }, volume: v };
      at += n;
      return info;
    });
    if (list.length && at === sFaces.length) {
      bodies = list;
      for (const b of list) {
        const board = boardBox(mesh.vertices, indices, faces.slice(b.firstFace, b.firstFace + b.faces));
        if (board) b.board = board;
      }
    }
  } catch {
    // no body list: the part is treated as one piece
  }
  const made = makerCache.get(shape);
  if (made && made.faces.length === faces.length) {
    faces.forEach((f, i) => {
      if (made.faces[i].by) f.sig.by = made.faces[i].by;
    });
    for (const e of edges) {
      const from = made.edges.find((o) => edgeScore(o, e.sig) < 1e-6);
      if (from?.by) e.sig.by = from.by;
    }
  }
  const topo: Topo = {
    bodies,
    centre,
    area,
    faces,
    edges,
    vertices,
    positions: Float32Array.from(mesh.vertices),
    normals: Float32Array.from(mesh.normals),
    indices,
    triFace,
    bbox: { min: [...min] as Vec3, max: [...max] as Vec3 },
    volume,
  };
  topoCache.set(shape, topo);
  return topo;
}

// ---------------------------------------------------------------- sketch to wires

export function loopWire(frame: Frame, loop: Loop): Wire {
  const k = kernel();
  const P = (p: P2) => to3(frame, p[0], p[1]);
  const edges: Edge[] = [];
  for (const s of loop.segs) {
    switch (s.type) {
      case 'line':
        if (Math.hypot(s.a[0] - s.b[0], s.a[1] - s.b[1]) > 1e-9) edges.push(k.makeLine(P(s.a), P(s.b)));
        break;
      case 'arc':
        edges.push(k.makeThreePointArc(P(s.a), P(s.mid), P(s.b)));
        break;
      case 'circle':
        edges.push(k.makeCircle(s.r, P(s.c), frame.n));
        break;
      case 'ellipse': {
        const major = Math.max(s.rx, s.ry);
        const minor = Math.min(s.rx, s.ry);
        const rot = s.rx >= s.ry ? s.rot : s.rot + Math.PI / 2;
        const xd = add(scale(frame.x, Math.cos(rot)), scale(frame.y, Math.sin(rot)));
        edges.push(k.makeEllipse(major, minor, P(s.c), frame.n, xd));
        break;
      }
      case 'spline': {
        const pts = splinePoints(s.pts, s.closed, 16);
        if (s.closed) pts.push(pts[0]);
        edges.push(k.makeBSplineApproximation(pts.map(P), { tolerance: 0.001 }));
        break;
      }
    }
  }
  return k.assembleWire(edges);
}

export function regionFace(frame: Frame, r: Region): Face {
  const k = kernel();
  const outer = k.makeFace(loopWire(frame, r.outer));
  if (!r.holes.length) return outer;
  // Holes must run the opposite way round to the outline. Two circles drawn the same way
  // (a ring) otherwise give a face whose hole adds area instead of removing it.
  return k.addHolesInFace(outer, r.holes.map((h) => loopWire(frame, h)));
}

function fuseAll(shapes: Shape3D[]): Shape3D | null {
  let out: Shape3D | null = null;
  for (const s of shapes) out = out ? out.fuse(s) : s;
  return out;
}

// ---------------------------------------------------------------- the build

export interface Ctx {
  body: Shape3D | null;
  tools: Record<Id, Tool[]>;
  planes: Record<Id, Frame>;
  sketches: Record<Id, PlacedSketch>;
  errors: Record<Id, string>;
  /** Sheet metal: the default parameters (Sheet-Metal feature) and the flanges and bends so far. */
  smParams?: SheetMetalParams;
  sm?: SmState;
  /** Other features done to a sheet metal body (bosses, fillets), replayed each time the sheet is rebuilt. */
  smPost?: ((b: Shape3D) => Shape3D)[];
  /** Surface bodies made by the surface features and not yet thickened or knit solid. */
  surfs?: SurfBody[];
  /** Weldments: the members and plates so far, and the other features done to them (cuts, holes), replayed when a member changes. */
  weld?: WeldState;
  weldPost?: ((b: Shape3D) => Shape3D)[];
}

/** Rebuild the body of a sheet metal part from its flanges and bends, then redo anything else done to it. */
export function smRefresh(ctx: Ctx): void {
  if (!ctx.sm) return;
  let body = composeBody(ctx.sm);
  for (const op of ctx.smPost ?? []) {
    if (!body) break;
    try {
      body = op(body);
    } catch {
      // a later change made this one impossible: leave it out
    }
  }
  ctx.body = body;
}

export function planeFrame(ctx: Ctx, ref: PlaneRef): Frame {
  if (ref.kind === 'std') return STD_FRAMES[ref.which];
  if (ref.kind === 'plane') {
    const f = ctx.planes[ref.featureId];
    if (!f) throw new Error('The plane this was made on is missing.');
    return f;
  }
  if (!ctx.body) throw new Error('The face this was sketched on is missing.');
  const faces = topoOf(ctx.body).faces;
  const i = faceAt(faces, ref.sig);
  if (i < 0) throw new Error('The face this was made on is gone: the feature that made the face was deleted, suppressed or changed. Pick a new face or plane for it (Edit Sketch Plane).');
  return frameFor(faces[i].sig.p, faces[i].sig.n);
}

function findFaces(body: Shape3D, sigs: FaceSig[]): Face[] {
  const topo = topoOf(body);
  const all = body.faces;
  const out: Face[] = [];
  for (const s of sigs) {
    const i = faceAt(topo.faces, s);
    if (i < 0 && s.by) throw new Error(GONE_FACE);
    if (i >= 0 && !out.includes(all[i])) out.push(all[i]);
  }
  return out;
}

function matchEdgeSigs(body: Shape3D, sigs: EdgeSig[]): EdgeSig[] {
  const topo = topoOf(body);
  const out: EdgeSig[] = [];
  for (const s of sigs) {
    const i = edgeAt(topo.edges, s);
    if (i < 0 && s.by) throw new Error(GONE_EDGE);
    if (i >= 0) out.push(topo.edges[i].sig);
  }
  return out;
}

/** Refresh edges taken from the model (Convert Entities, dimension references) and re-solve. */
function placeSketch(ctx: Ctx, sk: SketchFeature): PlacedSketch {
  const frame = planeFrame(ctx, sk.plane);
  if (!sk.entities.some((e) => e.ext) || !ctx.body) return { frame, sketch: sk };
  const topo = topoOf(ctx.body);
  const moved = new Map<Id, P2>();
  let entities = sk.entities;
  entities = entities.map((e) => {
    if (!e.ext) return e;
    const i = edgeAt(topo.edges, e.ext!);
    if (i < 0) return e;
    const edge = topo.edges[i];
    if (e.type === 'line') {
      // Keep the line's direction: match its ends to the nearer edge ends.
      const pa = to2(frame, edge.sig.a);
      const pb = to2(frame, edge.sig.b);
      const cur = sk.points.find((p) => p.id === e.a);
      const flip = cur && Math.hypot(cur.x - pa[0], cur.y - pa[1]) > Math.hypot(cur.x - pb[0], cur.y - pb[1]);
      moved.set(e.a, flip ? pb : pa);
      moved.set(e.b, flip ? pa : pb);
      return e;
    }
    if (e.type === 'circle' && edge.circle) {
      moved.set(e.c, to2(frame, edge.circle.c));
      return { ...e, r: edge.circle.r };
    }
    if (e.type === 'arc' && edge.circle) {
      moved.set(e.c, to2(frame, edge.circle.c));
      const pa = to2(frame, edge.sig.a);
      const pb = to2(frame, edge.sig.b);
      const cur = sk.points.find((p) => p.id === e.a);
      const flip = cur && Math.hypot(cur.x - pa[0], cur.y - pa[1]) > Math.hypot(cur.x - pb[0], cur.y - pb[1]);
      moved.set(e.a, flip ? pb : pa);
      moved.set(e.b, flip ? pa : pb);
    }
    return e;
  });
  const points = sk.points.map((p) => {
    const m = moved.get(p.id);
    return m && (Math.abs(m[0] - p.x) > 1e-7 || Math.abs(m[1] - p.y) > 1e-7) ? { ...p, x: m[0], y: m[1] } : p;
  });
  const changed = points.some((p, i) => p !== sk.points[i]) || entities.some((e, i) => e !== sk.entities[i]);
  if (!changed) return { frame, sketch: sk };
  const res = solveSketch({ points, entities, relations: sk.relations, dims: sk.dims }, { quick: true });
  return { frame, sketch: { ...sk, points: res.points, entities: res.entities } };
}

export function sketchOf(ctx: Ctx, id: Id): PlacedSketch {
  const s = ctx.sketches[id];
  if (!s) throw new Error('The sketch for this feature is missing.');
  return s;
}

/** Several solids as one shape. Making a compound uses up the shapes it is given, so it gets copies. */
function groupBodies(solids: Shape3D[]): Shape3D | null {
  if (!solids.length) return null;
  return solids.length === 1 ? solids[0] : (kernel().makeCompound(solids.map((s) => s.clone())) as Shape3D);
}

/**
 * Add material to a part that may hold several bodies. With Merge result on, the new material
 * joins every body it touches and leaves the others alone; off, it becomes a body of its own.
 */
function addBoss(body: Shape3D, tool: Shape3D, merge: boolean): Shape3D {
  const solids = solidsOf(body);
  if (!solids.length) return body.fuse(tool);
  if (!merge) return groupBodies([...solids, ...solidsOf(tool)])!;
  if (solids.length === 1) return body.fuse(tool);
  let t = tool;
  const kept: Shape3D[] = [];
  for (const s of solids) {
    const fused = s.fuse(t);
    if (solidsOf(fused).length < 1 + solidsOf(t).length) t = fused;
    else kept.push(s);
  }
  return groupBodies([...kept, ...solidsOf(t)])!;
}

/** Do something to each body of the part on its own (a cut, a fillet), keeping the bodies separate. */
function eachBody(body: Shape3D, fn: (solid: Shape3D) => Shape3D): Shape3D | null {
  const solids = solidsOf(body);
  if (solids.length <= 1) return fn(body);
  return groupBodies(solids.flatMap((s) => solidsOf(fn(s))));
}

function apply(ctx: Ctx, f: { id: Id }, tool: Shape3D | null, op: 'boss' | 'cut', merge = true): void {
  if (!tool) throw new Error('Nothing to build: the sketch needs a closed outline.');
  (ctx.tools[f.id] ??= []).push({ shape: tool, op, ...(merge ? {} : { merge: false }) });
  if (ctx.sm) {
    // Sheet metal: cuts go through the flanges and bends so the flat pattern gets them too.
    if (op === 'cut') ctx.sm = cutSheet(ctx.sm, tool);
    else ctx.smPost = [...(ctx.smPost ?? []), (b) => b.fuse(tool)];
    smRefresh(ctx);
    return;
  }
  if (ctx.weld) {
    ctx.weldPost = [...(ctx.weldPost ?? []), (b) => (op === 'boss' ? b.fuse(tool) : b.cut(tool))];
    weldRefresh(ctx);
    return;
  }
  if (op === 'boss') ctx.body = ctx.body ? addBoss(ctx.body, tool, merge) : tool;
  else {
    if (!ctx.body) throw new Error('There is nothing to cut yet.');
    ctx.body = eachBody(ctx.body, (b) => b.cut(tool));
  }
}

/** How far "through all" has to reach to clear the whole part from a plane. */
export function throughDepth(ctx: Ctx, frame: Frame): number {
  if (!ctx.body) return 1000;
  const { min, max } = topoOf(ctx.body).bbox;
  return len(sub(max, min)) + Math.abs(dot(sub(scale(add(min, max), 0.5), frame.o), frame.n)) + 10;
}

function holeTools(ctx: Ctx, f: HoleFeature): Shape3D | null {
  const k = kernel();
  const { frame, sketch } = sketchOf(ctx, f.sketchId);
  const used = new Set<Id>();
  for (const e of sketch.entities) {
    if (e.type === 'line') [e.a, e.b].forEach((p) => used.add(p));
    else if (e.type === 'arc') [e.a, e.b, e.c].forEach((p) => used.add(p));
    else if (e.type === 'spline') e.pts.forEach((p) => used.add(p));
    else used.add(e.c);
  }
  const spots = sketch.points.filter((p) => !used.has(p.id) && !p.fixed);
  const through = throughDepth(ctx, frame);
  const down = scale(frame.n, -1);
  const tools: Shape3D[] = [];
  for (const p of spots) {
    const top = to3(frame, p.x, p.y);
    const depth = f.depth ?? through;
    // Start a hair above the face so the cut is clean.
    let tool: Shape3D = k.makeCylinder(f.diameter / 2, depth + 0.01, add(top, scale(frame.n, 0.01)), down);
    const hd = f.headDiameter ?? f.diameter * 2;
    if (f.kind === 'counterbore') {
      tool = tool.fuse(k.makeCylinder(hd / 2, (f.headDepth ?? f.diameter) + 0.01, add(top, scale(frame.n, 0.01)), down));
    } else if (f.kind === 'countersink') {
      // 90 degree countersink: the cone is as deep as it is wide on each side.
      const h = (hd - f.diameter) / 2;
      const c1 = k.assembleWire([k.makeCircle(hd / 2, top, frame.n)]);
      const c2 = k.assembleWire([k.makeCircle(f.diameter / 2, add(top, scale(down, h)), frame.n)]);
      tool = tool.fuse(k.loft([c1, c2]));
    }
    tools.push(tool);
  }
  return fuseAll(tools);
}

function axisOf(ctx: Ctx, axis: FaceSig | EdgeSig | 'x' | 'y' | 'z'): { o: Vec3; d: Vec3 } {
  if (typeof axis === 'string') return { o: [0, 0, 0], d: axis === 'x' ? [1, 0, 0] : axis === 'y' ? [0, 1, 0] : [0, 0, 1] };
  if (!ctx.body) throw new Error('The axis for this pattern is missing.');
  const topo = topoOf(ctx.body);
  if ('p' in axis) {
    const i = faceAt(topo.faces, axis);
    const a = i >= 0 ? topo.faces[i].axis : undefined;
    if (a) return a;
    // A flat face: turn about its normal through its middle.
    if (i >= 0) return { o: topo.faces[i].sig.p, d: topo.faces[i].sig.n };
    throw new Error('The axis for this pattern is gone.');
  }
  const i = edgeAt(topo.edges, axis);
  if (i < 0) throw new Error('The axis for this pattern is gone.');
  const e = topo.edges[i];
  if (e.circle) return { o: e.circle.c, d: e.circle.n };
  return { o: e.sig.a, d: normalize(sub(e.sig.b, e.sig.a)) };
}

function buildFeature(ctx: Ctx, f: Feature): void {
  const k = kernel();
  if (isSheetFeature(f)) {
    buildSheetFeature(ctx, f);
    return;
  }
  if (isMoreFeature(f)) {
    buildMoreFeature(ctx, f);
    return;
  }
  if (isWeldFeature(f)) {
    buildWeldFeature(ctx, f);
    return;
  }
  if (isRoomFeature(f)) {
    buildRoomFeature(ctx, f);
    return;
  }
  switch (f.type) {
    case 'sketch':
      ctx.sketches[f.id] = placeSketch(ctx, f);
      return;
    case 'plane':
      ctx.planes[f.id] = offsetFrame(planeFrame(ctx, f.base), f.offset);
      return;
    case 'coordSys': {
      const topo = ctx.body ? topoOf(ctx.body) : null;
      const dirOf = (e: EdgeSig | null, def: Vec3): Vec3 => {
        if (!e || !topo) return def;
        const i = edgeAt(topo.edges, e);
        if (i < 0) throw new Error('An edge of the coordinate system is gone.');
        // Point away from the origin, as SolidWorks does for an edge picked near the origin.
        const { a, b } = topo.edges[i].sig;
        const o = f.origin ?? [0, 0, 0];
        return len(sub(a, o)) <= len(sub(b, o)) ? normalize(sub(b, a)) : normalize(sub(a, b));
      };
      const x = dirOf(f.x, [1, 0, 0]);
      let y = dirOf(f.y, [0, 1, 0]);
      y = sub(y, scale(x, dot(y, x)));
      if (len(y) < 1e-6) y = Math.abs(x[1]) < 0.9 ? sub([0, 1, 0], scale(x, x[1])) : sub([0, 0, 1], scale(x, x[2]));
      y = normalize(y);
      ctx.planes[f.id] = { o: f.origin ?? [0, 0, 0], x, y, n: cross(x, y) };
      return;
    }
    case 'import': {
      const s = k.deserializeShape(f.brep) as Shape3D;
      apply(ctx, f, s, 'boss');
      return;
    }
    case 'extrude': {
      const { frame, sketch } = sketchOf(ctx, f.sketchId);
      const prof = sketchProfiles(sketch.points, sketch.entities);
      let regions = prof.regions;
      if (f.thin) {
        // Thin feature: a wall along every open chain, and a band inside every closed outline.
        regions = [];
        for (const chain of prof.open) {
          const o = thinOutline(chain, f.thin);
          if (o) regions.push({ outer: o, holes: [] });
        }
        for (const r of prof.regions) {
          const ccw = polygonArea(loopPoints(r.outer)) > 0;
          const inner = offsetLoop(r.outer, ccw ? f.thin : -f.thin);
          regions.push({ outer: r.outer, holes: inner ? [inner] : [] });
        }
      }
      if (!regions.length) throw new Error(prof.open.length ? 'The sketch outline is open. Close it, or use a thin feature.' : 'The sketch is empty.');
      // Bosses grow out of the sketch plane; cuts go into the material.
      const sign = (f.op === 'cut' ? -1 : 1) * (f.flip ? -1 : 1);
      const depth = f.end === 'throughAll' ? throughDepth(ctx, frame) : f.linkThickness && ctx.sm ? ctx.sm.params.thickness : f.depth;
      if (!(depth > 0)) throw new Error('The depth must be more than zero.');
      const from = f.end === 'midplane' ? -depth / 2 : f.op === 'cut' ? -0.0 : 0;
      const start = offsetFrame(frame, sign * from);
      const vec = new k.Vector(scale(frame.n, sign * depth));
      // Draft On: the walls lean in (or out, for a negative angle) from the sketch plane.
      const lean = (s: Shape3D, from0: Frame, way: number): Shape3D => {
        if (!f.draft) return s;
        try {
          return draftSolid(s, from0.o, scale(frame.n, way), f.draft);
        } catch {
          throw new Error('The draft angle is too steep for this sketch and depth. Try a smaller angle.');
        }
      };
      let solids: Shape3D[];
      if (f.draft && f.end === 'midplane') {
        // Mid Plane with draft: each half leans away from the sketch plane.
        solids = regions.flatMap((r) => [1, -1].map((w) => lean(k.basicFaceExtrusion(regionFace(frame, r), new k.Vector(scale(frame.n, (w * depth) / 2))), frame, w)));
      } else solids = regions.map((r) => lean(k.basicFaceExtrusion(regionFace(start, r), vec), start, sign));
      if (f.depth2 && f.end === 'blind') {
        const vec2 = new k.Vector(scale(frame.n, -sign * f.depth2));
        for (const r of regions) solids.push(lean(k.basicFaceExtrusion(regionFace(frame, r), vec2), frame, -sign));
      }
      apply(ctx, f, fuseAll(solids), f.op, f.op === 'cut' || f.merge !== false);
      return;
    }
    case 'revolve': {
      const { frame, sketch } = sketchOf(ctx, f.sketchId);
      const axis = sketch.entities.find((e) => e.id === f.axisId);
      if (axis?.type !== 'line') throw new Error('Pick a centerline to revolve about.');
      const pa = sketch.points.find((p) => p.id === axis.a)!;
      const pb = sketch.points.find((p) => p.id === axis.b)!;
      const a3 = to3(frame, pa.x, pa.y);
      const d3 = normalize(sub(to3(frame, pb.x, pb.y), a3));
      const prof = sketchProfiles(sketch.points, sketch.entities.filter((e) => e.id !== f.axisId));
      let regions = prof.regions;
      if (!regions.length && prof.open.length) {
        // An open outline whose ends sit on the axis is closed along the axis, like SolidWorks offers to.
        regions = prof.open
          .map((chain): Region | null => {
            const s = chain.segs[0];
            const e = chain.segs[chain.segs.length - 1];
            const sp = s.type === 'line' || s.type === 'arc' ? s.a : s.type === 'spline' ? s.pts[0] : null;
            const ep = e.type === 'line' || e.type === 'arc' ? e.b : e.type === 'spline' ? e.pts[e.pts.length - 1] : null;
            if (!sp || !ep) return null;
            return { outer: { closed: true, segs: [...chain.segs, { type: 'line', a: ep, b: sp, id: 'close' }] }, holes: [] };
          })
          .filter((r): r is Region => !!r);
      }
      if (!regions.length) throw new Error('The sketch needs a closed outline to revolve.');
      const solids = regions.map((r) => k.revolution(regionFace(frame, r), a3, d3, f.angle));
      apply(ctx, f, fuseAll(solids), f.op);
      return;
    }
    case 'sweep': {
      const prof = sketchOf(ctx, f.profileId);
      const path = sketchOf(ctx, f.pathId);
      const pr = sketchProfiles(prof.sketch.points, prof.sketch.entities);
      const pp = sketchProfiles(path.sketch.points, path.sketch.entities);
      const chain = pp.open[0] ?? pp.regions[0]?.outer;
      if (!pr.regions.length) throw new Error('The sweep profile needs a closed outline.');
      if (!chain) throw new Error('The sweep path is empty.');
      const spine = loopWire(path.frame, chain);
      const solids: Shape3D[] = [];
      for (const r of pr.regions) {
        let s = k.genericSweep(loopWire(prof.frame, r.outer), spine, { frenet: true }) as Shape3D;
        for (const h of r.holes) s = s.cut(k.genericSweep(loopWire(prof.frame, h), spine, { frenet: true }) as Shape3D);
        solids.push(s);
      }
      apply(ctx, f, fuseAll(solids), f.op);
      return;
    }
    case 'loft': {
      const wires = f.profileIds.map((id) => {
        const s = sketchOf(ctx, id);
        const r = sketchProfiles(s.sketch.points, s.sketch.entities).regions[0];
        if (!r) throw new Error('Every loft profile needs a closed outline.');
        return loopWire(s.frame, r.outer);
      });
      if (wires.length < 2) throw new Error('A loft needs at least two profiles on different planes.');
      apply(ctx, f, k.loft(wires), f.op);
      return;
    }
    case 'hole':
      apply(ctx, f, holeTools(ctx, f), 'cut');
      return;
    case 'joint':
      for (const t of jointTools(f)) apply(ctx, f, t.shape, t.op);
      return;
    case 'shell': {
      if (!ctx.body) throw new Error('There is nothing to shell yet.');
      const open = findFaces(ctx.body, f.faces);
      if (!open.length) {
        // No face to open: the kernel hands back just the inner (shrunken) solid, so hollow the body with it
        // and keep the outside as it was. This is also what the preview shows before a face is clicked.
        try {
          ctx.body = eachBody(ctx.body, (b) => b.cut(b.shell(f.thickness, (fd) => fd.when(() => false))) as Shape3D);
        } catch {
          throw new Error('The part could not be hollowed with walls this thick. Click the face to open up, or try thinner walls.');
        }
        return;
      }
      // Only the body whose face was picked is hollowed.
      ctx.body = eachBody(ctx.body, (b) => (b.faces.some((x) => open.some((o) => o.isSame(x))) ? b.shell(f.thickness, (fd) => fd.when(({ element }) => open.some((o) => o.isSame(element)))) : b));
      return;
    }
    case 'fillet':
    case 'chamfer': {
      if (!ctx.body) throw new Error('There is nothing to round yet.');
      const sigs = matchEdgeSigs(ctx.body, f.edges);
      if (!sigs.length) throw new Error('Pick at least one edge.');
      const size = f.type === 'fillet' ? f.radius : f.distance;
      const pick = (e: Edge): number | null => {
        const info = edgeInfo(e, []);
        return sigs.some((s) => edgeScore(s, info.sig) < 1e-4) ? size : null;
      };
      const round = (body: Shape3D): Shape3D => {
        if (f.type === 'chamfer' && f.angle !== undefined && Math.abs(f.angle - 45) > 1e-9) {
          // Angle-Distance: the distance is measured on the flat face beside the edge (the end
          // of a hole or a tube), the angle from that face. Flip measures on the other face.
          if (!(f.angle > 0 && f.angle < 90)) throw new Error('angle');
          const faces = body.faces;
          const angle = f.angle;
          const flip = !!f.flip;
          return body.chamfer((e: Edge) => {
            if (pick(e) === null) return null;
            const beside = faces.filter((face) => face.edges.some((x) => x.isSame(e)));
            if (!beside.length) return size;
            let i = Math.max(0, beside.findIndex((face) => face.geomType === 'PLANE'));
            if (flip && beside.length > 1) i = i === 0 ? 1 : 0;
            const on = beside[i];
            return { distance: size, angle, selectedFace: (ff) => ff.when(({ element }) => on.isSame(element)) };
          });
        }
        return f.type === 'fillet' ? body.fillet(pick) : body.chamfer(pick);
      };
      try {
        // Each body is rounded on its own, and only if one of the picked edges is on it.
        ctx.body = eachBody(ctx.body, (b) => (b.edges.some((e) => pick(e) !== null) ? round(b) : b));
      } catch {
        throw new Error(`The ${f.type} could not be built on these edges. Try a smaller size, or pick edges that do not run into a rounded corner.`);
      }
      return;
    }
    case 'mirror': {
      const frame = planeFrame(ctx, f.plane);
      if (!f.featureIds.length) {
        if (!ctx.body) throw new Error('There is nothing to mirror yet.');
        ctx.body = ctx.body.fuse(ctx.body.clone().mirror(frame.n, frame.o));
        return;
      }
      for (const id of f.featureIds)
        for (const t of ctx.tools[id] ?? []) apply(ctx, f, t.shape.clone().mirror(frame.n, frame.o), t.op, t.merge !== false);
      return;
    }
    case 'linearPattern': {
      const d = scale(axisOf(ctx, f.dir).d, f.reverse ? -1 : 1);
      for (let i = 1; i < f.count; i++)
        for (const id of f.featureIds)
          for (const t of ctx.tools[id] ?? []) apply(ctx, f, t.shape.clone().translate(scale(d, f.spacing * i)), t.op, t.merge !== false);
      return;
    }
    case 'circularPattern': {
      const ax = axisOf(ctx, f.axis);
      const step = Math.abs(f.angle) >= 360 ? 360 / f.count : f.angle / Math.max(1, f.count - 1);
      for (let i = 1; i < f.count; i++)
        for (const id of f.featureIds)
          for (const t of ctx.tools[id] ?? []) apply(ctx, f, t.shape.clone().rotate(step * i, ax.o, ax.d), t.op, t.merge !== false);
      return;
    }
  }
}

const EMPTY = { positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0), triFace: new Uint32Array(0) };

export interface BuildOptions {
  configId?: Id;
  /** Build only the first `upTo` features (the rollback bar, or editing a sketch). */
  upTo?: number;
  /** Extra features to try on top, without saving them (live preview). */
  preview?: Feature[];
}

/** Rebuild a part. Needs the kernel loaded. Earlier results are reused where nothing changed. */
export function buildPart(part: PartDoc, opts: BuildOptions = {}): BuiltPart {
  let feats = resolveFeatures(part, opts.configId);
  const limit = Math.min(opts.upTo ?? part.rollback ?? feats.length, feats.length);
  feats = feats.slice(0, limit);
  if (opts.preview) {
    // A preview replaces a feature with the same id, or goes on the end.
    for (const p of opts.preview) {
      const i = feats.findIndex((f) => f.id === p.id);
      if (i >= 0) feats = feats.map((f, j) => (j === i ? p : f));
      else feats = [...feats, p];
    }
  }
  const cacheKey = `${part.id}:${opts.configId ?? part.activeConfig}`;
  const stages = stageCache.get(cacheKey) ?? [];
  let ctx: Ctx = { body: null, tools: {}, planes: {}, sketches: {}, errors: {} };
  let valid = true;
  const next: Stage[] = [];
  const alive = new Set<Id>();
  aliveNow = alive;
  feats.forEach((f, i) => {
    const key = JSON.stringify(f);
    const old = stages[i];
    if (valid && old && old.key === key) {
      const { key: _k, ...rest } = old;
      void _k;
      ctx = rest;
      next.push(old);
      if (!f.suppressed && !ctx.errors[f.id]) alive.add(f.id);
      return;
    }
    valid = false;
    // Copy the records so cached stages stay as they were.
    ctx = { ...ctx, tools: { ...ctx.tools }, planes: { ...ctx.planes }, sketches: { ...ctx.sketches }, errors: { ...ctx.errors } };
    if (!f.suppressed) {
      const before = ctx.body;
      const smBefore = ctx.sm;
      const postBefore = ctx.smPost;
      const surfsBefore = ctx.surfs;
      const weldBefore = ctx.weld;
      const weldPostBefore = ctx.weldPost;
      try {
        buildFeature(ctx, f);
        if (ctx.body && ctx.body !== before && ctx.body.isNull) throw new Error('This feature left nothing of the part.');
        // Fillets, chamfers and shells on sheet metal are redone whenever the sheet changes.
        if (smBefore && ctx.sm === smBefore && ctx.body !== before && ctx.smPost === postBefore && !isSheetFeature(f)) {
          const feat = f;
          const sketches = ctx.sketches;
          const planes = ctx.planes;
          ctx.smPost = [
            ...(ctx.smPost ?? []),
            (b) => {
              const c: Ctx = { body: b, tools: {}, planes, sketches, errors: {} };
              buildFeature(c, feat);
              return c.body ?? b;
            },
          ];
        }
        // The same for weldments: fillets, chamfers and the like are redone when a member is trimmed later.
        if (weldBefore && ctx.weld === weldBefore && ctx.body !== before && ctx.weldPost === weldPostBefore && !isWeldFeature(f)) {
          const feat = f;
          const sketches = ctx.sketches;
          const planes = ctx.planes;
          ctx.weldPost = [
            ...(ctx.weldPost ?? []),
            (b) => {
              const c: Ctx = { body: b, tools: {}, planes, sketches, errors: {} };
              buildFeature(c, feat);
              return c.body ?? b;
            },
          ];
        }
        alive.add(f.id);
        if (ctx.body !== before) recordMakers(ctx.body, before, f.id);
      } catch (err) {
        ctx.weld = weldBefore;
        ctx.weldPost = weldPostBefore;
        ctx.body = before;
        ctx.sm = smBefore;
        ctx.smPost = postBefore;
        ctx.surfs = surfsBefore;
        ctx.errors[f.id] = err instanceof Error && err.message && !/^\d+$/.test(err.message) ? err.message : 'This feature could not be built. Check its sketch and sizes.';
      }
    }
    next.push({ key, ...ctx });
  });
  aliveNow = undefined;
  // Previews are not kept, so the saved model's cache stays warm.
  // A shorter build that reused every stage (editing a sketch part-way up the tree, a preview) keeps the
  // later stages too: each one is checked against its feature before it is used again, so nothing stale
  // can come back, and the rest of the part does not have to be rebuilt from scratch afterwards.
  const kept = opts.preview ? next.slice(0, Math.max(0, next.length - opts.preview.length)) : next;
  const prefix = stages.length > kept.length && kept.every((st, i) => stages[i] === st);
  stageCache.set(cacheKey, prefix ? stages : kept);
  const base = { errors: ctx.errors, alive, planes: ctx.planes, sketches: ctx.sketches, sheet: ctx.sm, weld: ctx.weld };
  // Hidden surface features do not show; the rest are drawn and picked along with the solid.
  const hidden = new Set(feats.filter((f) => f.hidden).map((f) => f.id));
  const surfs = (ctx.surfs ?? []).filter((s) => !hidden.has(s.id));
  if (!surfs.length) {
    if (!ctx.body) return { shape: null, ...EMPTY, faces: [], edges: [], vertices: [], bbox: null, volume: 0, ...base };
    const topo = topoOf(ctx.body);
    return { shape: ctx.body, ...topo, ...base, bodies: nameBodies(ctx, feats, topo.bodies) };
  }
  const merged = mergeTopo(ctx.body ? topoOf(ctx.body) : null, surfs)!;
  let at = merged.surfFaceStart;
  const surfaces = surfs.map((s) => {
    const n = topoOf(s.shape).faces.length;
    const entry = { id: s.id, firstFace: at, faces: n };
    at += n;
    return entry;
  });
  return { shape: ctx.body, ...merged.topo, ...base, surfaces, bodies: ctx.body ? nameBodies(ctx, feats, topoOf(ctx.body).bodies) : undefined };
}

const bodyNames = new WeakMap<object, BodyInfo[]>();

/** Name each body after the last feature that added material to it ("Boss-Extrude2"), as SolidWorks does. */
function nameBodies(ctx: Ctx, feats: Feature[], bodies: BodyInfo[] | undefined): BodyInfo[] | undefined {
  if (!bodies || !ctx.body || ctx.weld || ctx.sm) return bodies;
  const hit = bodyNames.get(ctx.body);
  if (hit) return hit;
  const k = kernel();
  const solids = bodies.length === 1 ? [ctx.body] : solidsOf(ctx.body);
  const apart = (a: { min: Vec3; max: Vec3 }, b: { min: Vec3; max: Vec3 }) => [0, 1, 2].some((i) => a.min[i] > b.max[i] + 1e-6 || b.min[i] > a.max[i] + 1e-6);
  const named = bodies.map((b, i): BodyInfo => {
    for (let j = feats.length - 1; j >= 0; j--) {
      const f = feats[j];
      const tools = (ctx.tools[f.id] ?? []).filter((t) => t.op === 'boss');
      if (!tools.length) continue;
      if (bodies.length === 1) return { ...b, name: f.name, featureId: f.id };
      for (const t of tools) {
        try {
          const [tmin, tmax] = t.shape.boundingBox.bounds;
          if (apart(b.bbox, { min: [...tmin] as Vec3, max: [...tmax] as Vec3 })) continue;
          const shared = k.measureVolume(t.shape.intersect(solids[i]));
          // A boss kept as its own body (Merge result off) names only that body, not a board it merely crosses.
          if (t.merge === false ? shared > 1e-6 && shared >= b.volume * 0.999 : shared > 1e-6) return { ...b, name: f.name, featureId: f.id };
        } catch {
          // not this one
        }
      }
    }
    return b;
  });
  // Bodies from the same feature (a pattern, a sketch with two outlines) are numbered: LPattern1[1], LPattern1[2].
  const count = new Map<string, number>();
  for (const b of named) if (b.name) count.set(b.name, (count.get(b.name) ?? 0) + 1);
  const seen = new Map<string, number>();
  const out = named.map((b, i): BodyInfo => {
    if (!b.name) return { ...b, name: `Body${i + 1}` };
    if ((count.get(b.name) ?? 0) < 2) return b;
    const n = (seen.get(b.name) ?? 0) + 1;
    seen.set(b.name, n);
    return { ...b, name: `${b.name}[${n}]` };
  });
  bodyNames.set(ctx.body, out);
  return out;
}

export function clearBuildCache(): void {
  stageCache.clear();
}
