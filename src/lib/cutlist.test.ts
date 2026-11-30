import { describe, expect, it } from 'vitest';
import { buildCutList, cutListCsv, materialTotals } from './cutlist';
import { ORIENTATIONS, newProject, type Board } from './model';

const IN = 25.4;

function board(over: Partial<Board>): Board {
  return {
    id: Math.random().toString(36),
    name: 'Part',
    material: '3/4" Plywood',
    length: 24 * IN,
    width: 12 * IN,
    thickness: 0.75 * IN,
    position: [0, 0, 0],
    orientation: ORIENTATIONS.flat,
    ...over,
  };
}

describe('buildCutList', () => {
  it('groups identical parts and counts them', () => {
    const p = newProject();
    p.boards = [
      board({ name: 'Side' }),
      board({ name: 'Side', orientation: ORIENTATIONS.side, position: [500, 0, 0] }),
      board({ name: 'Shelf', length: 30 * IN }),
    ];
    const rows = buildCutList(p);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ quantity: 1, names: ['Shelf'] });
    expect(rows[1]).toMatchObject({ quantity: 2, names: ['Side'] });
  });

  it('keeps different materials apart', () => {
    const p = newProject();
    p.boards = [board({}), board({ material: 'White Oak' })];
    expect(buildCutList(p)).toHaveLength(2);
  });
});

describe('materialTotals', () => {
  it('computes board feet for solid wood', () => {
    const p = newProject();
    // 1" x 12" x 12" = exactly 1 board foot, two of them.
    p.boards = [
      board({ material: 'White Oak', thickness: IN, width: 12 * IN, length: 12 * IN }),
      board({ material: 'White Oak', thickness: IN, width: 12 * IN, length: 12 * IN }),
    ];
    const [t] = materialTotals(buildCutList(p));
    expect(t.kind).toBe('solid');
    expect(t.pieces).toBe(2);
    expect(t.boardFeet).toBeCloseTo(2, 6);
  });

  it('computes sheet fraction for plywood', () => {
    const p = newProject();
    p.boards = [board({ width: 24 * IN, length: 48 * IN })]; // a quarter sheet
    const [t] = materialTotals(buildCutList(p));
    expect(t.sheetsByArea).toBeCloseTo(0.25, 6);
  });
});

describe('cutListCsv', () => {
  it('quotes cells that contain quotes or commas', () => {
    const p = newProject();
    p.boards = [board({ name: 'Top, front' })];
    const csv = cutListCsv(buildCutList(p), 'in');
    expect(csv).toBe(
      'Qty,Part,Material,Thickness,Width,Length,Notes\r\n1,"Top, front","3/4"" Plywood","3/4""","12""","24""",\r\n',
    );
  });
});

describe('assemblies in the cut list', () => {
  it('keeps identical parts from different assemblies on separate rows and adds a column', async () => {
    const { createAssembly } = await import('./assembly');
    const p = newProject();
    const mk = (id: string) => ({ id, name: id, material: 'Pine', length: 500, width: 100, thickness: 19, position: [0, 0, 0] as [number, number, number], orientation: ORIENTATIONS.flat });
    p.boards = [mk('a'), mk('b'), mk('c')];
    const { project } = createAssembly(p, ['a', 'b'], 'Vanity');
    const rows = buildCutList(project);
    expect(rows.map((r) => [r.quantity, r.assembly])).toEqual(expect.arrayContaining([[2, 'Vanity'], [1, '']]));
    const csv = cutListCsv(rows, 'mm');
    expect(csv.split('\r\n')[0]).toBe('Qty,Part,Assembly,Material,Thickness,Width,Length,Notes');
    expect(cutListCsv(buildCutList(p), 'mm').split('\r\n')[0]).toBe('Qty,Part,Material,Thickness,Width,Length,Notes');
  });
});
