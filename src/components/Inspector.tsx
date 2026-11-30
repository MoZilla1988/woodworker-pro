import { assemblyPath } from '../lib/assembly';
import { cutCopies, faceLabel } from '../lib/faces';
import { ORIENTATIONS, boardBox, type Board, type Cut, type Project } from '../lib/model';
import { qToEuler } from '../lib/quat';
import type { Action } from '../lib/store';
import { formatLength, type UnitSystem } from '../lib/units';
import { LengthInput } from './LengthInput';

interface Props {
  project: Project;
  board: Board | null;
  unit: UnitSystem;
  dispatch: (a: Action) => void;
  onSketch: () => void;
  onEditCut: (boardId: string, cutId: string) => void;
  onEditExtrude: (boardId: string) => void;
  /** Turn on the Rotate tool for this part. */
  onRotate: () => void;
  /** Select something else (the part's assembly). */
  onSelect: (id: string) => void;
}

const ORIENTATION_LABELS: Record<string, string> = {
  flat: 'Lay flat',
  side: 'Side panel',
  back: 'Back / apron',
  leg: 'Upright',
};

export function Inspector({ project, board, unit, dispatch, onSketch, onEditCut, onEditExtrude, onRotate, onSelect }: Props) {
  if (!board) {
    return (
      <aside className="inspector empty">
        <h2>Part</h2>
        <p>Select a board to edit it, or click <strong>Add board</strong>.</p>
        <p className="hint">
          Drag the arrows to move a board. It snaps to the faces of nearby boards and to the floor.
          Click <strong>🔄 Rotate</strong> (or press R) to turn a part or an assembly to any angle.
          Orbit with the left mouse button or one-finger trackpad drag, pan with right-drag or two
          fingers, zoom with the wheel or pinch.
        </p>
      </aside>
    );
  }

  const update = (patch: Partial<Board>) => dispatch({ type: 'update', id: board.id, patch });
  // Position is the left, bottom, back corner of the box around the part, so
  // it reads the same whether or not the part is turned.
  const box = boardBox(board);
  const setPos = (axis: 0 | 1 | 2, mm: number) => {
    const p: [number, number, number] = [...board.position];
    p[axis] += mm - box.min[axis];
    update({ position: p });
  };
  const euler = board.rotation ? qToEuler(board.rotation) : null;
  const asm = board.assemblyId ? project.assemblies?.find((a) => a.id === board.assemblyId) : undefined;
  const currentOrientation = Object.entries(ORIENTATIONS).find(
    ([, o]) =>
      o.length === board.orientation.length &&
      o.width === board.orientation.width &&
      o.thickness === board.orientation.thickness,
  )?.[0];

  return (
    <aside className="inspector">
      <h2>Part</h2>
      <label className="field">
        <span>Name</span>
        <input
          key={board.id}
          defaultValue={board.name}
          onBlur={(e) => e.target.value.trim() && e.target.value !== board.name && update({ name: e.target.value.trim() })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      </label>
      <label className="field">
        <span>Material</span>
        <select value={board.material} onChange={(e) => update({ material: e.target.value })}>
          <optgroup label="Sheet goods">
            {project.materials.filter((m) => m.kind === 'sheet').map((m) => (
              <option key={m.name}>{m.name}</option>
            ))}
          </optgroup>
          <optgroup label="Solid wood">
            {project.materials.filter((m) => m.kind === 'solid').map((m) => (
              <option key={m.name}>{m.name}</option>
            ))}
          </optgroup>
        </select>
      </label>

      <label className="field">
        <span>Assembly</span>
        <select
          value={board.assemblyId && project.assemblies?.some((a) => a.id === board.assemblyId) ? board.assemblyId : ''}
          onChange={(e) => {
            if (e.target.value === '__new') dispatch({ type: 'createAssembly', boardIds: [board.id] });
            else dispatch({ type: 'setPartAssembly', boardId: board.id, assemblyId: e.target.value || null });
          }}
          title="The assembly this part belongs to"
        >
          <option value="">None (loose part)</option>
          {(project.assemblies ?? []).map((a) => (
            <option key={a.id} value={a.id}>
              {assemblyPath(project, a.id)}
            </option>
          ))}
          <option value="__new">New assembly…</option>
        </select>
      </label>
      {asm && (
        <div className="fix-row">
          <span className={`dof${board.fixed ? ' fixed' : ''}`}>{board.fixed ? '(f) Fixed' : '(-) Floating'}</span>
          <button
            onClick={() => dispatch({ type: 'setFixed', id: board.id, fixed: !board.fixed })}
            title={board.fixed ? 'Let mates and the arrows move this part' : 'Keep this part where it is; mates move the other parts to it'}
          >
            {board.fixed ? 'Float' : 'Fix'}
          </button>
          {board.fixed && (
            <button className="link" onClick={() => onSelect(asm.id)} title="Select the whole assembly to move or turn it">
              Move the assembly
            </button>
          )}
        </div>
      )}
      {asm && board.fixed && <p className="hint">A fixed part stays put: mates move the other parts to it. Click Float to drag or turn it on its own.</p>}

      <h3>Size</h3>
      <p className="hint">
        Length always runs with the grain. Or drag an orange arrow in the view to stretch one side.
        {board.profile && ' This is a shaped part: its sizes are the rough stock it is cut from, set by its outline.'}
      </p>
      {(['length', 'width', 'thickness'] as const).map((dim, axis) =>
        board.profile && board.profile.axis !== axis ? (
          <div className="field" key={dim}>
            <span>{dim[0].toUpperCase() + dim.slice(1)}</span>
            <span className="readonly">{formatLength(board[dim], unit)}</span>
          </div>
        ) : (
          <LengthInput
            key={dim}
            label={dim[0].toUpperCase() + dim.slice(1)}
            valueMm={board[dim]}
            unit={unit}
            min={0.1}
            onCommit={(v) => update({ [dim]: v })}
          />
        ),
      )}

      <h3>Orientation</h3>
      <div className="button-grid">
        {Object.entries(ORIENTATIONS).map(([key, o]) => (
          <button
            key={key}
            className={currentOrientation === key ? 'active' : ''}
            onClick={() => update({ orientation: o, rotation: undefined })}
          >
            {ORIENTATION_LABELS[key]}
          </button>
        ))}
        <button onClick={() => dispatch({ type: 'turn', id: board.id })} title="A quarter turn about the vertical">
          Turn 90°
        </button>
      </div>
      <p className="hint">
        {euler ? `Turned Y ${euler[1]}°, X ${euler[0]}°, Z ${euler[2]}°. ` : ''}
        Picking an orientation above squares the part up again.
      </p>
      <div className="row-actions">
        <button className="wide" disabled={!!asm && !!board.fixed} onClick={onRotate} title="Turn this part to any angle with rotation rings (R)">
          🔄 Rotate…
        </button>
        {euler && (
          <button onClick={() => dispatch({ type: 'straighten', id: board.id })} title="Square the part back up, keeping it where it is">
            Straighten
          </button>
        )}
      </div>

      <h3>Position</h3>
      <p className="hint">Left, bottom and back corner of {euler ? 'the box around the turned board' : 'the board'}.</p>
      <LengthInput label="X (right)" valueMm={box.min[0]} unit={unit} onCommit={(v) => setPos(0, v)} />
      <LengthInput label="Y (up)" valueMm={box.min[1]} unit={unit} onCommit={(v) => setPos(1, v)} />
      <LengthInput label="Z (toward you)" valueMm={box.min[2]} unit={unit} onCommit={(v) => setPos(2, v)} />

      {board.source && (
        <>
          <h3>Made by</h3>
          <p className="hint">
            Extruding {formatLength(board.source.distance, unit)} from{' '}
            {project.boards.find((b) => b.id === board.source!.boardId)?.name ?? 'a part that was deleted'}.
          </p>
          {project.boards.some((b) => b.id === board.source!.boardId) && (
            <button className="wide" onClick={() => onEditExtrude(board.id)}>
              ✎ Edit the extrude
            </button>
          )}
        </>
      )}

      <h3>Holes and cuts</h3>
      {(board.cuts ?? []).length === 0 ? (
        <p className="hint">None yet.</p>
      ) : (
        <ul className="cut-items">
          {(board.cuts ?? []).map((c) => (
            <li key={c.id}>
              <button className="link cut-edit" title="Edit this cut's sketch" onClick={() => onEditCut(board.id, c.id)}>
                {describeCut(c, unit)} ✎
              </button>
              <button
                className="small danger"
                title="Remove this cut"
                onClick={() => dispatch({ type: 'deleteCut', id: board.id, cutId: c.id })}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      <button className="wide" onClick={onSketch}>
        ✏ Sketch on a face
      </button>

      <div className="row-actions">
        <button onClick={() => dispatch({ type: 'duplicate', id: board.id })}>Duplicate</button>
        <button className="danger" onClick={() => dispatch({ type: 'delete', id: board.id })}>
          Delete
        </button>
      </div>
    </aside>
  );
}

function describeCut(c: Cut, unit: UnitSystem): string {
  const f = (mm: number) => formatLength(mm, unit);
  const kind = c.depth === null ? 'cutout' : 'pocket';
  const what =
    c.shape.kind === 'circle'
      ? `⌀${f(c.shape.d)} hole`
      : c.shape.kind === 'rect'
        ? `${f(c.shape.w)} × ${f(c.shape.h)}${c.shape.r ? ' rounded' : ''} ${kind}`
        : `Shaped ${kind} (${c.shape.points.length} corners)`;
  const depth = c.depth === null ? 'through' : `${f(c.depth)} deep`;
  const n = cutCopies(c);
  return `${n > 1 ? `${n} × ` : ''}${what}, ${depth}, ${faceLabel(c.face).toLowerCase()}`;
}
