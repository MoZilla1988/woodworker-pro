// Joinery on real solids: joints add and cut the right material, follow the
// parts when they change, and show in the cut list.
import { beforeAll, describe, expect, it } from 'vitest';
import { solveAssembly, type GetBuilt } from './assembly';
import { bomRows, cutListCsv, partSize } from './bom';
import { buildPart, type BuiltPart } from './build';
import { newAssembly, newId, newPart, newProject, type AssemblyDoc, type Component, type PartDoc, type Project } from './doc';
import { projectView } from './drawingView';
import { interferences } from './interference';
import { baseBuilder, evalJoint, joineryNote, jointHardware, shouldSwap, syncJoints, type Joint, type JointKind, type JointParams } from './joinery';
import { addDim, addRectangle, emptySketch, ORIGIN } from './sketch/edit';
import { loadTestKernel } from './testKernel';

beforeAll(loadTestKernel, 60_000);

const cache = new WeakMap<PartDoc, Map<string, BuiltPart>>();
const getBuilt: GetBuilt = (part, cfg) => {
  let m = cache.get(part);
  if (!m) cache.set(part, (m = new Map()));
  const k = cfg ?? part.activeConfig;
  if (!m.has(k)) m.set(k, buildPart(part, { configId: k }));
  return m.get(k)!;
};
const getBase = baseBuilder(getBuilt);

/** A board: x by y on the front plane, z thick. */
function board(project: Project, name: string, x: number, y: number, z: number): PartDoc {
  const p = newPart(project, name);
  let sk = emptySketch(newId('f'), 'Sketch1', { kind: 'std', which: 'front' });
  let ids: string[];
  [sk, ids] = addRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x, y });
  [sk] = addDim(sk, 'distance', [ids[0]], x);
  [sk] = addDim(sk, 'distance', [ids[1]], y);
  return { ...p, features: [sk, { type: 'extrude', id: newId('f'), name: 'Boss-Extrude1', op: 'boss', sketchId: sk.id, end: 'blind', depth: z }] };
}

const comp = (id: string, part: PartDoc, pos: [number, number, number], fixed = false): Component => ({ id, ref: part.id, pos, quat: [0, 0, 0, 1], ...(fixed ? { fixed } : {}) });

/** A side panel (18 x 720 x 300) with a shelf (564 x 18 x 300) butting into its inner face at x = 18. */
function sideAndShelf(kind: JointKind, params: JointParams = {}, shelfPos: [number, number, number] = [18, 400, 0]) {
  const project = newProject();
  const side = board(project, 'Side', 18, 720, 300);
  const shelf = board(project, 'Shelf', 564, 18, 300);
  const asm = newAssembly(project, 'Cabinet');
  asm.components = [comp('c1', side, [0, 0, 0], true), comp('c2', shelf, shelfPos)];
  const joint: Joint = { id: 'j1', name: 'J1', kind, a: ['c2'], b: ['c1'], params };
  asm.joints = [joint];
  project.docs.push(side, shelf, asm);
  return { project, sideId: side.id, shelfId: shelf.id, asmId: asm.id };
}

const part = (p: Project, id: string) => p.docs.find((d) => d.id === id) as PartDoc;
const asmOf = (p: Project, id: string) => p.docs.find((d) => d.id === id) as AssemblyDoc;
const vol = (p: Project, id: string) => getBuilt(part(p, id))!.volume;
const jointFeats = (p: PartDoc) => p.features.filter((f) => f.type === 'joint');

