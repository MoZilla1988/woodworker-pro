// Cut list, measuring, interference, hardware and drawings, on real solids.
import { beforeAll, describe, expect, it } from 'vitest';
import type { GetBuilt } from './assembly';
import { bomRows, cutListCsv, cutSummary, partSize } from './bom';
import { buildPart, type BuiltPart } from './build';
import { newAssembly, newDrawing, newId, newPart, newProject, type PartDoc, type Project } from './doc';
import { autoDimensions, clipToCircle, dimPrims, dimValue, fitScale, layoutSheet, modelDimensions } from './drawing';
import { CAMERAS, projectedCamera, projectView } from './drawingView';
import { toDxf, toPdf } from './export2d';
import { HARDWARE } from './hardware';
import { interferences, overlapVolume } from './interference';
import { faceArea, measureOne, measureTwo } from './measure';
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

/** A board w x h x t standing on the front plane. */
function board(project: Project, name: string, w: number, h: number, t: number): PartDoc {
  const p = newPart(project, name);
  let sk = emptySketch(newId('f'), 'Sketch1', { kind: 'std', which: 'front' });
  let ids: string[];
  [sk, ids] = addRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x: w, y: h });
  [sk] = addDim(sk, 'distance', [ids[0]], w);
  [sk] = addDim(sk, 'distance', [ids[1]], h);
  return { ...p, features: [sk, { type: 'extrude', id: newId('f'), name: 'Boss-Extrude1', op: 'boss', sketchId: sk.id, end: 'blind', depth: t }] };
}

function cabinet(): { project: Project; side: PartDoc; shelf: PartDoc; asmId: string } {
  const project = newProject();
  const side = board(project, 'Side', 300, 720, 18);
  const shelf = { ...board(project, 'Shelf', 564, 300, 18), material: 'White Oak' };
  const asm = newAssembly(project, 'Cabinet');
  asm.components = [
    { id: 'c1', ref: side.id, pos: [0, 0, 0], quat: [0, 0, 0, 1], fixed: true },
    { id: 'c2', ref: side.id, pos: [0, 0, 582], quat: [0, 0, 0, 1] },
    { id: 'c3', ref: shelf.id, pos: [0, 400, 0], quat: [0, 0, 0, 1] },
  ];
  project.docs.push(side, shelf, asm);
  return { project, side, shelf, asmId: asm.id };
}

describe('cut list', () => {
  it('lists each part once with quantity, finished size and material', () => {
    const { project, side, asmId } = cabinet();
    const asm = project.docs.find((d) => d.id === asmId)!;
    if (asm.kind !== 'assembly') throw new Error('no assembly');
    const rows = bomRows(project, asm, getBuilt, 'parts');
    expect(rows.map((r) => [r.name, r.qty])).toEqual([
      ['Side', 2],
      ['Shelf', 1],
    ]);
    expect(rows[0]).toMatchObject({ length: 720, width: 300, thickness: 18, stock: 'sheet' });
    expect(partSize({ ...side, grain: 'x' }, getBuilt)).toEqual({ length: 300, width: 720, thickness: 18 });
    const sum = cutSummary(rows);
    expect(sum.sheetArea['3/4" Plywood']).toBeCloseTo((2 * 720 * 300) / 1e6, 6);
    expect(sum.boardFeet['White Oak']).toBeCloseTo((564 * 300 * 18) / (25.4 ** 3 * 144), 6);
    const csv = cutListCsv(rows, 'mm').split('\n');
    expect(csv[0]).toBe('Item,Part,Qty,Length,Width,Thickness,Material,Description');
    expect(csv[1]).toBe('1,Side,2,720 mm,300 mm,18 mm,"3/4"" Plywood",');
  });

  it('keeps hardware out of the sizes', () => {
    const project = newProject();
    const dowel = HARDWARE.find((h) => h.key === 'dowel')!.make(project);
    const rows = bomRows(project, dowel, getBuilt);
    expect(rows[0].hardware).toBe(true);
    expect(rows[0].length).toBeUndefined();
  });
});

