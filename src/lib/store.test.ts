import { describe, expect, it } from 'vitest';
import { newProject, type Board, type Cut } from './model';
import { reducer, type AppState } from './store';

const base = (): AppState => ({ project: newProject(), past: [], future: [], selectedId: null, unit: 'in' });

describe('adding several things at once', () => {
  it('adds all cuts as one undo step', () => {
    let s = reducer(base(), { type: 'add' });
    const id = s.project.boards[0].id;
    const cuts: Cut[] = [0, 1, 2].map((i) => ({
      id: `c${i}`,
      face: { axis: 2, side: 1 },
      shape: { kind: 'circle', u: 50 + i * 32, v: 37, d: 5 },
      depth: 10,
    }));
    s = reducer(s, { type: 'addCuts', id, cuts });
    expect(s.project.boards[0].cuts).toHaveLength(3);
    s = reducer(s, { type: 'undo' });
    expect(s.project.boards[0].cuts ?? []).toHaveLength(0);
  });

  it('adds all boards as one undo step and selects the first', () => {
    let s = base();
    const mk = (id: string): Board => ({
      id, name: id, material: 'Oak', length: 100, width: 20, thickness: 20,
      position: [0, 0, 0], orientation: { length: 'x', width: 'z', thickness: 'y' },
    });
    s = reducer(s, { type: 'addBoards', boards: [mk('a'), mk('b')] });
    expect(s.project.boards.map((b) => b.id)).toEqual(['a', 'b']);
    expect(s.selectedId).toBe('a');
    s = reducer(s, { type: 'undo' });
    expect(s.project.boards).toHaveLength(0);
  });
});