describe('dado', () => {
  it('lets the shelf into the side, makes the shelf longer and leaves no interference', () => {
    const s = sideAndShelf('dado');
    const p = syncJoints(s.project, getBase);
    const side = part(p, s.sideId);
    const shelf = part(p, s.shelfId);
    expect(jointFeats(side).map((f) => f.name)).toEqual(['Dado1']);
    expect(jointFeats(shelf).map((f) => f.name)).toEqual(['Housed-End1']);
    expect(getBuilt(side)!.errors).toEqual({});
    // Half the side's thickness (9 mm) across the 300 mm depth, 18 mm wide.
    expect(vol(p, s.sideId)).toBeCloseTo(18 * 720 * 300 - 9 * 18 * 300, 0);
    expect(vol(p, s.shelfId)).toBeCloseTo(573 * 18 * 300, 0);
    // The cut list length includes the 9 mm that goes into the dado.
    expect(partSize(shelf, getBuilt)!.length).toBeCloseTo(573, 3);
    const asm = asmOf(p, s.asmId);
    const solids = asm.components.map((c) => ({ id: c.id, built: getBuilt(part(p, c.ref))!, pose: { pos: c.pos, quat: c.quat } }));
    expect(interferences(solids)).toEqual([]);
    // The housed end joins the board cleanly: still a plain six-sided box.
    expect(getBuilt(shelf)!.faces.length).toBe(6);
  });

  it('is unchanged by a second sync, and follows the shelf when it moves', () => {
    const s = sideAndShelf('dado', { depth: 6 });
    const p1 = syncJoints(s.project, getBase);
    expect(syncJoints(p1, getBase)).toBe(p1);
    const dado1 = jointFeats(part(p1, s.sideId))[0];
    // Move the shelf up 100 mm: the dado moves with it and keeps its name and id.
    const asm = asmOf(p1, s.asmId);
    const moved: Project = { ...p1, docs: p1.docs.map((d) => (d.id === asm.id ? { ...asm, components: asm.components.map((c) => (c.id === 'c2' ? { ...c, pos: [18, 500, 0] as [number, number, number] } : c)) } : d)) };
    const p2 = syncJoints(moved, getBase);
    const dado2 = jointFeats(part(p2, s.sideId))[0];
    expect(dado2.id).toBe(dado1.id);
    expect(dado2.name).toBe('Dado1');
    expect(JSON.stringify(dado2)).not.toBe(JSON.stringify(dado1));
    expect(vol(p2, s.sideId)).toBeCloseTo(18 * 720 * 300 - 6 * 18 * 300, 0);
    const box = getBuilt(part(p2, s.shelfId))!.bbox!;
    expect(box.min[0]).toBeCloseTo(-6, 4);
  });

  it('follows a change to the size of a part', () => {
    const s = sideAndShelf('dado');
    const p1 = syncJoints(s.project, getBase);
    // Make the shelf 25 mm thick: the dado gets wider.
    const shelf = part(p1, s.shelfId);
    const thicker: PartDoc = { ...shelf, features: shelf.features.map((f) => (f.type === 'sketch' ? { ...board(p1, 'x', 564, 25, 300).features[0], id: f.id, name: f.name } : f)) as PartDoc['features'] };
    const p2 = syncJoints({ ...p1, docs: p1.docs.map((d) => (d.id === shelf.id ? thicker : d)) }, getBase);
    expect(vol(p2, s.sideId)).toBeCloseTo(18 * 720 * 300 - 9 * 25 * 300, 0);
  });

  it('is called a rabbet at the edge of a board and a groove along the grain', () => {
    // Shelf flush with the top of the side: a rabbet.
    const top = sideAndShelf('dado', {}, [18, 702, 0]);
    expect(evalJoint(top.project, asmOf(top.project, top.asmId), asmOf(top.project, top.asmId).joints![0], getBase).labelB).toBe('Rabbet');
    // A back panel running the length of the side: a groove.
    const project = newProject();
    const side = board(project, 'Side', 18, 720, 300);
    const back = board(project, 'Back', 400, 720, 6);
    const asm = newAssembly(project, 'Cabinet');
    asm.components = [comp('c1', side, [0, 0, 0], true), comp('c2', back, [18, 0, 20])];
    asm.joints = [{ id: 'j1', name: 'J1', kind: 'dado', a: ['c2'], b: ['c1'], params: {} }];
    project.docs.push(side, back, asm);
    expect(evalJoint(project, asm, asm.joints[0], getBase).labelB).toBe('Groove');
  });

  it('goes away with its joint, and empties when the parts stop touching', () => {
    const s = sideAndShelf('dado');
    const p1 = syncJoints(s.project, getBase);
    const asm = asmOf(p1, s.asmId);
    const apart: Project = { ...p1, docs: p1.docs.map((d) => (d.id === asm.id ? { ...asm, components: asm.components.map((c) => (c.id === 'c2' ? { ...c, pos: [60, 400, 0] as [number, number, number] } : c)) } : d)) };
    expect(evalJoint(apart, asmOf(apart, s.asmId), asm.joints![0], getBase).error).toMatch(/do not touch/);
    const p2 = syncJoints(apart, getBase);
    expect(vol(p2, s.sideId)).toBeCloseTo(18 * 720 * 300, 0);
    expect(jointFeats(part(p2, s.sideId)).length).toBe(1);
    const gone: Project = { ...p1, docs: p1.docs.map((d) => (d.id === asm.id ? { ...asm, joints: [] } : d)) };
    const p3 = syncJoints(gone, getBase);
    expect(jointFeats(part(p3, s.sideId))).toEqual([]);
    expect(jointFeats(part(p3, s.shelfId))).toEqual([]);
  });
});