describe('hardware library', () => {
  it('builds every item in every size without errors', () => {
    const project = newProject();
    for (const h of HARDWARE) {
      const part = h.make(project);
      for (const c of part.configs) {
        const b = buildPart(part, { configId: c.id });
        expect(b.errors, `${h.name} ${c.name}`).toEqual({});
        expect(b.volume, `${h.name} ${c.name}`).toBeGreaterThan(1);
      }
    }
  });

  it('sizes are configurations: the 10 mm dowel is bigger than the 6 mm one', () => {
    const dowel = HARDWARE.find((h) => h.key === 'dowel')!.make(newProject());
    const [d8, d6, d10] = dowel.configs.map((c) => buildPart(dowel, { configId: c.id }));
    expect(d8.volume).toBeCloseTo(Math.PI * 16 * 40, 0);
    expect(d6.volume).toBeCloseTo(Math.PI * 9 * 30, 0);
    expect(d10.volume).toBeCloseTo(Math.PI * 25 * 50, 0);
  });
});

describe('measure and interference', () => {
  it('measures faces, edges and the gap between two faces', () => {
    const { project, side } = cabinet();
    void project;
    const b = getBuilt(side)!;
    const front = b.faces.findIndex((f) => f.sig.kind === 'plane' && f.sig.n[2] > 0.99);
    expect(faceArea(b, front)).toBeCloseTo(300 * 720, 3);
    const one = measureOne(b, { t: 'face', sig: b.faces[front].sig }, { pos: [0, 0, 0], quat: [0, 0, 0, 1] });
    expect(one[0]).toMatchObject({ label: 'Area', kind: 'area' });
    const edge = b.edges.find((e) => Math.abs(Math.abs(e.sig.b[1] - e.sig.a[1]) - 720) < 1e-6)!;
    expect(measureOne(b, { t: 'edge', sig: edge.sig }, { pos: [0, 0, 0], quat: [0, 0, 0, 1] })[0].value).toBeCloseTo(720, 6);
    const two = measureTwo({ t: 'plane', p: [0, 0, 18], n: [0, 0, 1] }, { t: 'plane', p: [0, 0, 582], n: [0, 0, -1] });
    expect(two[0]).toMatchObject({ label: 'Distance', value: 564 });
    expect(measureTwo({ t: 'plane', p: [0, 0, 0], n: [0, 0, 1] }, { t: 'plane', p: [0, 0, 0], n: [1, 0, 0] })[0]).toMatchObject({ label: 'Angle', value: 90 });
  });

  it('finds parts that overlap and ignores parts that only touch', () => {
    const { project, side, shelf } = cabinet();
    void project;
    const a = { id: 'a', built: getBuilt(side)!, pose: { pos: [0, 0, 0] as [number, number, number], quat: [0, 0, 0, 1] as [number, number, number, number] } };
    const touching = { id: 'b', built: getBuilt(shelf)!, pose: { pos: [0, 100, 18] as [number, number, number], quat: [0, 0, 0, 1] as [number, number, number, number] } };
    const overlapping = { ...touching, id: 'c', pose: { ...touching.pose, pos: [0, 100, 8] as [number, number, number] } };
    expect(overlapVolume(a, touching)).toBe(0);
    expect(overlapVolume(a, overlapping)).toBeCloseTo(300 * 300 * 10, 0);
    expect(interferences([a, touching, overlapping]).map((h) => `${h.a}${h.b}`)).toEqual(['ac', 'bc']);
  });
});

