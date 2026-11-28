import { MATE_KIND_LABELS, assemblyParts, attachToWall, faceOnLabel, mateLabel, type Vec3 } from '../lib/assembly';
import type { Assembly, FaceOn, Project } from '../lib/model';
import type { Action } from '../lib/store';
import { formatLength, type UnitSystem } from '../lib/units';
import { LengthInput } from './LengthInput';

/**
 * Adding a mate: the first click picks the face on a part of the assembly that
 * moves, the second the face it is held against (another part, or a wall).
 */
export interface MateState {
  assemblyId: string;
  part: FaceOn | null;
  hover: FaceOn | null;
  error: string | null;
}

interface Props {
  project: Project;
  assembly: Assembly;
  unit: UnitSystem;
  /** Set while clicking parts in the view adds them to this assembly. */
  addingParts: boolean;
  dispatch: (a: Action) => void;
  onAddParts: (on: boolean) => void;
  onAddMate: () => void;
  onSelect: (id: string) => void;
}

/** Side panel for a selected assembly: its name, parts and mates. */
export function AssemblyPanel({ project, assembly, unit, addingParts, dispatch, onAddParts, onAddMate, onSelect }: Props) {
  const parts = assemblyParts(project, assembly.id);
  const walls = project.walls ?? [];
  const f = (mm: number) => formatLength(mm, unit);
  return (
    <aside className="inspector assembly-panel">
      <h2>Assembly</h2>
      <label className="field">
        <span>Name</span>
        <input
          key={assembly.id}
          defaultValue={assembly.name}
          onBlur={(e) => e.target.value.trim() && e.target.value !== assembly.name && dispatch({ type: 'renameAssembly', id: assembly.id, name: e.target.value.trim() })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      </label>
      <p className="hint">
        Drag the arrows in the view to move the whole assembly; it snaps to walls, the floor and other parts.
      </p>

      <h3>Parts ({parts.length})</h3>
      {parts.length === 0 && <p className="hint">No parts yet. Click <strong>Add parts</strong>, then click parts in the view.</p>}
      <ul className="cut-items">
        {parts.map((b) => (
          <li key={b.id}>
            <button className="link cut-edit" title="Select this part" onClick={() => onSelect(b.id)}>
              🪵 {b.name}
            </button>
            <button className="small danger" title="Take this part out of the assembly (it stays in the model)" onClick={() => dispatch({ type: 'setPartAssembly', boardId: b.id, assemblyId: null })}>
              ✕
            </button>
          </li>
        ))}
      </ul>
      <button className={`wide${addingParts ? ' active' : ''}`} onClick={() => onAddParts(!addingParts)}>
        {addingParts ? '✓ Done adding parts' : '+ Add parts'}
      </button>
      {addingParts && <p className="hint edit-note">Click a part in the view to add it. Click a part that is already in the assembly to take it out.</p>}

      <h3>Mates ({assembly.mates.length})</h3>
      <p className="hint">
        A mate holds a face of one part against a face of another part or a wall. Parts mated to each other stay together; a mate to a wall carries the whole assembly to the wall.
      </p>
      {assembly.mates.length > 0 && (
        <ul className="mate-list">
          {assembly.mates.map((m) => (
            <li key={m.id}>
              <div className="mate-head">
                <span className="mate-text" title={`${faceOnLabel(project, m.part)} → ${faceOnLabel(project, m.target)}`}>
                  🔗 {mateLabel(project, m, f)}
                </span>
                <button className="small danger" title="Remove this mate (nothing moves)" onClick={() => dispatch({ type: 'deleteMate', assemblyId: assembly.id, mateId: m.id })}>
                  ✕
                </button>
              </div>
              <div className="mate-fields">
                <span className="mate-kind">{MATE_KIND_LABELS[m.kind]}</span>
                <LengthInput
                  label={m.kind === 'touch' ? 'Gap' : 'Offset'}
                  valueMm={m.offset}
                  unit={unit}
                  onCommit={(v) => dispatch({ type: 'updateMate', assemblyId: assembly.id, mateId: m.id, patch: { offset: v } })}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
      <button className="wide" disabled={parts.length === 0} onClick={onAddMate} title="Click a face on a part, then the face to hold it against">
        🔗 Add mate
      </button>
      {walls.length === 0 ? (
        <p className="hint">
          To attach the assembly to a wall, first click <strong>🧱 Add wall</strong> in the toolbar, then come back here and click <strong>Attach to wall</strong>.
        </p>
      ) : (
        <div className="attach-row">
          {walls.map((w) => (
            <button
              key={w.id}
              className="wide"
              disabled={parts.length === 0 || assembly.mates.some((m) => m.target.id === w.id)}
              title={`Mate the part nearest ${w.name} face to face with it; the whole assembly moves to the wall and follows it afterwards`}
              onClick={() => {
                const mate = attachToWall(project, assembly.id, w);
                if (mate) dispatch({ type: 'addMate', assemblyId: assembly.id, mate });
              }}
            >
              🧱 Attach to {w.name}
            </button>
          ))}
        </div>
      )}

      <div className="row-actions">
        <button onClick={() => dispatch({ type: 'deleteAssembly', id: assembly.id, keepParts: true })} title="Remove the assembly but keep its parts">
          Ungroup
        </button>
        <button className="danger" onClick={() => dispatch({ type: 'deleteAssembly', id: assembly.id, keepParts: false })} title="Delete the assembly and all its parts">
          Delete
        </button>
      </div>
    </aside>
  );
}

/** Side panel while a mate is being picked. */
export function MatePanel({ project, mate, onCancel }: { project: Project; mate: MateState; onCancel: () => void }) {
  return (
    <aside className="inspector mate-panel">
      <h2>Add mate</h2>
      <ol className="steps">
        <li className={mate.part ? 'done' : 'now'}>
          Click the face that should move, on a part of the assembly.
          {mate.part && <div className="mate-pick">{faceOnLabel(project, mate.part)}</div>}
        </li>
        <li className={mate.part ? 'now' : ''}>
          Click the face to hold it against: on another part, or on a wall.
          {mate.part && mate.hover && <div className="mate-pick faint">{faceOnLabel(project, mate.hover)}</div>}
        </li>
      </ol>
      <p className="hint">
        Faces that look at each other end up touching (face to face). Faces that look the same way line up (flush). You can set a gap afterwards.
      </p>
      {mate.error && <p className="warn">{mate.error}</p>}
      <div className="row-actions">
        <button onClick={onCancel}>Cancel</button>
      </div>
      <p className="hint" style={{ marginTop: 12 }}>
        Press <strong>Esc</strong> to cancel.
      </p>
    </aside>
  );
}

export type { Vec3 };
