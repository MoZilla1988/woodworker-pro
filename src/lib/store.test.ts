import { describe, expect, it } from 'vitest';
import { newProject, type Board, type Sketch } from './model';
import { reducer, type AppState } from './store';

const base = (): AppState => ({ project: newProject(), past: [], future: [], selectedId: null, unit: 'in' });

describe('adding several things at once', () => {
  it('cuts a sketch with copies as one undo step', () => {
    let s = reducer(base(), { type: 'add' });
    const id = s.project.boards[0].id;
    const sketch: Sketch = {
      id: 'sk1',
      name: 'Sketch 1',
      face: { axis: 2, side: 1 },
      shape: { kind: 'circle', u: 50, v: 37, d: 5 },
      repeat: { countU: 3, stepU: 32, countV: 1, stepV: 0 },
    };
    s = reducer(s, { type: 'cutSketch', id, sketch, depth: 10 });
    expect(s.project.boards[0].sketches).toHaveLength(1);
    expect(s.project.boards[0].cuts).toHaveLength(1);
    expect(s.project.boards[0].cuts![0].sketchId).toBe('sk1');
    s = reducer(s, { type: 'undo' });
    expect(s.project.boards[0].cuts ?? []).toHaveLength(0);
    expect(s.project.boards[0].sketches ?? []).toHaveLength(0);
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
