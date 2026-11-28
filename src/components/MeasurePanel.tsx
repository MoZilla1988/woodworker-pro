import { MEASURE_LABELS, measureText, type Dimension, type MeasurePoint } from '../lib/measure';
import type { Project } from '../lib/model';
import type { Action } from '../lib/store';
import type { UnitSystem } from '../lib/units';

/** The tape measure in progress: the first point once it is clicked, and what the cursor is over. */
export interface MeasureState {
  from: MeasurePoint | null;
  hover: MeasurePoint | null;
}

interface Props {
  project: Project;
  measure: MeasureState;
  unit: UnitSystem;
  dispatch: (a: Action) => void;
  onDone: () => void;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** Side panel while measuring: the live reading and the dimensions kept on screen. */
export function MeasurePanel({ project, measure, unit, dispatch, onDone }: Props) {
  const dims: Dimension[] = project.dimensions ?? [];
  const { from, hover } = measure;
  const live = from && hover ? measureText(from.p, hover.p, unit) : null;
  return (
    <aside className="inspector measure-panel">
      <h2>Tape measure</h2>
      {!from ? (
        <p className="hint">
          Click a point on any board to start measuring. The cursor snaps to corners, edge midpoints, face centres and edges.
        </p>
      ) : (
        <p className="hint">Now click the second point. The distance is kept on screen as a dimension.</p>
      )}
      <div className="measure-reading" aria-live="polite">
        {live ? (
          <>
            <div className="measure-total">{live.total}</div>
            {live.parts && <div className="measure-parts">{live.parts}</div>}
          </>
        ) : (
          <div className="measure-total muted">{hover ? MEASURE_LABELS[hover.kind] : '—'}</div>
        )}
      </div>
      <h3>Dimensions on screen</h3>
      {dims.length === 0 ? (
        <p className="hint">None yet. Each measurement you finish stays on screen until you remove it.</p>
      ) : (
        <ul className="dim-list">
          {dims.map((d, i) => {
            const t = measureText(d.a, d.b, unit);
            return (
              <li key={d.id}>
                <span className="dim-name">
                  {i + 1}. {t.total}
                  {t.parts && <span className="tree-note"> · {t.parts}</span>}
                </span>
                <button className="danger small" onClick={() => dispatch({ type: 'removeDimension', id: d.id })} title="Remove this dimension">
                  Remove
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="row-actions">
        <button onClick={onDone}>Done</button>
        <button className="danger" disabled={dims.length === 0} onClick={() => dispatch({ type: 'clearDimensions' })}>
          Clear all
        </button>
      </div>
      <p className="hint" style={{ marginTop: 12 }}>
        Press <strong>M</strong> to start measuring any time, and <strong>Esc</strong> to stop. Dimensions are saved with the project and can be undone with {isMac ? '⌘' : 'Ctrl+'}Z.
      </p>
    </aside>
  );
}
