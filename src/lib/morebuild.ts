// Builds the features in more.ts with the OpenCascade kernel: Draft, Rib,
// Dome and the surface tools. Surfaces are kept beside the solid as "surface
// bodies" (sheets with no thickness) until they are thickened or knit solid.

import type { AnyShape, Edge, Face, Shape3D, Wire } from 'replicad';
import type { FaceSig, Id } from './doc';
import { loopWire, planeFrame, regionFace, sketchOf, throughDepth, topoOf, type Ctx, type Topo } from './build';
import { bestMatch, circleFrom3, faceScore, offsetFrame, to3 } from './frames';
import { kernel } from './kernel';
import type { MoreFeature } from './more';
import { add, cross, dot, len, normalize, scale, sub, type Vec3 } from './quat';
import { thinOutline } from './sketch/offset';
import { loopPoints, sketchProfiles, type Loop, type P2 } from './sketch/profiles';

/** A surface body: a sheet with no thickness, named after the feature that made it. */
export interface SurfBody {
  id: Id;
  shape: Shape3D;
}

const RAD = Math.PI / 180;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const OC = (): any => kernel().getOC();
const progress = () => new (OC().Message_ProgressRange)();
const tup = (v: { x: number; y: number; z: number }): Vec3 => [v.x, v.y, v.z];

/** Any kernel shape as something with faces and edges that can be meshed (a lone face goes in a compound). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function wrap(raw: any): Shape3D {
  const k = kernel();
  const s = k.cast(raw) as AnyShape;
  if (s instanceof k.Face || s instanceof k.Wire || s instanceof k.Edge || s instanceof k.Vertex) return k.makeCompound([s]) as Shape3D;
  return s as Shape3D;
}

const facesOf = (s: Shape3D): Face[] => s.faces;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sew(raws: any[]): Shape3D {
  const oc = OC();
  const s = new oc.BRepBuilderAPI_Sewing(1e-6, true, true, true, false);
  for (const r of raws) s.Add(r);
  s.Perform(progress());
  return wrap(s.SewedShape());
}

/** One face or one shell, for the kernel tools that want exactly that. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sheetOf(shape: Shape3D): any {
  const k = kernel();
  const faces = facesOf(shape);
  if (faces.length === 1) return faces[0].wrapped;
  if (shape instanceof k.Shell) return shape.wrapped;
  const sewn = sew(faces.map((f) => f.wrapped));
  if (sewn instanceof k.Shell) return sewn.wrapped;
  throw new Error('These faces do not join into one surface. Knit them first.');
}

function boolean(kind: 'cut' | 'common', a: Shape3D, b: Shape3D): Shape3D {
  const oc = OC();
  const op = kind === 'cut' ? new oc.BRepAlgoAPI_Cut(a.wrapped, b.wrapped, progress()) : new oc.BRepAlgoAPI_Common(a.wrapped, b.wrapped, progress());
  if (!op.IsDone()) op.Build(progress());
  return wrap(op.Shape());
}

/** Is this point inside the solid? */
function holds(solid: Shape3D, p: Vec3): boolean {
  const k = kernel();
  try {
    const probe = k.makeSphere(0.02).translate(p) as Shape3D;
    return k.measureVolume(probe.intersect(solid)) > 1e-9;
  } catch {
    return false;
  }
}

/** The separate solid bodies inside a shape (one for an ordinary part). */
export function solidsOf(shape: Shape3D): Shape3D[] {
  const k = kernel();
  const out: Shape3D[] = [];
  for (const s of k.iterTopo(shape.wrapped, 'solid')) out.push(k.cast(s) as Shape3D);
  return out;
}

function fuseInto(ctx: Ctx, solid: Shape3D): void {
  ctx.body = ctx.body ? ctx.body.fuse(solid) : solid;
}


/** Edges on the rim of a sheet (used by one face only). */
function freeEdges(shape: Shape3D): Edge[] {
  const all = shape.faces.flatMap((f) => f.edges);
  return all.filter((e) => all.filter((o) => o.isSame(e)).length === 1);
}

