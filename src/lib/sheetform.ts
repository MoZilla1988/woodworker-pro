// Forming tools: louvers, lances, dimples, extruded flanges and ribs, the
// shapes a punch presses into sheet metal (SolidWorks keeps them in the
// Design Library under "forming tools"). A tool is placed at sketch points on
// a face and pushes the metal out of the other side; Flip Tool pushes it the
// other way. The flat pattern keeps the sheet whole and marks where each tool
// lands.

import type { Shape3D } from 'replicad';
import type { FormToolKind, Frame, Id } from './doc';
import { kernel } from './kernel';
import { cross, normalize, type Vec3 } from './quat';
import { fDir, findPanelByFace, fInverse, fLocal, panelFrames, place, type SmForm, type SmState } from './sheetmetal';

export interface FormSize {
  /** Along the tool. */
  length: number;
  /** Across the tool. */
  width: number;
  /** How far the metal is pushed out. */
  height: number;
  /** Round tools. */
  diameter: number;
}

export const FORM_TOOLS: { kind: FormToolKind; label: string; folder: string; round: boolean; size: FormSize; tip: string }[] = [
  { kind: 'louver', label: 'louver', folder: 'louvers', round: false, size: { length: 40, width: 10, height: 5, diameter: 0 }, tip: 'A slot with a raised hood over it, for airflow.' },
  { kind: 'lance', label: 'bridge lance', folder: 'lances', round: false, size: { length: 25, width: 8, height: 4, diameter: 0 }, tip: 'A strip cut on both sides and pushed up into a bridge.' },
  { kind: 'dimple', label: 'dimple', folder: 'embosses', round: true, size: { length: 0, width: 0, height: 3, diameter: 12 }, tip: 'A round bump.' },
  { kind: 'counterSink', label: 'counter sink emboss', folder: 'embosses', round: true, size: { length: 0, width: 0, height: 2.5, diameter: 14 }, tip: 'A round dimple with a hole in the middle for a flat-head screw.' },
  { kind: 'extrudedFlange', label: 'round flange', folder: 'extruded flanges', round: true, size: { length: 0, width: 0, height: 5, diameter: 10 }, tip: 'A hole with a collar pulled up around it.' },
  { kind: 'rib', label: 'single rib', folder: 'ribs', round: false, size: { length: 40, width: 8, height: 3, diameter: 0 }, tip: 'A long raised bead that stiffens the sheet.' },
];

export const formToolInfo = (kind: FormToolKind) => FORM_TOOLS.find((t) => t.kind === kind) ?? FORM_TOOLS[0];

type V2 = [number, number];

/** A prism along x (profile in y, z) or along y (profile in x, z). */
function prism(axis: 'x' | 'y', profile: V2[], from: number, to: number): Shape3D {
  const k = kernel();
  if (axis === 'x') {
    const face = k.makePolygon(profile.map(([y, z]) => [from, y, z] as Vec3));
    return k.basicFaceExtrusion(face, new k.Vector([to - from, 0, 0])) as Shape3D;
  }
  // Seen along -y so the polygon winds the usual way; the direction of pull does not matter for a solid.
  const face = k.makePolygon(profile.map(([x, z]) => [x, from, z] as Vec3));
  return k.basicFaceExtrusion(face, new k.Vector([0, to - from, 0])) as Shape3D;
}

const ring = (r: number, n = 32): V2[] => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n)] as V2);
const rect = (x0: number, y0: number, x1: number, y1: number): V2[] => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
];

/**
 * One tool in its own coordinates: the sheet lies from z = -t to z = 0 and
 * the tool pushes the metal up (+z). `add` is the formed metal, `remove` the
 * flat sheet it replaces.
 */
