// Builds the solids of a room's Walls feature: a floor slab, one body per
// wall with its door and window openings cut out, and the baseboards. The
// bodies stay separate (a multibody part), so each wall can be hidden on its
// own when it is between the camera and the room.

import type { Shape3D } from 'replicad';
import { sketchOf, type Ctx } from './build';
import type { Frame } from './doc';
import { to3 } from './frames';
import { kernel } from './kernel';
import { scale } from './quat';
import { baseboardQuads, curvedCount, floorOutlines, FLOOR_THICKNESS, openingProblem, openingRect, planLines, roomWalls, type P2, type RoomWallsFeature } from './room';

/** A flat outline on the floor plan pulled up into a solid from height `y0` to `y1`. */
function prism(frame: Frame, outline: P2[], y0: number, y1: number): Shape3D {
  const k = kernel();
  const up = (p: P2, y: number) => {
    const q = to3(frame, p[0], p[1]);
    return [q[0] + frame.n[0] * y, q[1] + frame.n[1] * y, q[2] + frame.n[2] * y] as [number, number, number];
  };
  const face = k.makePolygon(outline.map((p) => up(p, y0)));
  return k.basicFaceExtrusion(face, new k.Vector(scale(frame.n, y1 - y0))) as Shape3D;
}

export function buildRoomFeature(ctx: Ctx, f: RoomWallsFeature): void {
  const k = kernel();
  const { frame, sketch } = sketchOf(ctx, f.sketchId);
  const lines = planLines(sketch);
  if (!lines.length) throw new Error('The floor plan has no lines yet. Edit Floor Plan and draw the walls as lines.');
  if (!(f.height > 0) || !(f.thickness > 0)) throw new Error('The wall height and thickness must be more than zero.');
  const walls = roomWalls(lines, f.thickness, f.flip);
  const bodies: Shape3D[] = [];
  if (f.floor) for (const outline of floorOutlines(lines)) bodies.push(prism(frame, outline, -FLOOR_THICKNESS, 0));
  const problems: string[] = [];
  const good = f.openings.filter((o) => {
    const p = openingProblem(o, walls, f.height);
    if (p) problems.push(p);
    return !p;
  });
  const bb = f.baseboard && f.baseboard.height > 0 && f.baseboard.thickness > 0 ? f.baseboard : null;
  const pad = 1 + (bb?.thickness ?? 0);
  for (const w of walls) {
    let solid = prism(frame, w.quad, 0, f.height);
    for (const o of good) if (o.wall === w.id) solid = solid.cut(prism(frame, openingRect(w, o, pad), o.sill, Math.min(o.sill + o.height, f.height + 1)));
    bodies.push(solid);
  }
  if (bb)
    for (const q of baseboardQuads(walls, bb.thickness)) {
      let solid = prism(frame, q.quad, 0, Math.min(bb.height, f.height));
      for (const o of good) if (o.wall === q.wall.id && o.sill < bb.height) solid = solid.cut(prism(frame, openingRect(q.wall, o, pad), o.sill - 1, o.sill + o.height));
      bodies.push(solid);
    }
  ctx.body = bodies.length === 1 ? bodies[0] : (k.makeCompound(bodies) as Shape3D);
  const curved = curvedCount(sketch);
  if (curved) problems.push(`${curved} curved line${curved > 1 ? 's' : ''} in the floor plan ${curved > 1 ? 'were' : 'was'} left out: walls follow straight lines only.`);
  // The room is still built; the note shows on the feature in the tree.
  if (problems.length) ctx.errors[f.id] = problems.join(' ');
}
