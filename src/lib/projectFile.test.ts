import { describe, expect, it } from 'vitest';
import { newAssembly, newDrawing, newPart, newProject, type Project } from './doc';
import { fileNameFor, nameFromFile, parseProjectFile, serializeProject } from './projectFile';

function sample(): Project {
  let p = newProject();
  p = { ...p, name: 'Vanity' };
  const part = newPart(p, 'Side');
  const asm = { ...newAssembly(p, 'Vanity'), components: [{ id: 'i1', ref: part.id, pos: [0, 0, 0] as [number, number, number], quat: [0, 0, 0, 1] as [number, number, number, number], fixed: true }] };
  return { ...p, docs: [part, asm, newDrawing(p)] };
}

describe('project files', () => {
  it('saves and opens a project unchanged', () => {
    const p = sample();
    const text = serializeProject(p, { id: 'abc' });
    expect(JSON.parse(text).app).toBe('woodworker-pro');
    const back = parseProjectFile(text);
    expect(back.ok && back.project).toEqual(p);
    expect(back.ok && back.id).toBe('abc');
  });

  it('opens a bare project with no wrapper, as older saves had', () => {
    const back = parseProjectFile(JSON.stringify(sample()));
    expect(back.ok).toBe(true);
  });

  it('keeps feature types and fields it does not know', () => {
    const p = sample() as unknown as { docs: { features?: unknown[]; future?: string }[]; extra?: number };
    p.docs[0].features = [{ type: 'weldmentFrame', id: 'f1', name: 'Structural Member1', profile: 'tube 40x40', nested: { a: [1, 2] } }];
    p.docs[0].future = 'kept';
    p.extra = 7;
    const back = parseProjectFile(JSON.stringify({ app: 'woodworker-pro', project: p }));
    if (!back.ok) throw new Error(back.reason);
    expect((back.project.docs[0] as unknown as typeof p.docs[0]).features).toEqual(p.docs[0].features);
    expect((back.project.docs[0] as unknown as typeof p.docs[0]).future).toBe('kept');
    expect((back.project as unknown as typeof p).extra).toBe(7);
    // and it survives being saved again
    expect(JSON.parse(serializeProject(back.project)).project.docs[0].features[0].profile).toBe('tube 40x40');
  });

  it('fills in what an older or damaged file is missing', () => {
    const back = parseProjectFile(JSON.stringify({ version: 2, docs: [{ kind: 'part', id: 'p1', name: 'Leg' }, { kind: 'assembly', id: 'a1', name: 'Table' }, { kind: 'drawing', id: 'd1' }, { kind: 'mystery', id: 'x' }, null] }));
    if (!back.ok) throw new Error(back.reason);
    const [part, asm, drw] = back.project.docs;
    expect(back.project.docs).toHaveLength(3);
    expect(back.project.materials.length).toBeGreaterThan(0);
    expect(part.kind === 'part' && part.features).toEqual([]);
    expect(part.kind === 'part' && part.configs[0].id === part.activeConfig).toBe(true);
    expect(asm.kind === 'assembly' && [asm.components, asm.mates, asm.explode]).toEqual([[], [], []]);
    expect(drw.kind === 'drawing' && drw.sheets.length === 1 && drw.activeSheet === drw.sheets[0].id).toBe(true);
  });

  it('converts a project from the first version instead of refusing it', () => {
    const old = { version: 1, name: 'Bench', materials: [], boards: [{ id: 'b', name: 'Seat', material: 'Pine', length: 900, width: 300, thickness: 40, position: [0, 400, 0], orientation: { length: 'x', width: 'z', thickness: 'y' } }] };
    const back = parseProjectFile(JSON.stringify(old));
    if (!back.ok) throw new Error(back.reason);
    expect(back.converted?.length).toBeGreaterThan(0);
    expect(back.project.docs.map((d) => d.kind)).toEqual(['part', 'assembly']);
    expect(back.project.name).toBe('Bench');
  });

  it('explains files it cannot open', () => {
    expect(parseProjectFile('not json')).toMatchObject({ ok: false });
    expect(parseProjectFile('{"hello":1}')).toMatchObject({ ok: false, reason: 'That file is not a Liquidworks project.' });
    const newer = parseProjectFile(JSON.stringify({ version: 3, docs: [] }));
    expect(!newer.ok && newer.reason).toMatch(/newer version/);
  });

  it('makes file names that work on Mac and Windows', () => {
    expect(fileNameFor('Kitchen: base 3/4"')).toBe('Kitchen_ base 3_4_.wwp.json');
    expect(fileNameFor('  ')).toBe('Untitled project.wwp.json');
    expect(nameFromFile('Kitchen base.wwp.json')).toBe('Kitchen base');
    expect(nameFromFile('old.json')).toBe('old');
  });
});
