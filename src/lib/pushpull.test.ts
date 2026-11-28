import { describe, expect, it } from 'vitest';
import { ORIENTATIONS, type Board } from './model';
import { clampPull, faceFrame, parsePull, pullResult, screenPull } from './pushpull';

const board: Board = {
  id: 'b', name: 'Top', material: 'Oak', length: 600, width: 300, thickness: 19,
  position: [100, 0, 50], orientation: ORIENTATIONS.flat,
};

describe('faceFrame', () => {
  it('puts the top face frame on top, pointing up', () => {
    const f = faceFrame(board, { axis: 2, side: 1 });
    expect(f.n).toEqual([0, 1, 0]);
    expect(f.origin[1]).toBe(19);
    expect(f.origin[0]).toBe(100);
  });
});

describe('screenPull', () => {
  it('follows the normal as drawn on screen', () => {
    // 100 mm of travel shows as 50 px straight up the screen.
    expect(screenPull(0, -25, [0, -50], 100, 1)).toBeCloseTo(50);
    expect(screenPull(0, 25, [0, -50], 100, 1)).toBeCloseTo(-50);
    // Sideways mouse movement does nothing.
    expect(screenPull(40, 0, [0, -50], 100, 1)).toBeCloseTo(0);
  });
  it('uses mouse up = out when looking straight down the normal', () => {
    expect(screenPull(0, -10, [2, 1], 100, 1.5)).toBeCloseTo(15);
  });
});

describe('pullResult', () => {
  it('out is an extrude, in is a cut', () => {
    expect(pullResult(50, 19)).toEqual({ kind: 'extrude', distance: 50 });
    expect(pullResult(-6, 19)).toEqual({ kind: 'cut', depth: 6 });
  });
  it('a cut to the far side goes all the way through', () => {
    expect(pullResult(-19, 19)).toEqual({ kind: 'cut', depth: null });
  });
  it('ignores a tiny drag', () => {
    expect(pullResult(0.2, 19)).toBeNull();
  });
  it('clamps to the board and to the job being edited', () => {
    expect(clampPull(-40, 19)).toBe(-19);
    expect(clampPull(30, 19, 'cut')).toBe(0);
    expect(clampPull(-5, 19, 'extrude')).toBe(0);
  });
});

describe('parsePull', () => {
  it('keeps the drag direction for a plain length', () => {
    expect(parsePull('2', 'in', 10)).toBeCloseTo(50.8);
    expect(parsePull('1/2', 'in', -3)).toBeCloseTo(-12.7);
  });
  it('flips direction with a minus sign', () => {
    expect(parsePull('-1/4', 'in', 10)).toBeCloseTo(-6.35);
  });
  it('rejects nonsense', () => {
    expect(parsePull('abc', 'in', 1)).toBeNull();
    expect(parsePull('0', 'in', 1)).toBeNull();
  });
});
