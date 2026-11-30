import { useEffect, useState } from 'react';
import {
  AXIS_MEASURE,
  faceAxes,
  faceLabel,
  faceSize,
  normalizeShape,
} from '../lib/faces';
import type { Board, ProfilePoint, Project, SketchShape } from '../lib/model';
import { clampRepeat, copiesOverlap, defaultRepeat, evenStep, repeatFits, repeatShape, shapeBounds, type Repeat } from '../lib/pattern';
import { arcRadius, bulgeForRadius } from '../lib/profile';
import type { Action } from '../lib/store';
import { formatLength, type UnitSystem } from '../lib/units';
import { LengthInput } from './LengthInput';
import { isPlane } from '../lib/planes';
import { worldIndexOf } from '../lib/faces';
import { applyCut, applyDone, applyExtrude, isSaved, usesOf } from './sketchActions';
import type { SketchState, SketchTool } from './Viewport';

interface Props {
  board: Board | null;
  project: Project;
  sketch: SketchState;
  unit: UnitSystem;
  setSketch: (s: SketchState | null) => void;
  dispatch: (a: Action) => void;
}

const ALONG = ['Along length', 'Along width', 'Along thickness'];
const SHORT_MEASURE = ['From end', 'From edge', 'From face'];
const WORLD_LETTER = ['X', 'Y', 'Z'];

const TOOLS: { tool: SketchTool; label: string; title: string }[] = [
  { tool: 'rect', label: '▭ Rectangle', title: 'Drag corner to corner' },
  { tool: 'circle', label: '◯ Circle', title: 'Drag from the center' },
  { tool: 'lines', label: '⟋ Lines & arcs', title: 'Click point to point' },
];

