// Turns a joint feature's stored solids (boxes, dowel holes, tails ...) into
// kernel shapes for the part rebuild.

import type { Edge, Shape3D } from 'replicad';
import type { JointFeature } from './doc';
import type { JointSolid } from './joinery';
import { kernel } from './kernel';
import { add, scale, type Vec3 } from './quat';

function solidShape(s: JointSolid): Shape3D {
  const k = kernel();
  if (s.t === 'brep') return k.deserializeShape(s.brep) as Shape3D;
  if (s.t === 'cyl') return k.makeCylinder(s.r, s.h, s.o, s.d) as Shape3D;
  const pts: Vec3[] = s.pts.map(([x, y]) => add(add(s.o, scale(s.x, x)), scale(s.y, y)));
  const edges: Edge[] = pts.map((p, i) => k.makeLine(p, pts[(i + 1) % pts.length]));
  const face = k.makeFace(k.assembleWire(edges));
  return k.basicFaceExtrusion(face, new k.Vector(scale(s.z, s.h))) as Shape3D;
}

/** The shapes a joint feature adds to and cuts from its part. */
export function jointTools(f: JointFeature): { shape: Shape3D; op: 'boss' | 'cut' }[] {
  return f.solids.map((s) => ({ shape: solidShape(s), op: s.op === 'add' ? 'boss' : 'cut' }));
}