/** A sheet given thickness `d` (to the other side when negative), as a solid. */
function thickenSheet(shape: Shape3D, d: number): Shape3D {
  const k = kernel();
  const oc = OC();
  const tidy = (raw: unknown): Shape3D => {
    let s = k.cast(raw as never) as Shape3D;
    if (k.measureVolume(s) < 0) s = k.cast(s.wrapped.Reversed()) as Shape3D;
    return s;
  };
  const simple = (): Shape3D => {
    const m = new oc.BRepOffsetAPI_MakeThickSolid();
    m.MakeThickSolidBySimple(sheetOf(shape), d);
    return tidy(m.Shape());
  };
  if (shape.faces.length === 1) return simple();
  // Several faces: offset them with sharp corners where they meet (as SolidWorks does), then close the rim.
  try {
    const base = wrap(sheetOf(shape));
    const m = new oc.BRepOffsetAPI_MakeThickSolid();
    m.MakeThickSolidByJoin(base.wrapped, new oc.NCollection_List_TopoDS_Shape(), d, 1e-4, oc.BRepOffset_Mode.BRepOffset_Skin, false, false, oc.GeomAbs_JoinType.GeomAbs_Intersection, false, progress());
    const off = wrap(m.Shape());
    const rim = freeEdges(base);
    const far = freeEdges(off);
    if (rim.length && rim.length === far.length) {
      const used = new Set<number>();
      const sides: Shape3D[] = [];
      for (const e of rim) {
        const mid = tup(e.pointAt(0.5));
        let best = -1;
        let bd = Infinity;
        far.forEach((o, i) => {
          const dd = len(sub(tup(o.pointAt(0.5)), mid));
          if (!used.has(i) && dd < bd) {
            bd = dd;
            best = i;
          }
        });
        used.add(best);
        const o = far[best];
        const band = (other: Edge): Shape3D => k.loft([k.assembleWire([e]), k.assembleWire([other])], { ruled: true }, true);
        const a = band(o);
        let pick = a;
        try {
          const b = band(k.cast(o.wrapped.Reversed()) as Edge);
          if (k.measureArea(b) > k.measureArea(a) * 1.01) pick = b;
        } catch {
          // keep the first
        }
        sides.push(pick);
      }
      const closed = sew([base.wrapped, off.wrapped, ...sides.map((x) => x.wrapped)]);
      if (closed instanceof k.Shell && closed.wrapped.Closed()) {
        const solid = tidy(k.makeSolid([closed]).wrapped);
        const expect = Math.abs(d) * k.measureArea(base);
        const v = k.measureVolume(solid);
        if (v > expect * 0.5 && v < expect * 1.5 && new oc.BRepCheck_Analyzer(solid.wrapped, true, false).IsValid()) return solid;
      }
    }
  } catch {
    // fall back to the simple offset
  }
  return simple();
}

// ---------------------------------------------------------------- finding picked faces

interface Found {
  face: Face;
  /** Index in ctx.surfs, or -1 for the solid body. */
  surf: number;
  score: number;
}

/** The face a remembered pick points at now, on the solid or on any surface body. */
function findFace(ctx: Ctx, sig: FaceSig, where: 'any' | 'surface' = 'any'): Found | null {
  let best: Found | null = null;
  const look = (shape: Shape3D, surf: number) => {
    const topo = topoOf(shape);
    const i = bestMatch(topo.faces, (f) => faceScore(sig, f.sig));
    if (i < 0) return;
    const score = faceScore(sig, topo.faces[i].sig);
    // A surface lying on a face of the solid wins when the surface was asked for.
    if (!best || score < best.score - 1e-9) best = { face: shape.faces[i], surf, score };
  };
  (ctx.surfs ?? []).forEach((s, i) => look(s.shape, i));
  if (where === 'any' && ctx.body) look(ctx.body, -1);
  return best;
}

function replaceSurfs(ctx: Ctx, remove: number[], added: SurfBody[]): void {
  ctx.surfs = [...(ctx.surfs ?? []).filter((_, i) => !remove.includes(i)), ...added];
}

// ---------------------------------------------------------------- draft

/**
 * Lean faces of a solid by `angle` degrees about the plane through `origin`
 * with normal `dir` (the direction of pull). With no faces given, every side
 * face (those that stand along the pull direction) is drafted.
 */
