// Builds the weldment features of a part (Structural Member, Trim/Extend,
// End Cap, Gusset) into solids. Every member and plate stays its own body, as
// in SolidWorks, so the joints show and the cut list can count the pieces.

import type { Shape3D } from 'replicad';
import { regionFace, sketchOf, type Ctx } from './build';
import type { Frame, Id } from './doc';
import { frameFor, to2, to3 } from './frames';
import { kernel } from './kernel';
import { add, dot, scale, sub, type Vec3 } from './quat';
import { offsetLoop } from './sketch/offset';
import { loopPoints, type Loop, type P2, type Region } from './sketch/profiles';
import {
  endPlane,
  gussetGeom,
  layoutMembers,
  memberSize,
  miterMembers,
  profileDescription,
  profileShape,
  trimToMember,
  trimToPlane,
  type CutPlane,
  type EndCapFeature,
  type GussetFeature,
  type MemberGeom,
  type PathSeg,
  type ProfileShape,
  type StructuralMemberFeature,
  type TrimExtendFeature,
  type WeldFeature,
  type WeldPiece,
  type WeldProfile,
} from './weldment';

export interface WeldItem {
  /** "featureId:sketchId/lineId" for members; "featureId:n" for plates. */
  key: string;
  featureId: Id;
  kind: 'member' | 'plate';
  solid: Shape3D;
  // members
  geom?: MemberGeom;
  profile?: WeldProfile;
  shape?: ProfileShape;
  // plates
  plate?: { label: string; length: number; width: number; thickness: number };
}

export interface WeldState {
  /** Whatever solid the part had before it became a weldment. */
  base: Shape3D | null;
  items: WeldItem[];
}

export type WeldMember = WeldItem & { geom: MemberGeom; profile: WeldProfile; shape: ProfileShape; outline: P2[] };

/** The structural members, with their outlines, for picking and trimming. */
export const weldMembers = (st: WeldState | undefined): WeldMember[] => (st?.items ?? []).filter((i): i is WeldItem & { geom: MemberGeom; profile: WeldProfile; shape: ProfileShape } => i.kind === 'member' && !!i.geom && !!i.shape && !!i.profile).map((i) => ({ ...i, outline: i.shape.outline }));

/** Put the bodies together, then redo anything else done to the part since (cuts, holes, fillets). */
export function weldRefresh(ctx: Ctx): void {
  if (!ctx.weld) return;
  const k = kernel();
  const solids = [...(ctx.weld.base ? [ctx.weld.base] : []), ...ctx.weld.items.map((i) => i.solid)];
  // Making a compound uses up the shapes it is given, so it gets copies.
  let body: Shape3D | null = solids.length === 0 ? null : solids.length === 1 ? solids[0] : (k.makeCompound(solids.map((s) => s.clone())) as Shape3D);
  for (const op of ctx.weldPost ?? []) {
    if (!body) break;
    try {
      body = op(body);
    } catch {
      // a later change made this one impossible: leave it out
    }
  }
  ctx.body = body;
}

function weldState(ctx: Ctx): WeldState {
  ctx.weld ??= { base: ctx.body, items: [] };
  return ctx.weld;
}

const rect = (cx: number, cy: number, s: number): Region => {
  const p: P2[] = [
    [cx - s, cy - s],
    [cx + s, cy - s],
    [cx + s, cy + s],
    [cx - s, cy + s],
  ];
  return { outer: { closed: true, segs: p.map((a, i) => ({ type: 'line', a, b: p[(i + 1) % 4], id: `hs${i}` })) }, holes: [] };
};

/** A big block covering everything on the removed side of a cut. */
function halfSpace(pl: CutPlane, big: number): Shape3D {
  const k = kernel();
  const frame = frameFor(pl.p, pl.n);
  const [cx, cy] = to2(frame, pl.p);
  return k.basicFaceExtrusion(regionFace(frame, rect(cx, cy, big)), new k.Vector(scale(frame.n, big)));
}

const isSquare = (pl: CutPlane, u: Vec3) => Math.abs(dot(pl.n, u)) > 1 - 1e-9;

/** The profile pulled along the member's line and cut off at its ends. */
export function memberSolid(m: MemberGeom, region: Region, outline: P2[]): Shape3D {
  const k = kernel();
  const size = memberSize(m, outline);
  const cuts: CutPlane[] = [];
  const bound = (end: 0 | 1): number => {
    const planes = m.ends[end];
    if (!planes.length) return end === 0 ? 0 : dot(sub(m.b, m.a), m.u);
    if (planes.length === 1 && isSquare(planes[0], m.u)) return dot(sub(planes[0].p, m.a), m.u);
    cuts.push(...planes);
    return end === 0 ? size.t0 - 1 : size.t1 + 1;
  };
  const t0 = bound(0);
  const t1 = bound(1);
  if (!(t1 - t0 > 1e-6)) throw new Error('A member would be trimmed away to nothing.');
  const frame: Frame = { o: add(m.a, scale(m.u, t0)), x: m.x, y: m.y, n: m.u };
  let solid: Shape3D = k.basicFaceExtrusion(regionFace(frame, region), new k.Vector(scale(m.u, t1 - t0)));
  const r = Math.max(...outline.map((q) => Math.hypot(q[0], q[1])));
  const big = (t1 - t0) * 2 + r * 8 + 100;
  for (const pl of cuts) solid = solid.cut(halfSpace(pl, big));
  if (solid.isNull) throw new Error('A member would be trimmed away to nothing.');
  return solid;
}

