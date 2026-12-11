// Projects from the first (board-based) version of the app, opened in this one.
// The solids are built with the real kernel to check sizes, cuts and places.
import { beforeAll, describe, expect, it } from 'vitest';
import { instances, poseApply } from './assembly';
import { partSize } from './bom';
import { buildPart } from './build';
import { convertV1, isV1Project, type V1Project } from './convertV1';
import type { AssemblyDoc, PartDoc } from './doc';
import { loadTestKernel } from './testKernel';

beforeAll(loadTestKernel, 60_000);

const board = (id: string, o: Record<string, unknown> = {}) => ({
  id,
  name: id,
  material: 'White Oak',
  length: 600,
  width: 300,
  thickness: 18,
  position: [0, 0, 0] as [number, number, number],
  orientation: { length: 'x', width: 'z', thickness: 'y' } as const,
  ...o,
});
const v1 = (o: Partial<V1Project>): V1Project => ({ version: 1, name: 'Old cabinet', materials: [{ name: 'White Oak', kind: 'solid', color: '#c9a66b' }], boards: [], ...o }) as V1Project;
const parts = (p: { docs: unknown[] }) => (p.docs as PartDoc[]).filter((d) => d.kind === 'part');
const top = (p: { docs: unknown[] }, id: string | null) => (p.docs as AssemblyDoc[]).find((d) => d.id === id)!;
const built = (p: PartDoc) => {
  const b = buildPart(p);
  expect(b.errors).toEqual({});
  return b;
};

