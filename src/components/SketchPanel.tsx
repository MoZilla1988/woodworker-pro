import { useEffect, useState } from 'react';
import {
  AXIS_MEASURE,
  extrudeToBoard,
  faceAxes,
  faceLabel,
  faceSize,
  newCut,
  normalizeShape,
} from '../lib/faces';
import type { Board, ProfilePoint, SketchShape } from '../lib/model';
import { arcRadius, bulgeForRadius } from '../lib/profile';
import type { Action } from '../lib/store';
import { formatLength, type UnitSystem } from '../lib/units';
import { LengthInput } from './LengthInput';
import type { SketchState, SketchTool } from './Viewport';

interface Props {
  board: Board | null;
  boardCount: number;
  sketch: SketchState;
  unit: UnitSystem;
  setSketch: (s: SketchState | null) => void;
  dispatch: (a: Action) => void;
}

const ALONG = ['Along length', 'Along width', 'Along thickness'];
const SHORT_MEASURE = ['From end', 'From edge', 'From face'];

const TOOLS: { tool: SketchTool; label: string; title: string }[] = [
  { tool: 'rect', label: '▭ Rectangle', title: 'Drag corner to corner' },
  { tool: 'circle', label: '◯ Circle', title: 'Drag from the center' },
  { tool: 'lines', label: '⟋ Lines & arcs', title: 'Click point to point' },
];

