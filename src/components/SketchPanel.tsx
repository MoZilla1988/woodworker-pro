import { useState } from 'react';
import {
  AXIS_MEASURE,
  extrudeToBoard,
  faceAxes,
  faceLabel,
  faceSize,
  newCut,
  normalizeShape,
} from '../lib/faces';
import type { Board, SketchShape } from '../lib/model';
import type { Action } from '../lib/store';
import { formatLength, type UnitSystem } from '../lib/units';
import { LengthInput } from './LengthInput';
import type { SketchState } from './Viewport';

interface Props {
  board: Board | null;
  boardCount: number;
  sketch: SketchState;
  unit: UnitSystem;
  setSketch: (s: SketchState | null) => void;
  dispatch: (a: Action) => void;
}

const ALONG = ['Along length', 'Along width', 'Along thickness'];

export function SketchPanel({ board, boardCount, sketch, unit, setSketch, dispatch }: Props) {
  const cancel = (
    <button onClick={() => setSketch(null)} title="Esc">
      Cancel
    </button>
  );

  if (!board || !sketch.face) {
    return (
      <aside className="inspector sketch-panel">
        <h2>Sketch</h2>
        <p className="step">
          <strong>Click a face</strong> of any board to draw on it.
        </p>
        <p className="hint">The face lights up blue as you hover over it. The camera turns to look straight at it.</p>
        {boardCount === 0 && <p className="hint">Add a board first, then sketch on it.</p>}
        <div className="row-actions">{cancel}</div>
      </aside>
    );
  }

  const face = sketch.face;
  const [ua, va] = faceAxes(face);
  const [fu, fv] = faceSize(board, face);
  const shape = sketch.shape ? normalizeShape(sketch.shape) : null;
  const setShape = (patch: Partial<SketchShape>) =>
    setSketch({ ...sketch, shape: { ...shape!, ...patch } as SketchShape });

  return (
    <aside className="inspector sketch-panel">
      <h2>Sketch</h2>
      <p className="hint">
        On <strong>{board.name}</strong>, {faceLabel(face).toLowerCase()} ({formatLength(fu, unit)} ×{' '}
        {formatLength(fv, unit)}).{' '}
        <button className="link" onClick={() => setSketch({ ...sketch, boardId: null, face: null, shape: null })}>
          Pick another face
        </button>
      </p>

      <h3>1. Pick a tool</h3>
      <div className="button-grid">
        <button
          className={sketch.tool === 'rect' ? 'active' : ''}
          onClick={() => setSketch({ ...sketch, tool: 'rect', shape: null })}
        >
          ▭ Rectangle
        </button>
        <button
          className={sketch.tool === 'circle' ? 'active' : ''}
          onClick={() => setSketch({ ...sketch, tool: 'circle', shape: null })}
        >
          ◯ Circle
        </button>
      </div>

      <h3>2. Draw it</h3>
      {!shape ? (
        <p className="hint">
          Drag on the blue face to draw a {sketch.tool === 'rect' ? 'rectangle corner to corner' : 'circle from its center'}.
          It snaps to {unit === 'in' ? '1/16"' : '1 mm'}. You can type exact sizes next.
          Right-drag to pan, scroll to zoom.
        </p>
      ) : (
        <>
          <p className="hint">
            Type exact values. Positions are measured from the red <strong>0, 0</strong> corner
            {shape.kind === 'circle' ? ' to the center of the circle' : ''}.
          </p>
          <LengthInput
            label={AXIS_MEASURE[ua]}
            valueMm={shape.u}
            unit={unit}
            onCommit={(u) => setShape({ u })}
          />
          <LengthInput
            label={AXIS_MEASURE[va]}
            valueMm={shape.v}
            unit={unit}
            onCommit={(v) => setShape({ v })}
          />
          {shape.kind === 'rect' ? (
            <>
              <LengthInput label={ALONG[ua]} valueMm={shape.w} unit={unit} min={0.1} onCommit={(w) => setShape({ w })} />
              <LengthInput label={ALONG[va]} valueMm={shape.h} unit={unit} min={0.1} onCommit={(h) => setShape({ h })} />
            </>
          ) : (
            <LengthInput label="Diameter" valueMm={shape.d} unit={unit} min={0.1} onCommit={(d) => setShape({ d })} />
          )}
        </>
      )}

      {shape && (
        <>
          <h3>3. Cut it in or extrude it out</h3>
          <CutForm
            key={`cut-${shape.kind}`}
            shapeKind={shape.kind}
            unit={unit}
            maxDepth={[board.length, board.width, board.thickness][face.axis]}
            onCut={(depth) => {
              dispatch({ type: 'addCut', id: board.id, cut: newCut(face, shape, depth) });
              setSketch({ ...sketch, shape: null });
            }}
          />
          {shape.kind === 'rect' && (
            <ExtrudeForm
              unit={unit}
              defaultMm={board.thickness}
              onExtrude={(distance) => {
                const nb = extrudeToBoard(board, face, shape, distance, `Part ${boardCount + 1}`);
                dispatch({ type: 'addBoard', board: nb });
                setSketch(null);
              }}
            />
          )}
        </>
      )}

      <div className="row-actions">{cancel}</div>
    </aside>
  );
}

function CutForm({
  shapeKind,
  unit,
  maxDepth,
  onCut,
}: {
  shapeKind: 'rect' | 'circle';
  unit: UnitSystem;
  maxDepth: number;
  onCut: (depth: number | null) => void;
}) {
  const [through, setThrough] = useState(shapeKind === 'circle');
  const [depth, setDepth] = useState(Math.min(6.35, maxDepth / 2));
  return (
    <div className="action-box">
      <strong>Cut into this board</strong>
      <span className="hint">{shapeKind === 'circle' ? 'A hole' : 'A pocket, dado, notch or cutout'}</span>
      <label className="check">
        <input type="checkbox" checked={through} onChange={(e) => setThrough(e.target.checked)} />
        All the way through
      </label>
      {!through && <LengthInput label="Depth" valueMm={depth} unit={unit} min={0.1} onCommit={setDepth} />}
      <button className="primary" onClick={() => onCut(through ? null : depth)}>
        Cut
      </button>
    </div>
  );
}

function ExtrudeForm({
  unit,
  defaultMm,
  onExtrude,
}: {
  unit: UnitSystem;
  defaultMm: number;
  onExtrude: (distance: number) => void;
}) {
  const [distance, setDistance] = useState(defaultMm);
  return (
    <div className="action-box">
      <strong>Extrude a new board</strong>
      <span className="hint">Pulls the rectangle straight out of the face as a new part</span>
      <LengthInput label="Distance" valueMm={distance} unit={unit} min={0.1} onCommit={setDistance} />
      <button className="primary" onClick={() => onExtrude(distance)}>
        Extrude
      </button>
    </div>
  );
}