export function draftSolid(solid: Shape3D, origin: Vec3, dir: Vec3, angle: number, faces?: Face[]): Shape3D {
  const oc = OC();
  const k = kernel();
  const d = new oc.BRepOffsetAPI_DraftAngle(solid.wrapped);
  const gdir = new oc.gp_Dir(dir[0], dir[1], dir[2]);
  const pln = new oc.gp_Pln(new oc.gp_Pnt(origin[0], origin[1], origin[2]), gdir);
  const list =
    faces ??
    solid.faces.filter((f) => {
      const t = f.geomType;
      if (t === 'PLANE') return Math.abs(dot(normalize(tup(f.normalAt(f.center))), dir)) < 0.999;
      return true;
    });
  if (!list.length) throw new Error('Pick the faces to draft.');
  for (const f of list) {
    d.Add(f.wrapped, gdir, angle * RAD, pln, true);
    if (!d.AddDone()) throw new Error('One of the faces cannot be drafted from this neutral plane. Faces to draft must stand up from the neutral plane, not lie parallel to it.');
  }
  d.Build(progress());
  if (!d.IsDone()) throw new Error('The draft could not be built. Try a smaller angle, or draft fewer faces at once.');
  const out = k.cast(d.Shape()) as Shape3D;
  if (!(k.measureVolume(out) > 0)) throw new Error('The draft angle is too steep for this part.');
  return out;
}

// ---------------------------------------------------------------- rib

const lineLoop = (pts: P2[]): Loop => ({ closed: false, segs: pts.slice(1).map((b, i) => ({ type: 'line' as const, a: pts[i], b, id: `rib${i}` })) });

function buildRib(ctx: Ctx, f: Extract<MoreFeature, { type: 'rib' }>): void {
  const k = kernel();
  if (!ctx.body) throw new Error('A rib needs a part to brace. Make the walls first.');
  const body = ctx.body;
  const { frame, sketch } = sketchOf(ctx, f.sketchId);
  const prof = sketchProfiles(sketch.points, sketch.entities);
  const chain = prof.open[0];
  if (!chain) throw new Error('A rib is made from an open sketch: one line (or a few joined lines) running between the walls.');
  if (!(f.thickness > 0)) throw new Error('The rib thickness must be more than zero.');
  const pts = loopPoints(chain);
  if (pts.length < 2) throw new Error('The rib sketch is too short.');
  const { min, max } = topoOf(body).bbox;
  const diag = len(sub(max, min));
  // SolidWorks extends the ends of the rib sketch until they meet the part.
  const unit = (a: P2, b: P2): P2 => {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
  };
  const d0 = unit(pts[1], pts[0]);
  const d1 = unit(pts[pts.length - 2], pts[pts.length - 1]);
  const E = diag + 10;
  const first: P2 = [pts[0][0] + d0[0] * E, pts[0][1] + d0[1] * E];
  const last: P2 = [pts[pts.length - 1][0] + d1[0] * E, pts[pts.length - 1][1] + d1[1] * E];
  const ext: P2[] = [first, ...pts, last];
  const chord = unit(pts[0], pts[pts.length - 1]);
  const left: P2 = [-chord[1], chord[0]];
  const midI = Math.floor((pts.length - 1) / 2);
  const mid2: P2 = [(pts[midI][0] + pts[midI + 1][0]) / 2, (pts[midI][1] + pts[midI + 1][1]) / 2];
  const centre = scale(add(min, max), 0.5);
  const L = diag + len(sub(to3(frame, mid2[0], mid2[1]), centre)) + 10;
  const t = f.thickness;
  const from = f.side === 'both' ? -t / 2 : f.side === 'first' ? 0 : -t;

  /** The rib grown one way: the tool, cut back by the part, and the piece next to the sketch line. */
  const attempt = (sign: number): Shape3D | null => {
    let tool: Shape3D;
    let grow: Vec3;
    let midPlane = frame;
    if (f.dir === 'parallel') {
      // Thickness is across the sketch plane; the rib fills in the plane, square to the line.
      const g: P2 = [left[0] * sign, left[1] * sign];
      const base = offsetFrame(frame, from);
      const outline = [...ext, ...[...ext].reverse().map((p): P2 => [p[0] + g[0] * L, p[1] + g[1] * L])];
      const face = k.makePolygon(outline.map((p) => to3(base, p[0], p[1])));
      tool = k.basicFaceExtrusion(face, new k.Vector(scale(frame.n, t)));
      grow = sub(to3(frame, g[0], g[1]), frame.o);
      midPlane = offsetFrame(frame, from + t / 2);
    } else {
      // Thickness is in the sketch plane; the rib grows square to the plane.
      const side = lineLoop(ext.map((p): P2 => [p[0] + left[0] * from, p[1] + left[1] * from]));
      const outline = thinOutline(side, t);
      if (!outline) throw new Error('The rib sketch could not be thickened. Use straight lines or gentle arcs.');
      const face = k.makeFace(loopWire(frame, outline));
      tool = k.basicFaceExtrusion(face, new k.Vector(scale(frame.n, sign * L)));
      grow = scale(frame.n, sign);
      const m = from + t / 2;
      midPlane = { ...frame, o: to3(frame, left[0] * m, left[1] * m) };
    }
    const at = (p: P2, along: number): Vec3 => add(to3(midPlane, p[0], p[1]), scale(grow, along));
    const pieces = solidsOf(boolean('cut', tool, body));
    const piece = pieces.find((s) => holds(s, at(mid2, 0.06)));
    if (!piece) return null;
    // It must stop at the part: not run on to the far end, nor out past the ends of the line.
    if (holds(piece, at(mid2, L - 1)) || holds(piece, at(first, 0.06)) || holds(piece, at(last, 0.06))) return null;
    return piece;
  };

  const order = f.flip ? [-1, 1] : [1, -1];
  const rib = attempt(order[0]) ?? (f.flip === undefined ? attempt(order[1]) : null);
  if (!rib) throw new Error('The rib does not reach the part on this side. Tick or clear Flip material side, and check that the sketch line runs between two walls.');
  ctx.body = body.fuse(rib);
}