function rebuilt(item: WeldMember, geom: MemberGeom): WeldItem {
  const { outline: _o, ...rest } = item;
  void _o;
  return { ...rest, geom, solid: memberSolid(geom, item.shape.region, item.shape.outline) };
}

function structuralMember(ctx: Ctx, f: StructuralMemberFeature): void {
  const st = weldState(ctx);
  const segs: PathSeg[] = [];
  const skip = new Set(f.exclude ?? []);
  for (const sid of f.sketchIds) {
    const { frame, sketch } = sketchOf(ctx, sid);
    for (const e of sketch.entities) {
      if (e.type !== 'line' || e.construction || e.refOnly) continue;
      const key = `${sid}/${e.id}`;
      if (skip.has(key)) continue;
      const pa = sketch.points.find((p) => p.id === e.a);
      const pb = sketch.points.find((p) => p.id === e.b);
      if (!pa || !pb) continue;
      segs.push({ key, a: to3(frame, pa.x, pa.y), b: to3(frame, pb.x, pb.y), n: frame.n });
    }
  }
  if (!segs.length) throw new Error('Pick a sketch with straight lines for the members to follow.');
  const shape = profileShape(f.profile, f.anchor, f.mirror);
  const geoms = layoutMembers(segs, { outline: shape.outline, corner: f.corner, gap: f.gap, angle: f.angle });
  const items: WeldItem[] = geoms.map((geom) => ({ key: `${f.id}:${geom.key}`, featureId: f.id, kind: 'member', geom, profile: f.profile, shape, solid: memberSolid(geom, shape.region, shape.outline) }));
  ctx.weld = { ...st, items: [...st.items.filter((i) => i.featureId !== f.id), ...items] };
}

function trimExtend(ctx: Ctx, f: TrimExtendFeature): void {
  const st = weldState(ctx);
  const members = weldMembers(st);
  const find = (key: string): WeldMember => {
    const m = members.find((x) => x.key === key);
    if (!m) throw new Error('A member this trim used is gone.');
    return m;
  };
  if (!f.bodies.length) throw new Error('Pick the members to trim.');
  if (!f.boundary) throw new Error('Pick what to trim to: another member, or a flat face.');
  const changed = new Map<string, MemberGeom>();
  const cur = (m: WeldMember): MemberGeom => changed.get(m.key) ?? m.geom;
  if (f.boundary.t === 'face') {
    const { p, n } = f.boundary.sig;
    if (f.boundary.sig.kind !== 'plane') throw new Error('The trimming boundary must be a flat face.');
    for (const key of f.bodies) {
      const R = find(key);
      changed.set(key, trimToPlane(cur(R), p, n, f.gap));
    }
  } else {
    const T = find(f.boundary.key);
    for (const key of f.bodies) {
      if (key === T.key) continue;
      const R = find(key);
      if (f.corner === 'miter') {
        const [r2, t2] = miterMembers(cur(R), cur(T), f.gap);
        changed.set(R.key, r2);
        changed.set(T.key, t2);
      } else if (f.corner === 'butt2') changed.set(T.key, trimToMember(cur(T), cur(R), R.outline, f.gap));
      else changed.set(R.key, trimToMember(cur(R), cur(T), T.outline, f.gap));
    }
  }
  ctx.weld = {
    ...st,
    items: st.items.map((i) => {
      const g = changed.get(i.key);
      const m = g ? members.find((x) => x.key === i.key) : undefined;
      return g && m ? rebuilt(m, g) : i;
    }),
  };
}

const boxOf = (pts: P2[]): [number, number] => {
  const xs = pts.map((q) => q[0]);
  const ys = pts.map((q) => q[1]);
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
};

