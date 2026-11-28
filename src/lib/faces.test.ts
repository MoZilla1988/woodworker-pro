import { describe, expect, it } from 'vitest';
import {
  cutPrimitive,
  cutSummary,
  extrudeToBoard,
  faceFromNormal,
  facePointWorld,
  newCut,
  worldToFaceUV,
} from './faces';
import { ORIENTATIONS, boardBox, type Board } from './model';

function board(over: Partial<Board> = {}): Board {
  return {
    id: 'b1',
    name: 'Shelf',
    material: '3/4" Plywood',
    length: 600,
    width: 300,
    thickness: 19,
    position: [100, 200, 50],
    orientation: ORIENTATIONS.flat, // length x, width z, thickness y (up)
    cuts: [],
    ...over,
  };
}

describe('faces of a flat shelf', () => {
  const b = board();

  it('finds the top face from an upward normal', () => {
    expect(faceFromNormal(b, [0, 1, 0])).toEqual({ axis: 2, side: 1 });
    expect(faceFromNormal(b, [0, -1, 0])).toEqual({ axis: 2, side: 0 });
    expect(faceFromNormal(b, [-1, 0, 0])).toEqual({ axis: 0, side: 0 });
    expect(faceFromNormal(b, [0, 0, 1])).toEqual({ axis: 1, side: 1 });
  });

  it('maps sketch coordinates on the top face to world and back', () => {
    const top = { axis: 2 as const, side: 1 as const };
    expect(facePointWorld(b, top, 10, 20)).toEqual([110, 219, 70]);
    expect(worldToFaceUV(b, top, [110, 219, 70])).toEqual([10, 20]);
  });
});

describe('cutPrimitive', () => {
  it('pockets down from the top face', () => {
    const b = board();
    const cut = newCut({ axis: 2, side: 1 }, { kind: 'rect', u: 50, v: 40, w: 100, h: 60 }, 6);
    const p = cutPrimitive(b, cut);
    expect(p.kind).toBe('box');
    if (p.kind !== 'box') return;
    expect(p.min).toEqual([50, 13, 40]);
    expect(p.max[0]).toBe(150);
    expect(p.max[1]).toBeCloseTo(19.01);
    expect(p.max[2]).toBe(100);
  });

  it('drills a through hole along the thickness', () => {
    const b = board();
    const cut = newCut({ axis: 2, side: 1 }, { kind: 'circle', u: 30, v: 30, d: 10 }, null);
    const p = cutPrimitive(b, cut);
    expect(p).toMatchObject({ kind: 'cylinder', radius: 5, direction: [0, 1, 0] });
    if (p.kind !== 'cylinder') return;
    expect(p.base[1]).toBeCloseTo(-0.01);
    expect(p.height).toBeCloseTo(19.02);
  });

  it('normalises rectangles drawn right-to-left', () => {
    const cut = newCut({ axis: 2, side: 1 }, { kind: 'rect', u: 100, v: 80, w: -40, h: -30 }, 5);
    expect(cut.shape).toEqual({ kind: 'rect', u: 60, v: 50, w: 40, h: 30 });
  });
});

describe('extrudeToBoard', () => {
  it('stands a new board up off the top face, longest side as length', () => {
    const b = board();
    const top = { axis: 2 as const, side: 1 as const };
    const nb = extrudeToBoard(b, top, { kind: 'rect', u: 0, v: 0, w: 600, h: 19 }, 150, 'Back rail');
    expect(nb).toMatchObject({ length: 600, width: 150, thickness: 19 });
    expect(nb.orientation).toEqual({ length: 'x', width: 'y', thickness: 'z' });
    const box = boardBox(nb);
    expect(box.min).toEqual([100, 219, 50]);
    expect(box.max).toEqual([700, 369, 69]);
  });

  it('extrudes downward from the bottom face', () => {
    const b = board();
    const bottom = { axis: 2 as const, side: 0 as const };
    const nb = extrudeToBoard(b, bottom, { kind: 'rect', u: 0, v: 0, w: 50, h: 50 }, 700, 'Leg');
    const box = boardBox(nb);
    expect(box.min[1]).toBe(200 - 700);
    expect(box.max[1]).toBe(200);
    expect(nb.length).toBe(700);
  });
});

describe('cutSummary', () => {
  it('counts holes, pockets and cutouts', () => {
    const top = { axis: 2 as const, side: 1 as const };
    const b = board({
      cuts: [
        newCut(top, { kind: 'circle', u: 10, v: 10, d: 5 }, null),
        newCut(top, { kind: 'circle', u: 20, v: 10, d: 5 }, 10),
        newCut(top, { kind: 'rect', u: 0, v: 0, w: 10, h: 10 }, 6),
        newCut(top, { kind: 'rect', u: 0, v: 0, w: 10, h: 10 }, null),
      ],
    });
    expect(cutSummary(b)).toBe('2 holes, 1 pocket, 1 cutout');
  });
});