export function SketchPanel({ board, project, sketch, unit, setSketch, dispatch }: Props) {
  const boardCount = project.boards.length;
  const saved = !!board && isSaved(board, sketch);
  const uses = usesOf(project, sketch);
  const cutOnly = !!uses.cut;
  const extrudeOnly = uses.extruded.length > 0;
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
    <button onClick={() => setSketch(null)} title={saved ? 'Esc. Leaves the sketch as it was' : 'Esc. Throws this sketch away'}>
      Cancel
    </button>
  );

  if (!board || !sketch.face) {
    return (
      <aside className="inspector sketch-panel">
        <h2>Sketch</h2>
        <p className="step">
          <strong>Click a plane</strong> to draw a new part in free space, or <strong>click a face</strong> of a board to draw on it.
        </p>
        <p className="hint">
          The Front, Top and Right planes go through the origin, like in SolidWorks. What you click lights up blue, and the camera turns to look straight at it.
          To sketch somewhere else, make a plane first with <strong>▱ Plane</strong>.
        </p>
        {boardCount === 0 && <p className="hint">Start on the Front plane for a back or a side, or the Top plane for a shelf or top.</p>}
        <div className="row-actions">{cancel}</div>
      </aside>
    );
  }

  const face = sketch.face;
  const [ua, va] = faceAxes(face);
  const [fu, fv] = faceSize(board, face);
  const onPlane = isPlane(board);
  // On a plane, places are measured along the world axes from the plane's 0, 0.
  const letter = (a: number) => WORLD_LETTER[worldIndexOf(board, a)];
  const posLabel = (a: number) => (onPlane ? `${letter(a)} from 0` : AXIS_MEASURE[a]);
  const sizeLabel = (a: number) => (onPlane ? `Size in ${letter(a)}` : ALONG[a]);
  const shortLabel = (a: number) => (onPlane ? letter(a) : SHORT_MEASURE[a]);
  const shape = sketch.shape ? normalizeShape(sketch.shape) : null;
  const setShape = (next: SketchShape) => setSketch({ ...sketch, shape: next });
  const draft = sketch.draft;
  const copies = shape ? repeatShape(shape, sketch.repeat) : [];

  const editing = saved;

  return (
    <aside className="inspector sketch-panel">
      <h2>{editing ? `Edit ${sketch.name}` : sketch.name ?? 'Sketch'}</h2>
      {editing && (cutOnly || extrudeOnly) && (
        <p className="edit-note">
          Change the sketch, copies or {cutOnly ? 'depth' : 'distance'}, then click <strong>Update</strong>. The part rebuilds.
        </p>
      )}
      {editing && !cutOnly && !extrudeOnly && (
        <p className="edit-note">This sketch is not used yet. Change it, then cut it in, extrude it out, or click <strong>Done</strong> to keep it.</p>
      )}
      <p className="hint">
        {onPlane ? (
          <>
            On the <strong>{board.name}</strong>. Draw anywhere; the red dot is 0, 0{fu > 1 ? ' (the corner of the face it sits on)' : ' (the origin)'}.{' '}
          </>
        ) : (
          <>
            On <strong>{board.name}</strong>, {faceLabel(face).toLowerCase()} ({formatLength(fu, unit)} × {formatLength(fv, unit)}).{' '}
          </>
        )}
        {!editing && (
          <button className="link" onClick={() => setSketch({ ...sketch, boardId: null, face: null, shape: null, draft: undefined })}>
            {onPlane ? 'Pick another plane or face' : 'Pick another face'}
          </button>
        )}
      </p>

      <h3>1. Pick a tool</h3>
      <div className="tool-list">
        {TOOLS.map((t) => (
          <button
            key={t.tool}
            className={sketch.tool === t.tool ? 'active' : ''}
            title={t.title}
            onClick={() => setSketch({ ...sketch, tool: t.tool, shape: null, draft: undefined, repeat: undefined })}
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
          <p className="hint">
            Keys: L line, A arc, Enter close, Backspace undo point. Snaps to corners, edges, midpoints, other sketches and crossing lines,
            otherwise to {unit === 'in' ? '1/16"' : '1 mm'}.
          </p>
        </>
      )}
      {!shape && sketch.tool !== 'lines' && (
        <p className="hint">
          Drag on the {onPlane ? 'plane' : 'blue face'} to draw a {sketch.tool === 'rect' ? 'rectangle corner to corner' : 'circle from its center'}.
          It snaps to corners, edges, midpoints, other sketches and crossing lines, otherwise to {unit === 'in' ? '1/16"' : '1 mm'}.
          You can type exact sizes next. Right-drag to pan, scroll to zoom.
        </p>
      )}
      {shape && (
        <>
          <p className="hint">
            Type exact values. Positions are measured from the red <strong>0, 0</strong> {onPlane ? 'point' : 'corner'}
            {shape.kind === 'circle' ? ' to the center of the circle' : ''}.
          </p>
          {shape.kind === 'rect' && (
            <>
              <LengthInput label={posLabel(ua)} valueMm={shape.u} unit={unit} onCommit={(u) => setShape({ ...shape, u })} />
              <LengthInput label={posLabel(va)} valueMm={shape.v} unit={unit} onCommit={(v) => setShape({ ...shape, v })} />
              <LengthInput label={sizeLabel(ua)} valueMm={shape.w} unit={unit} min={0.1} onCommit={(w) => setShape({ ...shape, w })} />
              <LengthInput label={sizeLabel(va)} valueMm={shape.h} unit={unit} min={0.1} onCommit={(h) => setShape({ ...shape, h })} />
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
              <LengthInput label={posLabel(ua)} valueMm={shape.u} unit={unit} onCommit={(u) => setShape({ ...shape, u })} />
              <LengthInput label={posLabel(va)} valueMm={shape.v} unit={unit} onCommit={(v) => setShape({ ...shape, v })} />
              <LengthInput label="Diameter" valueMm={shape.d} unit={unit} min={0.1} onCommit={(d) => setShape({ ...shape, d })} />
            </>
          )}
          {shape.kind === 'profile' && (
            <PointTable
              points={shape.points}
              unit={unit}
              uLabel={shortLabel(ua)}
              vLabel={shortLabel(va)}
              onChange={(points) => setShape({ kind: 'profile', points })}
            />
          )}
          <button className="link" onClick={() => setSketch({ ...sketch, shape: null, draft: undefined, repeat: undefined })}>
            Erase and redraw
          </button>
        </>
      )}

      {shape && (
        <>
          <h3>3. Repeat it <span className="optional">(optional)</span></h3>
          <RepeatForm
            shape={shape}
            repeat={sketch.repeat}
            faceSize={[fu, fv]}
            uName={onPlane ? letter(ua) : ALONG[ua].replace('Along ', '')}
            vName={onPlane ? letter(va) : ALONG[va].replace('Along ', '')}
            free={onPlane && fu < 1}
            unit={unit}
            onChange={(repeat) => setSketch({ ...sketch, repeat })}
          />
          <h3>4. {onPlane ? 'Extrude it into a new part' : cutOnly ? 'Cut it in' : extrudeOnly ? 'Extrude it out' : 'Cut it in or extrude it out'}</h3>
          <p className="hint pull-hint">
            <strong>Quickest:</strong> drag the ↕ arrow on the sketch.{' '}
            {onPlane
              ? 'Drag either way: the part grows out of that side of the plane.'
              : cutOnly
                ? 'Drag to change the depth.'
                : extrudeOnly
                  ? 'Drag to change the distance.'
                  : 'Up pulls it out as a new part, down cuts it in.'}{' '}
            Then type an exact length and press Enter. Or use the boxes below.
          </p>
          {!extrudeOnly && !onPlane && (
            <CutForm
              key={`cut-${shape.kind}`}
              shapeKind={shape.kind}
              copies={copies.length}
              unit={unit}
              maxDepth={[board.length, board.width, board.thickness][face.axis]}
              initialDepth={uses.cut ? uses.cut.depth : undefined}
              updating={cutOnly}
              onCut={(depth) => applyCut({ project, board, sketch, dispatch, setSketch }, depth)}
            />
          )}
          {!cutOnly && (
            <ExtrudeForm
              unit={unit}
              defaultMm={extrudeOnly ? uses.extruded[0].source!.distance : onPlane ? (unit === 'in' ? 19.05 : 18) : board.thickness}
              copies={copies.length}
              updating={extrudeOnly}
              plane={onPlane ? { material: board.material, materials: project.materials.map((m) => m.name), setMaterial: (material) => dispatch({ type: 'updatePlane', id: board.id, patch: { material } }) } : undefined}
              onExtrude={(distance) => applyExtrude({ project, board, sketch, dispatch, setSketch }, distance)}
            />
          )}
        </>
      )}
      {editing && (
        <button
          className="danger wide"
          onClick={() => {
            dispatch({ type: 'deleteSketch', id: board.id, sketchId: sketch.sketchId! });
            setSketch(null);
          }}
        >
          {cutOnly ? 'Delete sketch and its cut' : extrudeOnly ? `Delete sketch and ${uses.extruded.length > 1 ? 'its parts' : 'its part'}` : 'Delete sketch'}
        </button>
      )}

      <div className="row-actions">
        <button
          className={shape ? 'primary' : ''}
          disabled={!shape}
          title={shape ? (editing ? 'Keep the changes without cutting or extruding' : 'Keep the sketch for later without cutting or extruding') : 'Draw a shape first'}
          onClick={() => applyDone({ project, board, sketch, dispatch, setSketch })}
        >
          Done
        </button>
        {cancel}
      </div>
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
  copies,
  unit,
  maxDepth,
  initialDepth,
  updating,
  onCut,
}: {
  shapeKind: SketchShape['kind'];
  copies: number;
  unit: UnitSystem;
  maxDepth: number;
  /** Current depth when editing a cut (null = through). */
  initialDepth?: number | null;
  updating?: boolean;
  onCut: (depth: number | null) => void;
}) {
  const [through, setThrough] = useState(initialDepth !== undefined ? initialDepth === null : shapeKind === 'circle');
  const [depth, setDepth] = useState(initialDepth ?? Math.min(6.35, maxDepth / 2));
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
        {updating ? 'Update cut' : copies > 1 ? `Cut all ${copies}` : 'Cut'}
      </button>
    </div>
  );
}