// ---------------------------------------------------------------- dome

function buildDome(ctx: Ctx, f: Extract<MoreFeature, { type: 'dome' }>): void {
  const k = kernel();
  if (!ctx.body) throw new Error('There is nothing to put a dome on yet.');
  if (!f.face) throw new Error('Pick the round flat face to dome.');
  if (!(f.distance > 0)) throw new Error('The dome height must be more than zero.');
  const topo = topoOf(ctx.body);
  const i = bestMatch(topo.faces, (x) => faceScore(f.face!, x.sig));
  const face = i >= 0 ? ctx.body.faces[i] : null;
  const edges = face?.edges ?? [];
  if (!face || face.geomType !== 'PLANE' || edges.length !== 1 || edges[0].geomType !== 'CIRCLE') throw new Error('Dome works on round flat faces (the end of a cylinder, a knob or a dowel).');
  const circle = circleFrom3(tup(edges[0].pointAt(0.1)), tup(edges[0].pointAt(0.4)), tup(edges[0].pointAt(0.8)));
  if (!circle) throw new Error('Dome works on round flat faces.');
  const out = topo.faces[i].sig.n;
  const n = f.reverse ? scale(out, -1) : out;
  const c = circle.c;
  const r = circle.r;
  const h = f.distance;
  let u = cross(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]);
  u = normalize(u);
  const w = cross(u, n);
  const A = add(c, scale(u, r));
  const B = add(c, scale(n, h));
  // A quarter ellipse from the rim up to the top of the dome, spun about the middle.
  const arc = Math.abs(r - h) < 1e-9 ? k.makeThreePointArc(A, add(c, add(scale(u, r * Math.SQRT1_2), scale(n, r * Math.SQRT1_2))), B) : r > h ? k.makeEllipseArc(r, h, 0, Math.PI / 2, c, w, u) : k.makeEllipseArc(h, r, Math.PI * 1.5, Math.PI * 2, c, w, n);
  const wire = k.assembleWire([arc, k.makeLine(B, c), k.makeLine(c, A)]);
  const solid = k.revolution(k.makeFace(wire), c, n, 360);
  ctx.body = f.reverse ? ctx.body.cut(solid) : ctx.body.fuse(solid);
}

// ---------------------------------------------------------------- surfaces

function sketchWires(ctx: Ctx, sketchId: Id, skip?: Id): { wires: Wire[]; frame: ReturnType<typeof sketchOf>['frame'] } {
  const { frame, sketch } = sketchOf(ctx, sketchId);
  const prof = sketchProfiles(sketch.points, skip ? sketch.entities.filter((e) => e.id !== skip) : sketch.entities);
  const loops = [...prof.regions.flatMap((r) => [r.outer, ...r.holes]), ...prof.open];
  if (!loops.length) throw new Error('The sketch is empty. Draw the outline of the surface first.');
  return { wires: loops.map((l) => loopWire(frame, l)), frame };
}

const group = (shapes: Shape3D[]): Shape3D => (shapes.length === 1 ? shapes[0] : (kernel().makeCompound(shapes) as Shape3D));

