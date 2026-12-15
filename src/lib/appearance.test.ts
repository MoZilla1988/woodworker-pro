import { describe, expect, it } from 'vitest';
import { APPEARANCE_GROUPS, APPEARANCES, applyAppearance, assemblyOverride, copyPartAppearance, describeAppearance, faceAppearances, matchFaces, materialAppearance, partAppearance } from './appearance';
import type { AssemblyDoc, FaceSig, PartDoc, Project } from './doc';

const part = (id: string): PartDoc => ({ kind: 'part', id, name: id, material: 'Pine', features: [], configs: [{ id: 'c', name: 'Default', dims: {}, suppressed: {} }], activeConfig: 'c' }) as unknown as PartDoc;
const asm = (id: string, comps: [string, string][]): AssemblyDoc => ({ kind: 'assembly', id, name: id, components: comps.map(([cid, ref]) => ({ id: cid, ref, pos: [0, 0, 0], quat: [0, 0, 0, 1] })), mates: [], explode: [] });
const top: FaceSig = { kind: 'plane', p: [0, 0, 18], n: [0, 0, 1] };
const side: FaceSig = { kind: 'plane', p: [50, 0, 9], n: [1, 0, 0] };

const project = (): Project => ({ version: 2, name: 't', materials: [], docs: [part('door'), part('side'), asm('drawer', [['d1', 'door']]), asm('cabinet', [['c1', 'side'], ['c2', 'side'], ['c3', 'drawer']])] });

describe('appearances', () => {
  it('puts an appearance on a whole part and takes it off again', () => {
    const p0 = project();
    const p1 = applyAppearance(p0, p0.docs[0], 'part', [], { id: 'walnut' });
    expect(partAppearance(p1, 'door')).toEqual({ id: 'walnut' });
    expect(partAppearance(p0, 'door')).toBeUndefined();
    const p2 = applyAppearance(p1, p1.docs[0], 'part', [], null);
    expect(partAppearance(p2, 'door')).toBeUndefined();
  });

  it('keeps one appearance per face and replaces it when the face is picked again', () => {
    const p0 = project();
    let p = applyAppearance(p0, p0.docs[0], 'face', [{ path: [], sig: top }, { path: [], sig: side }], { id: 'painted', color: '#27364f' });
    p = applyAppearance(p, p.docs[0], 'face', [{ path: [], sig: { ...top, p: [0.1, 0, 18] } }], { id: 'chrome' });
    const list = faceAppearances(p, 'door');
    expect(list).toHaveLength(2);
    expect(list.find((f) => f.sig.n[2] === 1)?.app.id).toBe('chrome');
    p = applyAppearance(p, p.docs[0], 'face', [{ path: [], sig: top }, { path: [], sig: side }], null);
    expect(faceAppearances(p, 'door')).toHaveLength(0);
  });

  it('a face picked in an assembly lands on the part it belongs to, even inside a sub-assembly', () => {
    const p0 = project();
    const cab = p0.docs[3];
    const p = applyAppearance(p0, cab, 'face', [{ path: ['c3', 'd1'], sig: top }], { id: 'oak' });
    expect(faceAppearances(p, 'door')).toHaveLength(1);
    const q = applyAppearance(p0, cab, 'part', [{ path: ['c1'] }], { id: 'plywood' });
    expect(partAppearance(q, 'side')).toEqual({ id: 'plywood' });
  });

  it('a component appearance beats the whole assembly, and the top assembly beats a sub-assembly', () => {
    const p0 = project();
    const cab = p0.docs[3] as AssemblyDoc;
    const drawer = p0.docs[2] as AssemblyDoc;
    let p = applyAppearance(p0, cab, 'asm', [], { id: 'drywall' });
    expect(assemblyOverride(p, cab, ['c1'])?.id).toBe('drywall');
    expect(assemblyOverride(p, cab, ['c3', 'd1'])?.id).toBe('drywall');
    p = applyAppearance(p, cab, 'comp', [{ path: ['c2'] }], { id: 'chrome' });
    expect(assemblyOverride(p, cab, ['c2'])?.id).toBe('chrome');
    expect(assemblyOverride(p, cab, ['c1'])?.id).toBe('drywall');
    // Only the sub-assembly has one: it shows through the top assembly that has none.
    const q = applyAppearance(p0, drawer, 'asm', [], { id: 'walnut' });
    expect(assemblyOverride(q, cab, ['c3', 'd1'])?.id).toBe('walnut');
    expect(assemblyOverride(q, cab, ['c1'])).toBeUndefined();
  });

  it('finds the built face for a remembered one, and skips faces that are gone', () => {
    const faces = [{ sig: side }, { sig: { ...top, p: [3, 4, 18] as [number, number, number] } }];
    const m = matchFaces(faces, [
      { sig: top, app: { id: 'oak' } },
      { sig: { kind: 'cylinder', p: [0, 0, 0], n: [0, 0, 1], r: 5 }, app: { id: 'chrome' } },
    ]);
    expect([...m.entries()]).toEqual([[1, { id: 'oak' }]]);
  });

  it('wood materials bring their grain; metals stay a plain colour', () => {
    expect(materialAppearance('White Oak', '#c9a66b')).toEqual({ id: 'oak', color: '#c9a66b' });
    expect(materialAppearance('3/4" Plywood', '#e3c99a')?.id).toBe('plywood');
    expect(materialAppearance('Steel', '#b9bec4')).toBeUndefined();
  });

  it('a copied part keeps its look, and names read well', () => {
    const p0 = project();
    let p = applyAppearance(p0, p0.docs[0], 'part', [], { id: 'drywall', color: '#a9b89b' });
    p = copyPartAppearance(p, 'door', 'door2');
    expect(partAppearance(p, 'door2')?.color).toBe('#a9b89b');
    expect(describeAppearance(partAppearance(p, 'door2'))).toBe('Drywall, Sage green');
  });

  it('the library has painted plywood, both granites and a generic any-colour look, each in a listed group', () => {
    const ids = APPEARANCES.map((a) => a.id);
    for (const id of ['oak', 'walnut', 'plywood', 'painted', 'paintedPlywood', 'brushedSteel', 'chrome', 'granite', 'blackGranite', 'drywall', 'generic']) expect(ids).toContain(id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const a of APPEARANCES) expect(APPEARANCE_GROUPS).toContain(a.group);
    for (const id of ['paintedPlywood', 'drywall', 'generic']) expect(APPEARANCES.find((a) => a.id === id)?.paint).toBe(true);
  });
});