describe('opening a project from the first version', () => {
  it('knows an old project from a new one', () => {
    expect(isV1Project(v1({}))).toBe(true);
    expect(isV1Project({ version: 2, name: 'x', materials: [], docs: [] })).toBe(false);
  });

  it('turns each board into a sketch and a Boss-Extrude of the same size, in every orientation', () => {
    const orients = [
      { length: 'x', width: 'z', thickness: 'y' },
      { length: 'y', width: 'z', thickness: 'x' },
      { length: 'x', width: 'y', thickness: 'z' },
      { length: 'y', width: 'x', thickness: 'z' },
      { length: 'z', width: 'x', thickness: 'y' },
      { length: 'z', width: 'y', thickness: 'x' },
    ];
    const out = convertV1(v1({ boards: orients.map((o, i) => board(`b${i}`, { orientation: o, position: [10 * i, 20, 30] })) }));
    const ps = parts(out.project);
    expect(ps).toHaveLength(6);
    ps.forEach((p, i) => {
      expect(p.features.map((f) => f.name)).toEqual(['Sketch1', 'Boss-Extrude1']);
      const b = built(p);
      const size = { x: 0, y: 0, z: 0 };
      size[orients[i].length as 'x'] = 600;
      size[orients[i].width as 'x'] = 300;
      size[orients[i].thickness as 'x'] = 18;
      expect(b.bbox!.min.map((v) => Math.round(v))).toEqual([0, 0, 0]);
      expect(b.bbox!.max.map((v) => Math.round(v))).toEqual([size.x, size.y, size.z]);
      expect(partSize(p, () => b)).toEqual({ length: 600, width: 300, thickness: 18 });
    });
    const asm = top(out.project, out.openId);
    expect(asm.name).toBe('Old cabinet');
    expect(asm.components.map((c) => c.pos)).toEqual(orients.map((_, i) => [10 * i, 20, 30]));
    expect(asm.components.every((c) => c.fixed)).toBe(true);
  });

  it('keeps the length along the grain even when it is the shorter side', () => {
    const out = convertV1(v1({ boards: [board('panel', { length: 200, width: 500 })] }));
    const p = parts(out.project)[0];
    expect(partSize(p, () => built(p))).toEqual({ length: 200, width: 500, thickness: 18 });
  });

  it('carries over holes, pockets, cutouts and rows of copies', () => {
    const cuts = [
      // 3 holes, 10 mm deep, from the top face
      { id: 'c1', face: { axis: 2, side: 1 }, shape: { kind: 'circle', u: 50, v: 40, d: 10 }, depth: 10, repeat: { countU: 3, stepU: 32, countV: 1, stepV: 0 } },
      // a pocket in the bottom face
      { id: 'c2', face: { axis: 2, side: 0 }, shape: { kind: 'rect', u: 300, v: 100, w: 100, h: 50 }, depth: 6 },
      // a notch through the board from one end
      { id: 'c3', face: { axis: 0, side: 1 }, shape: { kind: 'rect', u: 0, v: 0, w: 40, h: 18 }, depth: 25 },
      // a cutout with rounded corners all the way through
      { id: 'c4', face: { axis: 2, side: 1 }, shape: { kind: 'rect', u: 450, v: 200, w: 60, h: 40, r: 10 }, depth: null },
    ];
    for (const orientation of [
      { length: 'x', width: 'z', thickness: 'y' },
      { length: 'y', width: 'z', thickness: 'x' },
      { length: 'z', width: 'x', thickness: 'y' },
    ]) {
      const out = convertV1(v1({ boards: [board('shelf', { cuts, orientation })] }));
      const p = parts(out.project)[0];
      expect(p.features.filter((f) => f.type === 'extrude' && f.op === 'cut')).toHaveLength(4);
      const b = built(p);
      const expected = 600 * 300 * 18 - 3 * Math.PI * 25 * 10 - 100 * 50 * 6 - 40 * 18 * 25 - (60 * 40 - (4 - Math.PI) * 100) * 18;
      expect(Math.abs(b.volume - expected)).toBeLessThan(2);
      // The notch is at the far end, at the low-width corner.
      const along = { x: 0, y: 1, z: 2 }[orientation.length]!;
      const across = { x: 0, y: 1, z: 2 }[orientation.width]!;
      const corner = b.vertices.some((v) => Math.abs(v[along] - 575) < 1e-3 && Math.abs(v[across] - 40) < 1e-3);
      expect(corner).toBe(true);
    }
  });

  it('keeps a shaped board (lines and arcs) the same shape', () => {
    // A 400 x 200 board with one end fully rounded, extruded through its 18 mm thickness.
    const points = [{ u: 0, v: 0 }, { u: 300, v: 0, bulge: 1 }, { u: 300, v: 200 }, { u: 0, v: 200 }];
    for (const orientation of [
      { length: 'x', width: 'z', thickness: 'y' },
      { length: 'x', width: 'y', thickness: 'z' },
      { length: 'y', width: 'z', thickness: 'x' },
    ]) {
      const out = convertV1(v1({ boards: [board('arch', { length: 400, width: 200, profile: { axis: 2, points }, orientation })] }));
      const b = built(parts(out.project)[0]);
      expect(Math.abs(b.volume - (300 * 200 + (Math.PI * 100 * 100) / 2) * 18)).toBeLessThan(2);
      const along = { x: 0, y: 1, z: 2 }[orientation.length]!;
      expect(b.bbox!.min[along]).toBeCloseTo(0, 3);
      expect(b.bbox!.max[along]).toBeCloseTo(400, 3);
    }
  });

  it('puts a turned board back where it was', () => {
    // Turned a quarter turn about the vertical axis through its centre.
    const s = Math.SQRT1_2;
    const out = convertV1(v1({ boards: [board('turned', { position: [100, 0, 50], rotation: [0, s, 0, s] })] }));
    const asm = top(out.project, out.openId);
    const c = asm.components[0];
    // Centre stays at (400, 9, 200); the part's low corner swings round it.
    const centre = poseApply(c, [300, 9, 150]);
    expect(centre.map((v) => Math.round(v))).toEqual([400, 9, 200]);
    const far = poseApply(c, [600, 0, 0]);
    expect(far.map((v) => Math.round(v))).toEqual([250, 0, -100]);
  });

  it('keeps assemblies, sub-assemblies and walls, and says what was left behind', () => {
    const out = convertV1(
      v1({
        boards: [board('side', { assemblyId: 'cab' }), board('front', { assemblyId: 'drawer', position: [0, 100, 0] }), board('loose', { position: [900, 0, 0] })],
        assemblies: [
          { id: 'cab', name: 'Cabinet', mates: [{ id: 'm1' }] },
          { id: 'drawer', name: 'Drawer', mates: [], parentId: 'cab' },
        ],
        walls: [{ id: 'w', name: 'Back wall', kind: 'wall', length: 2000, width: 2400, thickness: 100, position: [0, 0, -100], orientation: { length: 'x', width: 'y', thickness: 'z' } }],
        dimensions: [{ id: 'd' }],
      } as unknown as Partial<V1Project>),
    );
    const root = top(out.project, out.openId);
    const names = (a: AssemblyDoc) => a.components.map((c) => out.project.docs.find((d) => d.id === c.ref)!.name);
    expect(names(root).sort()).toEqual(['Back wall', 'Cabinet', 'loose']);
    const cab = out.project.docs.find((d) => d.name === 'Cabinet') as AssemblyDoc;
    expect(names(cab).sort()).toEqual(['Drawer', 'side']);
    const inst = instances(out.project, root);
    expect(inst).toHaveLength(4);
    expect(inst.find((i) => i.part.name === 'front')!.pose.pos).toEqual([0, 100, 0]);
    const wall = parts(out.project).find((p) => p.name === 'Back wall')!;
    expect(wall.hardware).toBe(true);
    expect(out.notes.join(' ')).toMatch(/1 mate was not carried over/);
    expect(out.notes.join(' ')).toMatch(/tape-measure/);
  });

  it('copes with an empty or damaged old project', () => {
    expect(convertV1(v1({})).project.docs).toEqual([]);
    const out = convertV1(v1({ boards: [board('ok'), { id: 'bad' } as never] }));
    expect(parts(out.project)).toHaveLength(1);
    expect(out.notes.join(' ')).toMatch(/1 damaged part was skipped/);
  });
});
