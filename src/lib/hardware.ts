// A small hardware library (the Toolbox): ready-made parts that go in the
// bill of materials but never in the cut list. Sizes are configurations.

import { newId, newPart, type Config, type Feature, type PartDoc, type Project, type SketchFeature } from './doc';
import { addCircle, addDim, addRectangle, emptySketch, ORIGIN } from './sketch/edit';

export interface HardwareItem {
  key: string;
  name: string;
  description: string;
  make: (project: Project) => PartDoc;
}

const O = { x: 0, y: 0, id: ORIGIN };

function circleSketch(name: string, plane: SketchFeature['plane'], diameter: number): SketchFeature {
  let sk = emptySketch(newId('f'), name, plane);
  let id: string;
  [sk, id] = addCircle(sk, O, diameter / 2);
  [sk] = addDim(sk, 'diameter', [id], diameter);
  return sk;
}

const boss = (name: string, sketchId: string, depth: number, extra: Partial<Extract<Feature, { type: 'extrude' }>> = {}): Feature => ({ type: 'extrude', id: newId('f'), name, op: 'boss', sketchId, end: 'blind', depth, ...extra });

function finish(project: Project, name: string, description: string, features: Feature[], sizes: { name: string; dims: Record<string, number> }[] = []): PartDoc {
  const base = newPart(project, name);
  const configs: Config[] = sizes.length ? sizes.map((s, i) => ({ id: i === 0 ? base.configs[0].id : newId('c'), name: s.name, dims: i === 0 ? {} : s.dims, suppressed: {} })) : base.configs;
  return { ...base, features, hardware: true, description, material: 'Steel', configs, activeConfig: configs[0].id };
}

function dowel(project: Project): PartDoc {
  const sk = circleSketch('Sketch1', { kind: 'std', which: 'top' }, 8);
  const sizes = [
    [8, 40],
    [6, 30],
    [10, 50],
  ].map(([d, l]) => ({ name: `${d} x ${l} mm`, dims: { 'D1@Sketch1': d, 'D1@Boss-Extrude1': l } }));
  return { ...finish(project, 'Dowel pin', 'Fluted wood dowel', [sk, boss('Boss-Extrude1', sk.id, 40)], sizes), material: 'Hard Maple' };
}

function screw(project: Project): PartDoc {
  const head = circleSketch('Sketch1', { kind: 'std', which: 'top' }, 8);
  const shank = circleSketch('Sketch2', { kind: 'std', which: 'top' }, 4);
  const sizes = [
    ['#8 x 1-1/4"', 4.2, 32],
    ['#8 x 2"', 4.2, 51],
    ['#6 x 3/4"', 3.5, 19],
    ['#10 x 2-1/2"', 4.8, 64],
  ].map(([name, d, l]) => ({ name: name as string, dims: { 'D1@Sketch2': d as number, 'D1@Boss-Extrude2': l as number, 'D1@Sketch1': (d as number) * 2 } }));
  // The head sits above the surface plane; the shank goes down into the wood.
  return finish(project, 'Wood screw', 'Flat head wood screw', [head, boss('Boss-Extrude1', head.id, 3), shank, boss('Boss-Extrude2', shank.id, 32, { flip: true })], sizes);
}

function shelfPin(project: Project): PartDoc {
  const pin = circleSketch('Sketch1', { kind: 'std', which: 'top' }, 5);
  const collar = circleSketch('Sketch2', { kind: 'std', which: 'top' }, 8);
  const sizes = [
    ['5 mm', 5],
    ['1/4"', 6.35],
  ].map(([name, d]) => ({ name: name as string, dims: { 'D1@Sketch1': d as number, 'D1@Sketch2': (d as number) + 3 } }));
  return finish(project, 'Shelf pin', 'Shelf support pin', [pin, boss('Boss-Extrude1', pin.id, 8, { flip: true }), collar, boss('Boss-Extrude2', collar.id, 8)], sizes);
}

function rectSketch(name: string, plane: SketchFeature['plane'], w: number, h: number): SketchFeature {
  let sk = emptySketch(newId('f'), name, plane);
  let ids: string[];
  [sk, ids] = addRectangle(sk, O, { x: w, y: h });
  [sk] = addDim(sk, 'distance', [ids[0]], w);
  [sk] = addDim(sk, 'distance', [ids[1]], h);
  return sk;
}

function hinge(project: Project): PartDoc {
  const leaf = rectSketch('Sketch1', { kind: 'std', which: 'front' }, 30, 64);
  const knuckle = circleSketch('Sketch2', { kind: 'std', which: 'top' }, 6);
  const sizes = [
    ['2-1/2"', 64, 30],
    ['3"', 76, 35],
    ['4"', 102, 45],
  ].map(([name, h, w]) => ({ name: name as string, dims: { 'D2@Sketch1': h as number, 'D1@Sketch1': w as number, 'D1@Boss-Extrude2': h as number } }));
  return { ...finish(project, 'Butt hinge', 'Butt hinge, one leaf with knuckle', [leaf, boss('Boss-Extrude1', leaf.id, 2), knuckle, boss('Boss-Extrude2', knuckle.id, 64)], sizes), material: 'Brass' };
}

function pull(project: Project): PartDoc {
  const post = rectSketch('Sketch1', { kind: 'std', which: 'top' }, 128, 10);
  const sizes = [
    ['96 mm', 96],
    ['128 mm', 128],
    ['160 mm', 160],
  ].map(([name, l]) => ({ name: name as string, dims: { 'D1@Sketch1': l as number } }));
  return finish(project, 'Bar pull', 'Bar handle for doors and drawers', [post, boss('Boss-Extrude1', post.id, 10)], [sizes[1], sizes[0], sizes[2]]);
}

function bracket(project: Project): PartDoc {
  let sk = emptySketch(newId('f'), 'Sketch1', { kind: 'std', which: 'front' });
  // An L drawn as an open outline, extruded as a thin feature (sheet-metal style).
  const pts = [
    { x: 40, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 40 },
  ];
  sk = {
    ...sk,
    points: [...sk.points, { id: 'p1', x: pts[0].x, y: pts[0].y }, { id: 'p3', x: pts[2].x, y: pts[2].y }],
    entities: [
      { id: 'l1', type: 'line', a: 'p1', b: ORIGIN },
      { id: 'l2', type: 'line', a: ORIGIN, b: 'p3' },
    ],
    relations: [
      { id: 'r1', type: 'horizontal', items: ['l1'] },
      { id: 'r2', type: 'vertical', items: ['l2'] },
    ],
  };
  [sk] = addDim(sk, 'distance', ['l1'], 40);
  [sk] = addDim(sk, 'distance', ['l2'], 40);
  return finish(project, 'Corner bracket', 'Steel corner bracket (thin feature)', [sk, { type: 'extrude', id: newId('f'), name: 'Extrude-Thin1', op: 'boss', sketchId: sk.id, end: 'midplane', depth: 20, thin: 2 }]);
}

export const HARDWARE: HardwareItem[] = [
  { key: 'screw', name: 'Wood screw', description: 'Flat head, four sizes', make: screw },
  { key: 'dowel', name: 'Dowel pin', description: '6, 8 and 10 mm', make: dowel },
  { key: 'shelfPin', name: 'Shelf pin', description: '5 mm and 1/4"', make: shelfPin },
  { key: 'hinge', name: 'Butt hinge', description: 'Three sizes', make: hinge },
  { key: 'pull', name: 'Bar pull', description: '96, 128 and 160 mm', make: pull },
  { key: 'bracket', name: 'Corner bracket', description: '40 x 40 x 20 mm', make: bracket },
];