function endCap(ctx: Ctx, f: EndCapFeature): void {
  const st = weldState(ctx);
  const members = weldMembers(st);
  if (!f.ends.length) throw new Error('Click the open end of a member to cap it.');
  if (!(f.thickness > 0)) throw new Error('The end cap needs a thickness.');
  const changed = new Map<string, MemberGeom>();
  const plates: WeldItem[] = [];
  f.ends.forEach((e, i) => {
    const m = members.find((x) => x.key === e.key);
    if (!m) throw new Error('A member this end cap was on is gone.');
    const geom = changed.get(m.key) ?? m.geom;
    const pl = endPlane(geom, e.end);
    let loop: Loop;
    let pOut: Vec3;
    if (f.direction === 'internal') {
      const hole = m.shape.region.holes[0];
      if (!hole) throw new Error('An internal end cap needs a hollow member (a tube or pipe).');
      loop = hole;
      pOut = sub(pl.p, scale(pl.n, Math.max(0, f.inset)));
    } else {
      loop = (f.inset > 1e-6 ? offsetLoop(m.shape.region.outer, f.inset) : null) ?? m.shape.region.outer;
      pOut = f.direction === 'outward' ? add(pl.p, scale(pl.n, f.thickness)) : pl.p;
      if (f.direction === 'inward') {
        // The member gets shorter by the plate, so the overall length stays the same.
        const moved: CutPlane = { p: sub(pl.p, scale(pl.n, f.thickness)), n: pl.n };
        const ends: [CutPlane[], CutPlane[]] = e.end === 0 ? [[moved, ...geom.ends[0].slice(1)], geom.ends[1]] : [geom.ends[0], [moved, ...geom.ends[1].slice(1)]];
        changed.set(m.key, { ...geom, ends });
      }
    }
    const pIn = sub(pOut, scale(pl.n, f.thickness));
    const inner: CutPlane = { p: pIn, n: scale(pl.n, -1) };
    const outer: CutPlane = { p: pOut, n: pl.n };
    const slab: MemberGeom = { ...geom, ends: dot(geom.u, pl.n) > 0 ? [[inner], [outer]] : [[outer], [inner]] };
    const pts = loopPoints(loop);
    const [w, h] = boxOf(pts);
    plates.push({
      key: `${f.id}:${i}`,
      featureId: f.id,
      kind: 'plate',
      solid: memberSolid(slab, { outer: loop, holes: [] }, pts),
      plate: { label: 'END CAP PLATE', length: Math.max(w, h), width: Math.min(w, h), thickness: f.thickness },
    });
  });
  ctx.weld = {
    ...st,
    items: [
      ...st.items
        .filter((i) => i.featureId !== f.id)
        .map((i) => {
          const g = changed.get(i.key);
          const m = g ? members.find((x) => x.key === i.key) : undefined;
          return g && m ? rebuilt(m, g) : i;
        }),
      ...plates,
    ],
  };
}

function gusset(ctx: Ctx, f: GussetFeature): void {
  const st = weldState(ctx);
  const k = kernel();
  if (!(f.thickness > 0) || !(f.d1 > 0) || !(f.d2 > 0)) throw new Error('The gusset needs its two side lengths and a thickness.');
  const g = gussetGeom(f);
  const frame: Frame = { o: sub(g.o, scale(g.n, f.thickness / 2)), x: g.a1, y: g.a2, n: g.n };
  const outer: Loop = { closed: true, segs: g.pts.map((a, i) => ({ type: 'line', a, b: g.pts[(i + 1) % g.pts.length], id: `g${i}` })) };
  const solid = k.basicFaceExtrusion(regionFace(frame, { outer, holes: [] }), new k.Vector(scale(g.n, f.thickness)));
  const item: WeldItem = { key: `${f.id}:0`, featureId: f.id, kind: 'plate', solid, plate: { label: 'GUSSET PLATE', length: Math.max(f.d1, f.d2), width: Math.min(f.d1, f.d2), thickness: f.thickness } };
  ctx.weld = { ...st, items: [...st.items.filter((i) => i.featureId !== f.id), item] };
}

export function buildWeldFeature(ctx: Ctx, f: WeldFeature): void {
  switch (f.type) {
    case 'weldment':
      weldState(ctx);
      return;
    case 'structuralMember':
      structuralMember(ctx, f);
      break;
    case 'trimExtend':
      trimExtend(ctx, f);
      break;
    case 'endCap':
      endCap(ctx, f);
      break;
    case 'gusset':
      gusset(ctx, f);
      break;
  }
  weldRefresh(ctx);
}

/** Every piece of the weldment with its size, for the cut list. */
export function weldPieces(st: WeldState | undefined, fmt?: (mm: number) => string): WeldPiece[] {
  const out: WeldPiece[] = [];
  for (const i of st?.items ?? []) {
    if (i.kind === 'member' && i.geom && i.shape && i.profile) {
      const s = memberSize(i.geom, i.shape.outline);
      const [w, h] = [i.shape.box[2] - i.shape.box[0], i.shape.box[3] - i.shape.box[1]];
      out.push({ kind: 'member', description: profileDescription(i.profile, fmt), length: s.length, width: Math.max(w, h), thickness: Math.min(w, h), angle1: s.angle1, angle2: s.angle2 });
    } else if (i.plate) out.push({ kind: 'plate', description: i.plate.label, length: i.plate.length, width: i.plate.width, thickness: i.plate.thickness });
  }
  return out;
}