/** A block reaching far to one side of a plane (for trimming with a plane or a sketch line). */
function halfBlock(o: Vec3, x: Vec3, y: Vec3, n: Vec3, big: number): Shape3D {
  const k = kernel();
  const c = (a: number, b: number): Vec3 => add(o, add(scale(x, a * big), scale(y, b * big)));
  const face = k.makePolygon([c(-1, -1), c(1, -1), c(1, 1), c(-1, 1)]);
  return k.basicFaceExtrusion(face, new k.Vector(scale(n, big)));
}

function trimTool(ctx: Ctx, f: Extract<MoreFeature, { type: 'surfaceTrim' }>, big: number): Shape3D {
  const k = kernel();
  if (f.toolSketchId) {
    const { frame, sketch } = sketchOf(ctx, f.toolSketchId);
    const prof = sketchProfiles(sketch.points, sketch.entities);
    const back = offsetFrame(frame, -big);
    const through = new k.Vector(scale(frame.n, 2 * big));
    if (prof.regions.length) {
      let tool: Shape3D | null = null;
      for (const r of prof.regions) {
        const s = k.basicFaceExtrusion(regionFace(back, r), through);
        tool = tool ? tool.fuse(s) : s;
      }
      return tool!;
    }
    const chain = prof.open[0];
    if (!chain) throw new Error('The trim sketch is empty.');
    // An open line cuts like a knife: everything to its left is one side.
    const pts = loopPoints(chain);
    const dir = (a: P2, b: P2): P2 => {
      const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
    };
    const d0 = dir(pts[1], pts[0]);
    const d1 = dir(pts[pts.length - 2], pts[pts.length - 1]);
    const first: P2 = [pts[0][0] + d0[0] * big, pts[0][1] + d0[1] * big];
    const last: P2 = [pts[pts.length - 1][0] + d1[0] * big, pts[pts.length - 1][1] + d1[1] * big];
    const ch = dir(first, last);
    const left: P2 = [-ch[1] * big, ch[0] * big];
    const outline: P2[] = [first, ...pts, last, [last[0] + left[0], last[1] + left[1]], [first[0] + left[0], first[1] + left[1]]];
    return k.basicFaceExtrusion(k.makePolygon(outline.map((p) => to3(back, p[0], p[1]))), through);
  }
  if (f.toolPlane) {
    const fr = planeFrame(ctx, f.toolPlane);
    return halfBlock(fr.o, fr.x, fr.y, fr.n, big);
  }
  throw new Error('Pick a trim tool: a sketch drawn across the surface, or a plane.');
}