describe('joint library', () => {
  /** A rail (300 x 60 x 20) butting into the face of a leg (40 x 400 x 40). */
  function legAndRail(kind: JointKind, params: JointParams = {}) {
    const project = newProject();
    const leg = board(project, 'Leg', 40, 400, 40);
    const rail = board(project, 'Rail', 300, 60, 20);
    const asm = newAssembly(project, 'Table');
    asm.components = [comp('c1', leg, [0, 0, 0], true), comp('c2', rail, [40, 300, 10])];
    asm.joints = [{ id: 'j1', name: 'J1', kind, a: ['c2'], b: ['c1'], params }];
    project.docs.push(leg, rail, asm);
    return { project, legId: leg.id, railId: rail.id, asm };
  }
  const LEG = 40 * 400 * 40;
  const RAIL = 300 * 60 * 20;

  it('mortise and tenon: tenon a third of the thickness, two thirds of the way in', () => {
    const s = legAndRail('tenon');
    const ev = evalJoint(s.project, s.asm, s.asm.joints![0], getBase);
    expect(ev.resolved.thickness).toBeCloseTo(20 / 3, 6);
    expect(ev.resolved.depth).toBeCloseTo(80 / 3, 6);
    const p = syncJoints(s.project, getBase);
    const tenon = (20 / 3) * ev.resolved.width! * (80 / 3);
    expect(vol(p, s.legId)).toBeCloseTo(LEG - tenon, 0);
    expect(vol(p, s.railId)).toBeCloseTo(RAIL + tenon, 0);
    expect(jointFeats(part(p, s.legId))[0].name).toBe('Mortise1');
    expect(jointFeats(part(p, s.railId))[0].name).toBe('Tenon1');
    expect(partSize(part(p, s.railId), getBuilt)!.length).toBeCloseTo(300 + 80 / 3, 3);
    expect(joineryNote(part(p, s.railId))).toBe('Tenon');
  });

  it('through tenon with typed sizes', () => {
    const s = legAndRail('tenon', { depth: 40, thickness: 8, width: 40 });
    const p = syncJoints(s.project, getBase);
    expect(getBuilt(part(p, s.legId))!.errors).toEqual({});
    expect(vol(p, s.legId)).toBeCloseTo(LEG - 8 * 40 * 40, 0);
  });

  it('dowels: matching holes in both parts and a hardware line', () => {
    const s = legAndRail('dowel', { count: 2, diameter: 8, depth: 15, depthA: 20 });
    const p = syncJoints(s.project, getBase);
    const hole = (d: number) => Math.PI * 16 * d;
    expect(vol(p, s.legId)).toBeCloseTo(LEG - 2 * hole(15), 0);
    expect(vol(p, s.railId)).toBeCloseTo(RAIL - 2 * hole(20), 0);
    expect(jointHardware(p, asmOf(p, s.asm.id), getBase)).toEqual([{ kind: 'dowel', diameter: 8, length: 35, qty: 2 }]);
    // The rail is no longer in the cut list than drawn.
    expect(partSize(part(p, s.railId), getBuilt)!.length).toBeCloseTo(300, 3);
  });

  it('biscuits: a slot in each part', () => {
    const s = legAndRail('biscuit', { size: 0, count: 1 });
    const p = syncJoints(s.project, getBase);
    expect(getBuilt(part(p, s.legId))!.errors).toEqual({});
    expect(getBuilt(part(p, s.railId))!.errors).toEqual({});
    const cutLeg = LEG - vol(p, s.legId);
    const cutRail = RAIL - vol(p, s.railId);
    expect(cutLeg).toBeGreaterThan(500);
    expect(cutLeg).toBeLessThan(4 * 8.5 * 60);
    expect(cutRail).toBeCloseTo(cutLeg, 0);
  });

  it('tongue and groove', () => {
    const s = legAndRail('tongue', { depth: 10, thickness: 6 });
    const p = syncJoints(s.project, getBase);
    expect(vol(p, s.legId)).toBeCloseTo(LEG - 10 * 6 * 60, 0);
    expect(vol(p, s.railId)).toBeCloseTo(RAIL + 10 * 6 * 60, 0);
  });

  /** A drawer corner: the side (300 x 100 x 12) butts into the inside of the front (12 thick) at its end. */
  function drawerCorner(kind: JointKind, params: JointParams = {}) {
    const project = newProject();
    const front = board(project, 'Front', 12, 100, 400);
    const side = board(project, 'DrawerSide', 300, 100, 12);
    const asm = newAssembly(project, 'Drawer');
    asm.components = [comp('c1', front, [0, 0, 0], true), comp('c2', side, [12, 0, 0])];
    asm.joints = [{ id: 'j1', name: 'J1', kind, a: ['c2'], b: ['c1'], params }];
    project.docs.push(front, side, asm);
    return { project, frontId: front.id, sideId: side.id, asm };
  }

  it('through dovetails: what the tails add is exactly what the pin board loses', () => {
    const s = drawerCorner('dovetail', { count: 3 });
    const p = syncJoints(s.project, getBase);
    expect(getBuilt(part(p, s.frontId))!.errors).toEqual({});
    expect(getBuilt(part(p, s.sideId))!.errors).toEqual({});
    const added = vol(p, s.sideId) - 300 * 100 * 12;
    const removed = 12 * 100 * 400 - vol(p, s.frontId);
    expect(added).toBeGreaterThan(1000);
    expect(removed).toBeCloseTo(added, 0);
    expect(partSize(part(p, s.sideId), getBuilt)!.length).toBeCloseTo(312, 3);
    const solids = s.asm.components.map((c) => ({ id: c.id, built: getBuilt(part(p, c.ref))!, pose: { pos: c.pos, quat: c.quat } }));
    expect(interferences(solids)).toEqual([]);
  });

  it('half-blind dovetails stop short of the face', () => {
    const s = drawerCorner('dovetail', { count: 3, depth: 8 });
    const p = syncJoints(s.project, getBase);
    expect(partSize(part(p, s.sideId), getBuilt)!.length).toBeCloseTo(308, 3);
    // The outside face of the front is untouched: still one flat face 100 x 400.
    const outer = getBuilt(part(p, s.frontId))!.faces.filter((f) => f.sig.kind === 'plane' && f.sig.n[0] < -0.99);
    expect(outer.length).toBe(1);
  });

  it('box joint: five fingers, three on the side', () => {
    const s = drawerCorner('box', { count: 5 });
    const p = syncJoints(s.project, getBase);
    expect(vol(p, s.sideId)).toBeCloseTo(300 * 100 * 12 + 3 * 20 * 12 * 12, 0);
    expect(vol(p, s.frontId)).toBeCloseTo(12 * 100 * 400 - 3 * 20 * 12 * 12, 0);
  });

  it('half lap where two frame pieces meet, and where they cross', () => {
    const project = newProject();
    const stile = board(project, 'Stile', 50, 600, 20);
    const rail = board(project, 'Rail', 300, 50, 20);
    const asm = newAssembly(project, 'Frame');
    // The rail butts against the edge of the stile.
    asm.components = [comp('c1', stile, [0, 0, 0], true), comp('c2', rail, [50, 0, 0])];
    asm.joints = [{ id: 'j1', name: 'J1', kind: 'halfLap', a: ['c2'], b: ['c1'], params: {} }];
    project.docs.push(stile, rail, asm);
    const p = syncJoints(project, getBase);
    expect(vol(p, stile.id)).toBeCloseTo(50 * 600 * 20 - 50 * 50 * 10, 0);
    expect(vol(p, rail.id)).toBeCloseTo(300 * 50 * 20 + 50 * 50 * 10, 0);
    // Crossing: the rail laid across the stile, both lose half where they overlap.
    const crossed: Project = { ...project, docs: project.docs.map((d) => (d.id === asm.id ? { ...asm, components: [comp('c1', stile, [0, 0, 0], true), comp('c2', rail, [-100, 200, 0])] } : d)) };
    const p2 = syncJoints(crossed, getBase);
    expect(vol(p2, stile.id)).toBeCloseTo(50 * 600 * 20 - 50 * 50 * 10, 0);
    expect(vol(p2, rail.id)).toBeCloseTo(300 * 50 * 20 - 50 * 50 * 10, 0);
    const a2 = asmOf(p2, asm.id);
    const solids = a2.components.map((c) => ({ id: c.id, built: getBuilt(part(p2, c.ref))!, pose: { pos: c.pos, quat: c.quat } }));
    expect(interferences(solids)).toEqual([]);
  });
});