export function formShape(kind: FormToolKind, size: FormSize, t: number): { add: Shape3D; remove: Shape3D; outline: V2[] } {
  const k = kernel();
  const H = size.height;
  if (!(H > 0)) throw new Error('The height of the form must be more than zero.');
  const box = (x0: number, y0: number, x1: number, y1: number, z0: number, z1: number) => k.makeBox([x0, y0, z0], [x1, y1, z1]) as Shape3D;
  // A skin as thick as the sheet under the top of a bump: the bump, less the same bump pushed down by the thickness.
  const skin = (bump: Shape3D, base: Shape3D): Shape3D => {
    const whole = bump.fuse(base);
    return whole.cut((whole.clone() as Shape3D).translate([0, 0, -t]) as Shape3D);
  };
  if (kind === 'dimple' || kind === 'counterSink' || kind === 'extrudedFlange') {
    const r = size.diameter / 2;
    if (!(r > 0)) throw new Error('The diameter must be more than zero.');
    const cyl = (rad: number, z0: number, z1: number) => k.makeCylinder(rad, z1 - z0, [0, 0, z0], [0, 0, 1]) as Shape3D;
    if (kind === 'extrudedFlange') {
      const add = cyl(r + t, -t, H).cut(cyl(r, -t - 1, H + 1));
      return { add, remove: cyl(r + t, -t - 1, 1), outline: ring(r + t) };
    }
    const slope = Math.min(H, r * 0.6);
    const top = r - slope;
    const cone = k.revolution(k.makePolygon([[0, 0, 0], [r, 0, 0], [top, 0, H], [0, 0, H]] as Vec3[]), [0, 0, 0], [0, 0, 1], 360) as Shape3D;
    let add = skin(cone, cyl(r, -t, 0));
    if (kind === 'counterSink') add = add.cut(cyl(Math.max(top * 0.6, 0.5), -t - 1, H + 1));
    return { add, remove: cyl(r, -t - 1, 1), outline: ring(r) };
  }
  const L = size.length;
  const W = size.width;
  if (!(L > 0 && W > 0)) throw new Error('The length and width of the form must be more than zero.');
  const run = Math.min(H, L / 4);
  // Seen from the side: rising at both ends.
  const side: V2[] = [
    [-L / 2, 0],
    [L / 2, 0],
    [L / 2 - run, H],
    [-L / 2 + run, H],
  ];
  const base = box(-L / 2, kind === 'louver' ? 0 : -W / 2, L / 2, kind === 'louver' ? W : W / 2, -t, 0);
  const remove = box(-L / 2, kind === 'louver' ? 0 : -W / 2, L / 2, kind === 'louver' ? W : W / 2, -t - 1, 1);
  if (kind === 'louver') {
    // Open along the edge at y = 0, sloping back down to the sheet at y = W.
    const hood = prism('x', [[0, 0], [W, 0], [0, H]], -L / 2, L / 2).intersect(prism('y', side, 0, W));
    return { add: skin(hood, base), remove, outline: rect(-L / 2, 0, L / 2, W) };
  }
  if (kind === 'lance') {
    // A bridge: cut along both long sides, joined to the sheet at both ends.
    return { add: skin(prism('y', side, -W / 2, W / 2), base), remove, outline: rect(-L / 2, -W / 2, L / 2, W / 2) };
  }
  // Rib: closed all round.
  const runW = Math.min(H, W / 2.5);
  const across: V2[] = [
    [-W / 2, 0],
    [W / 2, 0],
    [W / 2 - runW, H],
    [-W / 2 + runW, H],
  ];
  const bead = prism('y', side, -W / 2, W / 2).intersect(prism('x', across, -L / 2, L / 2));
  return { add: skin(bead, base), remove, outline: rect(-L / 2, -W / 2, L / 2, W / 2) };
}

export interface FormSpec {
  kind: FormToolKind;
  size: FormSize;
  /** Turn of the tool about the face normal, degrees. */
  rotation: number;
  /** Push toward the face it was placed on instead of away from it. */
  flip: boolean;
  /** Where: points on a flat face of the sheet, with that face's sketch frame. */
  frame: Frame;
  points: Vec3[];
  label: string;
  id: Id;
}

/** Press a forming tool into the sheet at each point. */
export function addForms(st0: SmState, spec: FormSpec): SmState {
  let st = st0;
  const t = st.params.thickness;
  const frames = panelFrames(st, 'display');
  if (!spec.points.length) throw new Error('Click on a flat face of the sheet to place the forming tool.');
  const shape = formShape(spec.kind, spec.size, t);
  const a = (spec.rotation * Math.PI) / 180;
  const dirWorld: Vec3 = [
    spec.frame.x[0] * Math.cos(a) + spec.frame.y[0] * Math.sin(a),
    spec.frame.x[1] * Math.cos(a) + spec.frame.y[1] * Math.sin(a),
    spec.frame.x[2] * Math.cos(a) + spec.frame.y[2] * Math.sin(a),
  ];
  for (const p of spec.points) {
    const pid = findPanelByFace(st, frames, p, spec.frame.n);
    if (!pid) throw new Error('A forming tool point is not on a flat face of the sheet.');
    const pf = frames[pid];
    const l = fLocal(pf, p);
    const onTop = l[2] > t / 2;
    // The tool pushes away from the face it is placed on, out of the far side.
    const outTop = onTop === spec.flip;
    const d = fDir(fInverse({ ...pf, o: [0, 0, 0] }), dirWorld);
    const x = normalize([d[0], d[1], 0]);
    const n: Vec3 = [0, 0, outTop ? 1 : -1];
    const tool: Frame = { o: [l[0], l[1], outTop ? t : 0], x, y: cross(n, x), n };
    const at = (q: [number, number]): [number, number] => [tool.o[0] + tool.x[0] * q[0] + tool.y[0] * q[1], tool.o[1] + tool.x[1] * q[0] + tool.y[1] * q[1]];
    const form: SmForm = { add: place(shape.add, tool), remove: place(shape.remove, tool), outline: shape.outline.map(at), centre: [l[0], l[1]], label: spec.label };
    st = { ...st, panels: st.panels.map((q) => (q.id === pid ? { ...q, forms: [...(q.forms ?? []), form] } : q)) };
  }
  return st;
}