function buildSurface(ctx: Ctx, f: MoreFeature): void {
  const k = kernel();
  const oc = OC();
  switch (f.type) {
    case 'surfaceExtrude': {
      if (!(f.depth > 0)) throw new Error('The depth must be more than zero.');
      const { wires, frame } = sketchWires(ctx, f.sketchId);
      const sign = f.flip ? -1 : 1;
      const vec = new k.Vector(scale(frame.n, sign * f.depth));
      const shift = f.end === 'midplane' ? scale(frame.n, (-sign * f.depth) / 2) : null;
      const shells = wires.map((w) => {
        const start = shift ? (w.translate(shift) as Wire) : w;
        return wrap(new oc.BRepPrimAPI_MakePrism(start.wrapped, vec.wrapped, false, true).Shape());
      });
      replaceSurfs(ctx, [], [{ id: f.id, shape: group(shells) }]);
      return;
    }
    case 'surfaceRevolve': {
      const { frame, sketch } = sketchOf(ctx, f.sketchId);
      const axis = sketch.entities.find((e) => e.id === f.axisId);
      if (axis?.type !== 'line') throw new Error('Pick a centerline to revolve about.');
      const pa = sketch.points.find((p) => p.id === axis.a)!;
      const pb = sketch.points.find((p) => p.id === axis.b)!;
      const a3 = to3(frame, pa.x, pa.y);
      const d3 = normalize(sub(to3(frame, pb.x, pb.y), a3));
      const { wires } = sketchWires(ctx, f.sketchId, f.axisId);
      const ax = k.makeAx1(a3, d3);
      const angle = Math.min(360, Math.max(0.1, f.angle)) * RAD;
      const shells = wires.map((w) => wrap(new oc.BRepPrimAPI_MakeRevol(w.wrapped, ax, angle, false).Shape()));
      replaceSurfs(ctx, [], [{ id: f.id, shape: group(shells) }]);
      return;
    }
    case 'surfacePlanar': {
      const { frame, sketch } = sketchOf(ctx, f.sketchId);
      const regions = sketchProfiles(sketch.points, sketch.entities).regions;
      if (!regions.length) throw new Error('A planar surface needs a closed sketch outline.');
      replaceSurfs(ctx, [], [{ id: f.id, shape: k.makeCompound(regions.map((r) => regionFace(frame, r))) as Shape3D }]);
      return;
    }
    case 'surfaceOffset': {
      const faces: Face[] = [];
      for (const sig of f.faces) {
        const hit = findFace(ctx, sig);
        if (hit && !faces.some((x) => x.isSame(hit.face))) faces.push(hit.face);
      }
      if (!faces.length) throw new Error('Pick the faces to offset.');
      const base = faces.length === 1 ? (k.makeCompound([faces[0]]) as Shape3D) : sew(faces.map((x) => x.wrapped));
      const d = (f.flip ? -1 : 1) * f.distance;
      if (Math.abs(d) < 1e-9) {
        // Zero distance: a copy of the faces, right where they are.
        replaceSurfs(ctx, [], [{ id: f.id, shape: base }]);
        return;
      }
      const m = new oc.BRepOffsetAPI_MakeOffsetShape();
      try {
        m.PerformBySimple(sheetOf(base), d);
      } catch {
        throw new Error('These faces cannot be offset that far. Try a smaller distance.');
      }
      replaceSurfs(ctx, [], [{ id: f.id, shape: wrap(m.Shape()) }]);
      return;
    }
    case 'surfaceTrim': {
      if (!f.target) throw new Error('Click the part of the surface to keep.');
      const hit = findFace(ctx, f.target, 'surface');
      if (!hit || hit.surf < 0) throw new Error('Pick a surface to trim. Trim Surface works on surfaces, not on the solid.');
      const target = ctx.surfs![hit.surf].shape;
      const { min, max } = topoOf(target).bbox;
      const big = Math.max(1000, (len(sub(max, min)) + len(scale(add(min, max), 0.5))) * 4);
      const tool = trimTool(ctx, f, big);
      const inside = boolean('common', target, tool);
      const outside = boolean('cut', target, tool);
      const has = (s: Shape3D) => facesOf(s).length > 0;
      if (!has(inside) || !has(outside)) throw new Error('The trim tool does not cross this surface.');
      const at = f.at ?? f.target.p;
      const v = k.makeVertex(at);
      const dist = (s: Shape3D) => k.measureDistanceBetween(v, s);
      const picked = dist(inside) <= dist(outside) ? inside : outside;
      const keep = f.mode === 'keep' ? picked : picked === inside ? outside : inside;
      replaceSurfs(ctx, [hit.surf], [{ id: f.id, shape: keep }]);
      return;
    }
    case 'surfaceKnit': {
      const idx: number[] = [];
      for (const sig of f.surfaces) {
        const hit = findFace(ctx, sig, 'surface');
        if (hit && hit.surf >= 0 && !idx.includes(hit.surf)) idx.push(hit.surf);
      }
      if (!idx.length) throw new Error('Pick the surfaces to knit together.');
      const faces = idx.flatMap((i) => facesOf(ctx.surfs![i].shape));
      const sewn = sew(faces.map((x) => x.wrapped));
      if (!f.solid && idx.length > 1 && !(sewn instanceof k.Shell)) throw new Error('These surfaces do not touch along their edges, so they cannot be knit.');
      if (f.solid) {
        let solid: Shape3D | null = null;
        try {
          if (sewn instanceof k.Shell && new oc.BRepCheck_Analyzer(sewn.wrapped, true, false).IsValid() && sewn.wrapped.Closed()) solid = k.makeSolid([sewn]);
        } catch {
          solid = null;
        }
        if (!solid || !(Math.abs(k.measureVolume(solid)) > 1e-9)) throw new Error('The surfaces do not close up into a watertight shape, so no solid can be made. Clear Create solid, or add the missing surfaces.');
        if (k.measureVolume(solid) < 0) solid = k.cast(solid.wrapped.Reversed()) as Shape3D;
        replaceSurfs(ctx, idx, []);
        fuseInto(ctx, solid);
        return;
      }
      replaceSurfs(ctx, idx, [{ id: f.id, shape: sewn }]);
      return;
    }
    case 'thicken': {
      if (!f.surface) throw new Error('Pick the surface to thicken.');
      if (!(f.thickness > 0)) throw new Error('The thickness must be more than zero.');
      const hit = findFace(ctx, f.surface, 'surface');
      if (!hit || hit.surf < 0) throw new Error('Pick a surface to thicken.');
      const sheet = ctx.surfs![hit.surf].shape;
      const one = (d: number): Shape3D => thickenSheet(sheet, d);
      let solid: Shape3D;
      try {
        solid = f.side === 'both' ? one(f.thickness).fuse(one(-f.thickness)) : one(f.side === 'one' ? f.thickness : -f.thickness);
      } catch {
        throw new Error('This surface cannot be thickened that much. Try a smaller thickness or the other side.');
      }
      replaceSurfs(ctx, [hit.surf], []);
      fuseInto(ctx, solid);
      return;
    }
    default:
      return;
  }
}