describe('cut with part', () => {
  it('cuts the second part wherever the first runs into it, and leaves the first alone', () => {
    // The shelf pushed 6 mm into the side.
    const s = sideAndShelf('cut', {}, [12, 400, 0]);
    const p = syncJoints(s.project, getBase);
    expect(vol(p, s.sideId)).toBeCloseTo(18 * 720 * 300 - 6 * 18 * 300, 0);
    expect(jointFeats(part(p, s.shelfId))).toEqual([]);
    expect(jointFeats(part(p, s.sideId))[0].name).toBe('Cut-With-Part1');
  });

  it('uses the real shape of a shaped part', () => {
    const s = sideAndShelf('cut', {}, [12, 400, 0]);
    // Drill a big hole through the shelf so it is no longer a plain box.
    const shelf = part(s.project, s.shelfId);
    let sk = emptySketch(newId('f'), 'Sketch2', { kind: 'std', which: 'front' });
    [sk] = addRectangle(sk, { x: 0, y: 5 }, { x: 100, y: 13 });
    const holed: PartDoc = { ...shelf, features: [...shelf.features, sk, { type: 'extrude', id: newId('f'), name: 'Cut-Extrude1', op: 'cut', sketchId: sk.id, end: 'throughAll', depth: 10, flip: true }] };
    const project: Project = { ...s.project, docs: s.project.docs.map((d) => (d.id === shelf.id ? holed : d)) };
    expect(getBuilt(holed)!.volume).toBeLessThan(564 * 18 * 300 - 1000);
    const p = syncJoints(project, getBase);
    const f = jointFeats(part(p, s.sideId))[0];
    expect(f.type === 'joint' && f.solids[0].t).toBe('brep');
    // Only the two 5 mm lips either side of the slot cut into the side.
    expect(vol(p, s.sideId)).toBeCloseTo(18 * 720 * 300 - 6 * 10 * 300, 0);
  });

  it('says so when the parts do not overlap', () => {
    const s = sideAndShelf('cut');
    expect(evalJoint(s.project, asmOf(s.project, s.asmId), asmOf(s.project, s.asmId).joints![0], getBase).error).toMatch(/nothing to cut/);
  });
});

