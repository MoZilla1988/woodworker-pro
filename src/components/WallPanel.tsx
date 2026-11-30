import type { Wall } from '../lib/model';
import type { Action } from '../lib/store';
import { turnedOrientation } from '../lib/model';
import type { UnitSystem } from '../lib/units';
import { LengthInput } from './LengthInput';

interface Props {
  wall: Wall;
  unit: UnitSystem;
  dispatch: (a: Action) => void;
}

/** Side panel for a selected wall: its size and where it stands. */
export function WallPanel({ wall, unit, dispatch }: Props) {
  const update = (patch: Partial<Wall>) => dispatch({ type: 'updateWall', id: wall.id, patch });
  const setPos = (axis: 0 | 1 | 2, mm: number) => {
    const p: [number, number, number] = [...wall.position];
    p[axis] = mm;
    update({ position: p });
  };
  const sideways = wall.orientation.length === 'y' || wall.orientation.thickness === 'x';
  return (
    <aside className="inspector wall-panel">
      <h2>Wall</h2>
      <label className="field">
        <span>Name</span>
        <input
          key={wall.id}
          defaultValue={wall.name}
          onBlur={(e) => e.target.value.trim() && e.target.value !== wall.name && update({ name: e.target.value.trim() })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      </label>
      <p className="hint">
        A wall is not a part: it never shows in the cut list. Parts snap to it when you drag them, and an assembly can be attached to it with a mate.
      </p>
      <h3>Size</h3>
      <LengthInput label="Wide" valueMm={wall.length} unit={unit} min={1} onCommit={(v) => update({ length: v })} />
      <LengthInput label="Tall" valueMm={wall.width} unit={unit} min={1} onCommit={(v) => update({ width: v })} />
      <LengthInput label="Thick" valueMm={wall.thickness} unit={unit} min={1} onCommit={(v) => update({ thickness: v })} />
      <h3>Position</h3>
      <p className="hint">Left, bottom and back corner of the wall. {sideways ? 'This wall runs front to back.' : 'This wall runs left to right.'}</p>
      <LengthInput label="X (right)" valueMm={wall.position[0]} unit={unit} onCommit={(v) => setPos(0, v)} />
      <LengthInput label="Y (up)" valueMm={wall.position[1]} unit={unit} onCommit={(v) => setPos(1, v)} />
      <LengthInput label="Z (toward you)" valueMm={wall.position[2]} unit={unit} onCommit={(v) => setPos(2, v)} />
      <div className="button-grid">
        <button onClick={() => update({ orientation: turnedOrientation(wall.orientation) })} title="Turn the wall to run the other way">
          Turn 90°
        </button>
        <button className="danger" onClick={() => dispatch({ type: 'deleteWall', id: wall.id })}>
          Delete wall
        </button>
      </div>
    </aside>
  );
}