describe('drawings', () => {
  it('projects the standard views with hidden lines', () => {
    const { project, asmId } = cabinet();
    const front = projectView(project, { model: asmId, orient: 'front' }, getBuilt);
    expect(front.bbox).toEqual({ min: [0, 0], max: [564, 720] });
    const right = projectView(project, { model: asmId, orient: 'right' }, getBuilt);
    expect(right.bbox!.max[0] - right.bbox!.min[0]).toBeCloseTo(600, 6);
    expect(right.hidden.length).toBeGreaterThan(0);
    expect(front.parts).toHaveLength(3);
    // The same question again comes from the cache.
    expect(projectView(project, { model: asmId, orient: 'front' }, getBuilt)).toBe(front);
  });

  it('unfolds projected views by the sheet projection type', () => {
    expect(projectedCamera(CAMERAS.front, 'right', 'third')).toEqual(CAMERAS.right);
    expect(projectedCamera(CAMERAS.front, 'up', 'third')).toEqual(CAMERAS.top);
    expect(projectedCamera(CAMERAS.front, 'right', 'first').dir).toEqual(CAMERAS.left.dir);
  });

  it('cuts section views and hatches the cut face', () => {
    const { project, side } = cabinet();
    const cut = projectView(project, { model: side.id, orient: 'front' }, getBuilt, { parent: CAMERAS.front, a: [150, -50], b: [150, 800] });
    // Looking along -X at the cut: 18 thick, 720 tall.
    expect(cut.bbox!.max[0] - cut.bbox!.min[0]).toBeCloseTo(18, 6);
    expect(cut.bbox!.max[1] - cut.bbox!.min[1]).toBeCloseTo(720, 6);
    expect(cut.hatch.length).toBeGreaterThan(0);
  });

  it('auto-dimensions a view and reads sizes back', () => {
    const { project, side } = cabinet();
    const front = projectView(project, { model: side.id, orient: 'front' }, getBuilt);
    let n = 0;
    const dims = autoDimensions(front, () => `d${n++}`, 0.25);
    expect(dims.map((d) => [d.dir, dimValue(d)])).toEqual([
      ['h', 300],
      ['v', 720],
    ]);
    const prims = dimPrims(dims[0], [10, 10], [85, 10], 'mm');
    expect(prims.some((p) => p.t === 'text' && p.text === '300')).toBe(true);
    expect(dimPrims({ ...dims[0], ref: true }, [10, 10], [85, 10], 'in').some((p) => p.t === 'text' && p.text === '(~11 13/16")')).toBe(true);
  });

  it('brings the part\'s own dimensions into views where they lie flat', () => {
    const { project, side } = cabinet();
    const view = { id: 'v', name: 'v', model: side.id, orient: 'front' as const, x: 0, y: 0, display: 'hlr' as const, dims: [] };
    expect(modelDimensions(project, view, CAMERAS.front, getBuilt).map((d) => [d.model, dimValue(d)])).toEqual([
      ['D1@Sketch1', 300],
      ['D2@Sketch1', 720],
    ]);
    expect(modelDimensions(project, view, CAMERAS.right, getBuilt).map((d) => [d.model, dimValue(d)])).toEqual([['D1@Boss-Extrude1', 18]]);
  });

  it('clips a detail view to its circle', () => {
    const p = clipToCircle({ visible: [[-100, 0, 100, 0]], hidden: [], circles: [], points: [[0, 0], [50, 0]], hatch: [], parts: [], bbox: null }, [0, 0], 10);
    expect(p.visible).toHaveLength(1);
    p.visible[0].forEach((v, i) => expect(v).toBeCloseTo([-10, 0, 10, 0][i], 9));
    expect(p.points).toEqual([[0, 0]]);
  });

  it('lays out a sheet and writes it as PDF and DXF', () => {
    const { project, asmId } = cabinet();
    const d = newDrawing(project, 'A3');
    const sheet = d.sheets[0];
    sheet.scale = fitScale([420, 297], { w: 564, h: 720, d: 600 });
    expect(sheet.scale).toBe(0.1);
    sheet.views.push({ id: 'v1', name: 'Drawing View1', model: asmId, orient: 'front', x: 120, y: 150, display: 'hlv', dims: [{ id: 'n1', kind: 'linear', a: [0, 0], b: [564, 0], dir: 'h', off: -10 }] });
    sheet.tables.push({ id: 't1', model: asmId, x: 410, y: 287, mode: 'parts', cutList: true });
    sheet.annotations.push({ id: 'b1', kind: 'balloon', x: 200, y: 200, leader: [150, 150], items: ['1'] });
    const groups = layoutSheet({ project, drawing: d, sheet, unit: 'mm', projector: (v, cut) => projectView(project, v, getBuilt, cut), getBuilt });
    const texts = groups.flatMap((g) => g.prims.flatMap((p) => (p.t === 'text' ? [p.text] : [])));
    expect(texts).toEqual(expect.arrayContaining(['564', 'Side', 'Shelf', 'White Oak', '720', 'MATERIAL', '1:10   mm   third angle']));
    const pdf = toPdf([{ size: [420, 297], groups }]);
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf).toContain('/MediaBox [0 0 1190.551 841.89]');
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
    const dxf = toDxf(groups);
    expect(dxf).toContain('LINE');
    expect(dxf.trimEnd().endsWith('EOF')).toBe(true);
  });
});