describe('joints with mates and the cut list', () => {
  it('picks the butting part as the one that gets the tenon', () => {
    const s = sideAndShelf('dado');
    const asm = asmOf(s.project, s.asmId);
    expect(shouldSwap(s.project, asm, ['c2'], ['c1'], getBase)).toBe(false);
    expect(shouldSwap(s.project, asm, ['c1'], ['c2'], getBase)).toBe(true);
  });

  it('a mate to the end of the shelf still holds after the dado makes the shelf longer', () => {
    const s = sideAndShelf('dado', {}, [100, 400, 0]);
    const asm0 = asmOf(s.project, s.asmId);
    // Shelf end (x = 0 face) coincident with the side's inner face (x = 18).
    const asm: AssemblyDoc = {
      ...asm0,
      mates: [
        {
          id: 'm1',
          name: 'Coincident1',
          type: 'coincident',
          a: { path: ['c2'], ref: { t: 'face', sig: { kind: 'plane', p: [0, 9, 150], n: [-1, 0, 0] } } },
          b: { path: ['c1'], ref: { t: 'face', sig: { kind: 'plane', p: [18, 360, 150], n: [1, 0, 0] } } },
        },
      ],
    };
    let p: Project = { ...s.project, docs: s.project.docs.map((d) => (d.id === asm.id ? asm : d)) };
    // What the app does on every change: solve the mates on the parts without joints, then update the joints. Twice over.
    for (let round = 0; round < 2; round++) {
      const cur = asmOf(p, asm.id);
      const solved = solveAssembly(p, cur, getBase);
      p = { ...p, docs: p.docs.map((d) => (d.id === asm.id ? { ...cur, components: solved.components } : d)) };
      expect(solved.status.m1).toBe('ok');
      p = syncJoints(p, getBase);
      expect(asmOf(p, asm.id).components[1].pos[0]).toBeCloseTo(18, 6);
      expect(vol(p, s.shelfId)).toBeCloseTo(573 * 18 * 300, 0);
    }
  });

  it('shows in drawing views of the part and of the assembly', () => {
    const s = sideAndShelf('dado');
    const before = projectView(s.project, { model: s.sideId, orient: 'right' }, getBuilt);
    const p = syncJoints(s.project, getBase);
    // Looking at the inner face of the side, the dado adds its two long edges.
    const after = projectView(p, { model: s.sideId, orient: 'right' }, getBuilt);
    expect(after.visible.length + after.hidden.length).toBeGreaterThan(before.visible.length + before.hidden.length);
    // In the assembly, the shelf end inside the dado shows as hidden lines from the front.
    const asmBefore = projectView(s.project, { model: s.asmId, orient: 'front' }, getBuilt);
    const asmAfter = projectView(p, { model: s.asmId, orient: 'front' }, getBuilt);
    expect(asmAfter.hidden.length).toBeGreaterThan(asmBefore.hidden.length);
  });

  it('lists the joinery in the cut list', () => {
    const s = sideAndShelf('dado');
    const p = syncJoints(s.project, getBase);
    const rows = bomRows(p, asmOf(p, s.asmId), getBuilt, 'parts');
    expect(rows.map((r) => [r.name, r.joinery])).toEqual([
      ['Side', 'Dado'],
      ['Shelf', 'Housed End'],
    ]);
    const csv = cutListCsv(rows, 'mm').split('\n');
    expect(csv[0]).toMatch(/,Joinery$/);
    expect(csv[2]).toMatch(/^2,Shelf,1,573/);
    // No joinery, no extra column.
    const plain = sideAndShelf('dado');
    const a = asmOf(plain.project, plain.asmId);
    const none: Project = { ...plain.project, docs: plain.project.docs.map((d) => (d.id === a.id ? { ...a, joints: [] } : d)) };
    expect(cutListCsv(bomRows(none, asmOf(none, a.id), getBuilt, 'parts'), 'mm').split('\n')[0]).not.toMatch(/Joinery/);
  });
});