function ExtrudeForm({
  unit,
  defaultMm,
  copies,
  updating,
  plane,
  onExtrude,
}: {
  unit: UnitSystem;
  defaultMm: number;
  copies: number;
  updating?: boolean;
  /** Set when sketching on a plane: the new part's material, and a reverse switch. */
  plane?: { material: string; materials: string[]; setMaterial: (m: string) => void };
  onExtrude: (distance: number) => void;
}) {
  const [distance, setDistance] = useState(Math.abs(defaultMm));
  const [reverse, setReverse] = useState(defaultMm < 0);
  return (
    <div className="action-box">
      <strong>{plane ? 'Extrude a new part' : 'Extrude a new board'}</strong>
      <span className="hint">
        {plane
          ? copies > 1
            ? `Each copy becomes a part as thick as the distance (${copies} parts)`
            : 'The shape becomes a part as thick as the distance. Its longest side is the length, with the grain.'
          : copies > 1
            ? `Pulls each copy straight out of the face as a new part (${copies} parts)`
            : 'Pulls the shape straight out of the face as a new part'}
      </span>
      <LengthInput label={plane ? 'Thickness' : 'Distance'} valueMm={distance} unit={unit} min={0.1} onCommit={setDistance} />
      {plane && (
        <>
          <label className="check" title="Grow the part out of the other side of the plane">
            <input type="checkbox" checked={reverse} onChange={(e) => setReverse(e.target.checked)} />
            Reverse direction
          </label>
          <label className="field">
            <span>Material</span>
            <select value={plane.material} onChange={(e) => plane.setMaterial(e.target.value)}>
              {plane.materials.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
        </>
      )}
      <button className="primary" onClick={() => onExtrude(reverse ? -distance : distance)}>
        {updating ? 'Update extrude' : copies > 1 ? `Extrude all ${copies}` : 'Extrude'}
      </button>
    </div>
  );
}

/** Copies of the shape in a row, or a grid of rows, with a spacing. */
function RepeatForm({
  shape,
  repeat,
  faceSize,
  uName,
  vName,
  unit,
  free = false,
  onChange,
}: {
  shape: SketchShape;
  repeat: Repeat | undefined;
  faceSize: [number, number];
  uName: string;
  vName: string;
  unit: UnitSystem;
  /** On a plane with no edges: nothing to spread across or run off. */
  free?: boolean;
  onChange: (r: Repeat | undefined) => void;
}) {
  if (!repeat) {
    return (
      <div className="repeat-off">
        <button onClick={() => onChange({ ...defaultRepeat(shape), countU: 2 })} title="Copy the shape in a row or grid on this face">
          ⧉ Make copies
        </button>
        <span className="hint">For shelf-pin holes, rows of dados, slats and the like.</span>
      </div>
    );
  }
  const r = clampRepeat(repeat);
  const [u0, v0, u1, v1] = shapeBounds(shape);
  const set = (patch: Partial<Repeat>) => onChange(clampRepeat({ ...r, ...patch }));
  const total = r.countU * r.countV;
  const fits = free || repeatFits(shape, r, faceSize[0], faceSize[1]);
  const overlap = copiesOverlap(shape, r);
  return (
    <div className="action-box repeat-box">
      <CountInput label={`Copies along ${uName}`} value={r.countU} onCommit={(countU) => set({ countU })} />
      {r.countU > 1 && (
        <div className={`spacing-row${free ? ' free' : ''}`}>
          <LengthInput label="Spacing" valueMm={r.stepU} unit={unit} min={0.1} onCommit={(stepU) => set({ stepU })} />
          <button
            className="link"
            title={`Spread the copies evenly along the ${uName}, same margin at both ends`}
            onClick={() => set({ stepU: Math.max(0.1, evenStep(u0, u1 - u0, faceSize[0], r.countU)) })}
          >
            Spread evenly
          </button>
        </div>
      )}
      <CountInput label={`Rows along ${vName}`} value={r.countV} onCommit={(countV) => set({ countV })} />
      {r.countV > 1 && (
        <div className={`spacing-row${free ? ' free' : ''}`}>
          <LengthInput label="Row spacing" valueMm={r.stepV} unit={unit} min={0.1} onCommit={(stepV) => set({ stepV })} />
          <button
            className="link"
            title={`Spread the rows evenly along the ${vName}, same margin at both ends`}
            onClick={() => set({ stepV: Math.max(0.1, evenStep(v0, v1 - v0, faceSize[1], r.countV)) })}
          >
            Spread evenly
          </button>
        </div>
      )}
      <span className="hint">
        {total} in total. Spacing is from one copy to the same spot on the next. The first copy is the one you drew.
      </span>
      {!fits && <span className="warn">Some copies run off the face. Fewer copies or a smaller spacing will fix it.</span>}
      {overlap && <span className="warn">Copies overlap. Make the spacing bigger than the shape.</span>}
      <button className="link" onClick={() => onChange(undefined)}>
        No copies
      </button>
    </div>
  );
}

/** A whole-number box for how many copies. */
function CountInput({ label, value, onCommit }: { label: string; value: number; onCommit: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Math.round(Number(text));
    if (Number.isFinite(n) && n >= 1) onCommit(n);
    else setText(String(value));
  };
  return (
    <label className="field">
      <span>{label}</span>
      <div className="length-box">
        <input
          aria-label={label}
          type="number"
          min={1}
          step={1}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
        <em>×</em>
      </div>
    </label>
  );
}