export function buildMoreFeature(ctx: Ctx, f: MoreFeature): void {
  switch (f.type) {
    case 'draft': {
      if (!ctx.body) throw new Error('There is nothing to draft yet.');
      if (!f.neutral) throw new Error('Pick the neutral plane: the flat face or plane the draft pivots on.');
      if (!(Math.abs(f.angle) > 0)) throw new Error('The draft angle must be more than zero.');
      const frame = planeFrame(ctx, f.neutral);
      const faces: Face[] = [];
      const topo = topoOf(ctx.body);
      for (const sig of f.faces) {
        const i = bestMatch(topo.faces, (x) => faceScore(sig, x.sig));
        if (i >= 0 && !faces.includes(ctx.body.faces[i])) faces.push(ctx.body.faces[i]);
      }
      if (!faces.length) throw new Error('Pick the faces to draft.');
      ctx.body = draftSolid(ctx.body, frame.o, frame.n, f.reverse ? -f.angle : f.angle, faces);
      return;
    }
    case 'rib':
      buildRib(ctx, f);
      return;
    case 'dome':
      buildDome(ctx, f);
      return;
    default:
      buildSurface(ctx, f);
  }
}

/** How far a through-all style tool must reach; re-exported for callers that only have this module. */
export { throughDepth };

// ---------------------------------------------------------------- what is shown

/** The solid's faces, edges and mesh with the surface bodies added after them. */
export function mergeTopo(base: Topo | null, surfs: SurfBody[]): { topo: Topo; surfFaceStart: number } | null {
  const parts = [...(base ? [base] : []), ...surfs.map((s) => topoOf(s.shape))];
  if (!parts.length) return null;
  const surfFaceStart = base ? base.faces.length : 0;
  if (parts.length === 1) return { topo: base ? parts[0] : { ...parts[0], volume: 0 }, surfFaceStart };
  const nPos = parts.reduce((n, p) => n + p.positions.length, 0);
  const nIdx = parts.reduce((n, p) => n + p.indices.length, 0);
  const positions = new Float32Array(nPos);
  const normals = new Float32Array(nPos);
  const indices = new Uint32Array(nIdx);
  const triFace = new Uint32Array(nIdx / 3);
  const topo: Topo = { faces: [], edges: [], vertices: [], positions, normals, indices, triFace, bbox: { min: [...parts[0].bbox.min] as Vec3, max: [...parts[0].bbox.max] as Vec3 }, volume: base?.volume ?? 0 };
  let p0 = 0;
  let i0 = 0;
  for (const p of parts) {
    positions.set(p.positions, p0);
    normals.set(p.normals, p0);
    const vOff = p0 / 3;
    for (let i = 0; i < p.indices.length; i++) indices[i0 + i] = p.indices[i] + vOff;
    const fOff = topo.faces.length;
    for (let i = 0; i < p.triFace.length; i++) triFace[i0 / 3 + i] = p.triFace[i] + fOff;
    for (const f of p.faces) topo.faces.push({ ...f, start: f.start + i0 });
    topo.edges.push(...p.edges);
    for (const v of p.vertices) if (!topo.vertices.some((x) => len(sub(x, v)) < 1e-6)) topo.vertices.push(v);
    for (let a = 0; a < 3; a++) {
      topo.bbox.min[a] = Math.min(topo.bbox.min[a], p.bbox.min[a]);
      topo.bbox.max[a] = Math.max(topo.bbox.max[a], p.bbox.max[a]);
    }
    p0 += p.positions.length;
    i0 += p.indices.length;
  }
  return { topo, surfFaceStart };
}
