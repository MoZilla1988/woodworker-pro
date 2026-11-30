import { faceLabel } from '../lib/faces';
import type { Plane, Project } from '../lib/model';
import { isStandardPlane, planeDescription } from '../lib/planes';
import type { Action } from '../lib/store';
import { formatLength, type UnitSystem } from '../lib/units';
import { LengthInput } from './LengthInput';

interface Props {
  project: Project;
  plane: Plane;
  unit: UnitSystem;
  dispatch: (a: Action) => void;
  /** Start a sketch on this plane. */
  onSketch: () => void;
  /** Reopen one of its sketches. */
  onEditSketch: (planeId: string, sketchId: string) => void;
}

/** Side panel for a selected reference plane, like SolidWorks' plane PropertyManager. */
export function PlanePanel({ project, plane, unit, dispatch, onSketch, onEditSketch }: Props) {
  const standard = isStandardPlane(plane);
  const ref = plane.ref;
  const f = (mm: number) => formatLength(mm, unit);
  const step = unit === 'in' ? 4 * 25.4 : 100;
  return (
    <aside className="inspector plane-panel">
      <h2>▱ {plane.name}</h2>
      <p className="hint">{standard ? `One of the three planes through the origin. ${STANDARD_HINT[plane.id] ?? ''}` : `A plane ${planeDescription(project, plane, f, faceLabel)}.`}</p>
      <button className="primary wide" onClick={onSketch} title="Draw on this plane, then extrude the sketch into a new part (S)">
        ✏ Sketch on this plane
      </button>

      {!standard && (
        <>
          <label className="field">
            <span>Name</span>
            <input
              key={plane.id}
              defaultValue={plane.name}
              onBlur={(e) => e.target.value.trim() && e.target.value !== plane.name && dispatch({ type: 'updatePlane', id: plane.id, patch: { name: e.target.value.trim() } })}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          </label>
          {ref.kind !== 'standard' && (ref.kind === 'face' || ref.planeId) && (
            <>
              <LengthInput
                label={ref.kind === 'face' ? 'Offset from the face' : 'Offset'}
                valueMm={ref.offset}
                unit={unit}
                onCommit={(offset) => dispatch({ type: 'setPlaneOffset', id: plane.id, offset })}
              />
              <p className="hint">Type a negative number to put it on the other side. {ref.kind === 'face' ? 'It follows the part when the part moves.' : ''}</p>
            </>
          )}
        </>
      )}

      <button
        className="wide"
        onClick={() => dispatch({ type: 'addPlane', ref: { kind: 'offset', planeId: plane.id, offset: step } })}
        title="A new plane parallel to this one, for sketching higher up or further out"
      >
        ▱ New plane {f(step)} from this one
      </button>

      <h3>Sketches ({plane.sketches?.length ?? 0})</h3>
      {!plane.sketches?.length && <p className="hint">Nothing drawn on this plane yet.</p>}
      <ul className="cut-items">
        {(plane.sketches ?? []).map((s) => (
          <li key={s.id}>
            <button className="link cut-edit" onClick={() => onEditSketch(plane.id, s.id)} title="Open this sketch to change it">
              ✎ {s.name}
            </button>
          </li>
        ))}
      </ul>

      {!standard && (
        <div className="row-actions">
          <button className="danger" onClick={() => dispatch({ type: 'deletePlane', id: plane.id })} title="Delete this plane and its sketches. Parts made from them stay.">
            Delete plane
          </button>
        </div>
      )}
    </aside>
  );
}

const STANDARD_HINT: Record<string, string> = {
  'plane-front': 'It stands upright facing you: draw backs, sides seen from the front, and doors on it.',
  'plane-top': 'It lies flat on the floor: draw tops, shelves and bottoms on it.',
  'plane-right': 'It stands upright, side on: draw cabinet sides on it.',
};

/** Side panel while picking what a new plane is made from. */
export function PlanePickPanel({ unit, onCancel }: { unit: UnitSystem; onCancel: () => void }) {
  return (
    <aside className="inspector plane-panel">
      <h2>▱ New plane</h2>
      <p className="step">
        <strong>Click a plane</strong> to make a new one parallel to it, {unit === 'in' ? '4"' : '100 mm'} away, or <strong>click a face</strong> of a part to make a plane on that face.
      </p>
      <p className="hint">You can type the exact offset next. A plane on a face follows the part when it moves.</p>
      <div className="row-actions">
        <button onClick={onCancel} title="Esc">
          Cancel
        </button>
      </div>
    </aside>
  );
}