export function SketchPanel({ board, boardCount, sketch, unit, setSketch, dispatch }: Props) {
  // Keyboard help for the lines-and-arcs tool: A = arc, L = line,
  // Enter = close the shape, Backspace = remove the last point.
  useEffect(() => {
    const d = sketch.draft;
    if (sketch.tool !== 'lines') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea')) return;
      const k = e.key.toLowerCase();
      if (k === 'a') setSketch({ ...sketch, draft: { ...(d ?? { points: [], arcEnd: null }), arc: true } });
      else if (k === 'l') setSketch({ ...sketch, draft: { ...(d ?? { points: [], arcEnd: null }), arc: false, arcEnd: null } });
      else if (k === 'enter' && d && d.points.length >= 3) closeDraft();
      else if (k === 'backspace' && d) {
        e.preventDefault();
        removeLastPoint();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const closeDraft = () => {
    const d = sketch.draft;
    if (!d || d.points.length < 3) return;
    setSketch({ ...sketch, draft: undefined, shape: { kind: 'profile', points: d.points } });
  };
  const removeLastPoint = () => {
    const d = sketch.draft;
    if (!d) return;
    if (d.arcEnd) return setSketch({ ...sketch, draft: { ...d, arcEnd: null } });
    const points = d.points.slice(0, -1).map((p, i, all) => (i === all.length - 1 ? { u: p.u, v: p.v } : p));
    setSketch({ ...sketch, draft: points.length ? { ...d, points } : undefined });
  };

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
  const setShape = (next: SketchShape) => setSketch({ ...sketch, shape: next });
  const draft = sketch.draft;

  return (
    <aside className="inspector sketch-panel">
      <h2>Sketch</h2>
      <p className="hint">
        On <strong>{board.name}</strong>, {faceLabel(face).toLowerCase()} ({formatLength(fu, unit)} ×{' '}
        {formatLength(fv, unit)}).{' '}
        <button className="link" onClick={() => setSketch({ ...sketch, boardId: null, face: null, shape: null, draft: undefined })}>
          Pick another face
        </button>
      </p>

      <h3>1. Pick a tool</h3>
      <div className="tool-list">
        {TOOLS.map((t) => (
          <button
            key={t.tool}
            className={sketch.tool === t.tool ? 'active' : ''}
            title={t.title}
            onClick={() => setSketch({ ...sketch, tool: t.tool, shape: null, draft: undefined })}
          >
            {t.label}
          </button>
        ))}
      </div>

      <h3>2. Draw it</h3>
      {!shape && sketch.tool === 'lines' && (
        <>
          <p className="hint">
            {!draft
              ? 'Click to place the first point, then click each corner.'
              : draft.arc
                ? draft.arcEnd
                  ? 'Move to bend the arc, then click to set it.'
                  : 'Click where the arc ends.'
                : 'Click the next corner.'}{' '}
            Click the green start point (or press Enter) to close the shape.
          </p>
          <div className="segmented wide-seg" role="group" aria-label="Next segment">
            <button
              className={!draft?.arc ? 'active' : ''}
              onClick={() => setSketch({ ...sketch, draft: { ...(draft ?? { points: [] }), arc: false, arcEnd: null } })}
              title="L"
            >
              Line
            </button>
            <button
              className={draft?.arc ? 'active' : ''}
              onClick={() => setSketch({ ...sketch, draft: { ...(draft ?? { points: [], arcEnd: null }), arc: true } })}
              title="A"
            >
              Arc
            </button>
          </div>
          <div className="row-actions tight">
            <button disabled={!draft} onClick={removeLastPoint} title="Backspace">
              Undo point
            </button>
            <button className="primary" disabled={!draft || draft.points.length < 3} onClick={closeDraft} title="Enter">
              Close shape
            </button>
          </div>
          <p className="hint">Keys: L line, A arc, Enter close, Backspace undo point. Snaps to {unit === 'in' ? '1/16"' : '1 mm'}.</p>
        </>
      )}
      {!shape && sketch.tool !== 'lines' && (
        <p className="hint">
          Drag on the blue face to draw a {sketch.tool === 'rect' ? 'rectangle corner to corner' : 'circle from its center'}.
          It snaps to {unit === 'in' ? '1/16"' : '1 mm'}. You can type exact sizes next.
          Right-drag to pan, scroll to zoom.
        </p>
      )}
      {shape && (
        <>
          <p className="hint">
            Type exact values. Positions are measured from the red <strong>0, 0</strong> corner
            {shape.kind === 'circle' ? ' to the center of the circle' : ''}.
          </p>
          {shape.kind === 'rect' && (
            <>
              <LengthInput label={AXIS_MEASURE[ua]} valueMm={shape.u} unit={unit} onCommit={(u) => setShape({ ...shape, u })} />
              <LengthInput label={AXIS_MEASURE[va]} valueMm={shape.v} unit={unit} onCommit={(v) => setShape({ ...shape, v })} />
              <LengthInput label={ALONG[ua]} valueMm={shape.w} unit={unit} min={0.1} onCommit={(w) => setShape({ ...shape, w })} />
              <LengthInput label={ALONG[va]} valueMm={shape.h} unit={unit} min={0.1} onCommit={(h) => setShape({ ...shape, h })} />
              <LengthInput
                label="Corner radius"
                valueMm={shape.r ?? 0}
                unit={unit}
                min={0}
                onCommit={(r) => setShape({ ...shape, r: Math.min(r, shape.w / 2, shape.h / 2) })}
              />
            </>
          )}
          {shape.kind === 'circle' && (
            <>
              <LengthInput label={AXIS_MEASURE[ua]} valueMm={shape.u} unit={unit} onCommit={(u) => setShape({ ...shape, u })} />
              <LengthInput label={AXIS_MEASURE[va]} valueMm={shape.v} unit={unit} onCommit={(v) => setShape({ ...shape, v })} />
              <LengthInput label="Diameter" valueMm={shape.d} unit={unit} min={0.1} onCommit={(d) => setShape({ ...shape, d })} />
            </>
          )}
          {shape.kind === 'profile' && (
            <PointTable
              points={shape.points}
              unit={unit}
              uLabel={SHORT_MEASURE[ua]}
              vLabel={SHORT_MEASURE[va]}
              onChange={(points) => setShape({ kind: 'profile', points })}
            />
          )}
          <button className="link" onClick={() => setSketch({ ...sketch, shape: null, draft: undefined })}>
            Erase and redraw
          </button>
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
          <ExtrudeForm
            unit={unit}
            defaultMm={board.thickness}
            onExtrude={(distance) => {
              const nb = extrudeToBoard(board, face, shape, distance, `Part ${boardCount + 1}`);
              dispatch({ type: 'addBoard', board: nb });
              setSketch(null);
            }}
          />
        </>
      )}

      <div className="row-actions">{cancel}</div>
    </aside>
  );
}

/** Editable corners of a lines-and-arcs outline, with arc radii. */
function PointTable({
  points,
  unit,
  uLabel,
  vLabel,
  onChange,
}: {
  points: ProfilePoint[];
  unit: UnitSystem;
  uLabel: string;
  vLabel: string;
  onChange: (points: ProfilePoint[]) => void;
}) {
  const set = (i: number, patch: Partial<ProfilePoint>) =>
    onChange(points.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  return (
    <table className="point-table">
      <thead>
        <tr>
          <th>#</th>
          <th>{uLabel}</th>
          <th>{vLabel}</th>
          <th>Then</th>
        </tr>
      </thead>
      <tbody>
        {points.map((p, i) => {
          const n = points[(i + 1) % points.length];
          const a: [number, number] = [p.u, p.v];
          const b: [number, number] = [n.u, n.v];
          return (
            <tr key={i}>
              <td>{i + 1}</td>
              <td>
                <LengthInput bare label={`Point ${i + 1} ${uLabel}`} valueMm={p.u} unit={unit} onCommit={(u) => set(i, { u })} />
              </td>
              <td>
                <LengthInput bare label={`Point ${i + 1} ${vLabel}`} valueMm={p.v} unit={unit} onCommit={(v) => set(i, { v })} />
              </td>
              <td>
                {p.bulge ? (
                  <span className="arc-cell" title="Arc radius">
                    R
                    <LengthInput
                      bare
                      label={`Arc ${i + 1} radius`}
                      valueMm={arcRadius(a, b, p.bulge)}
                      unit={unit}
                      min={0.1}
                      onCommit={(r) => set(i, { bulge: bulgeForRadius(a, b, r, p.bulge!) })}
                    />
                  </span>
                ) : (
                  <span className="hint">line</span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function CutForm({
  shapeKind,
  unit,
  maxDepth,
  onCut,
}: {
  shapeKind: SketchShape['kind'];
  unit: UnitSystem;
  maxDepth: number;
  onCut: (depth: number | null) => void;
}) {
  const [through, setThrough] = useState(shapeKind === 'circle');
  const [depth, setDepth] = useState(Math.min(6.35, maxDepth / 2));
  return (
    <div className="action-box">
      <strong>Cut into this board</strong>
      <span className="hint">
        {shapeKind === 'circle' ? 'A hole' : shapeKind === 'rect' ? 'A pocket, dado, notch or cutout' : 'A pocket or cutout in this shape'}
      </span>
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
      <span className="hint">Pulls the shape straight out of the face as a new part</span>
      <LengthInput label="Distance" valueMm={distance} unit={unit} min={0.1} onCommit={setDistance} />
      <button className="primary" onClick={() => onExtrude(distance)}>
        Extrude
      </button>
    </div>
  );
}
