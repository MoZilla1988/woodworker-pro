import {
  MATE_ICONS,
  MATE_KIND_LABELS,
  allParts,
  assemblyParts,
  assemblyPath,
  attachToWall,
  canNest,
  endKind,
  faceOnLabel,
  findAssembly,
  isFixed,
  mateLabel,
  subAssemblies,
  type Vec3,
} from '../lib/assembly';
import type { Assembly, MateEnd, Project } from '../lib/model';
import type { Action } from '../lib/store';
import { formatLength, type UnitSystem } from '../lib/units';
import { LengthInput } from './LengthInput';

/**
 * Adding a mate: the first click picks a face, edge or corner on a part of the
 * assembly that moves, the second the one it is held against (on another
 * part, or a wall).
 */
export interface MateState {
  assemblyId: string;
  part: MateEnd | null;
  hover: MateEnd | null;
  error: string | null;
  /** The mate just added, shown on the mate toolbar until OK (the tool stays open for the next pair). */
  last?: string;
}

/** A mate pointed at in a list, lit up in the view. */
export type MateFocus = { assemblyId: string; mateId: string } | null;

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
  /** Light a mate up in the view while the pointer is over it. */
  onFocusMate: (f: MateFocus) => void;
  /** Turn on the Rotate tool for this assembly. */
  onRotate: () => void;
  /** Save this assembly to a file of its own. */
  onSave: () => void;
  /** Insert a saved assembly into this one. */
  onInsert: () => void;
}

/** Side panel for a selected assembly: its name, parts and mates. */
export function AssemblyPanel({ project, assembly, unit, addingParts, dispatch, onAddParts, onAddMate, onSelect, onFocusMate, onRotate, onSave, onInsert }: Props) {
  const direct = assemblyParts(project, assembly.id);
  // Everything that moves with it, sub-assemblies' parts included.
  const parts = allParts(project, assembly.id);
  const subs = subAssemblies(project, assembly.id);
  const others = (project.assemblies ?? []).filter((a) => a.id !== assembly.id);
  const parent = assembly.parentId ? findAssembly(project, assembly.parentId) : undefined;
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
      <label className="field">
        <span>Sits in</span>
        <select
          value={assembly.parentId ?? ''}
          onChange={(e) => dispatch({ type: 'setAssemblyParent', id: assembly.id, parentId: e.target.value || null })}
          title="Put this assembly inside a bigger one as a sub-assembly. It then moves as one unit inside it."
        >
          <option value="">Top level (not in another assembly)</option>
          {others
            .filter((a) => canNest(project, assembly.id, a.id))
            .map((a) => (
              <option key={a.id} value={a.id}>
                {assemblyPath(project, a.id)}
              </option>
            ))}
        </select>
      </label>
      {parent && (
        <div className="fix-row">
          <span className={`dof${assembly.fixed ? ' fixed' : ''}`}>{assembly.fixed ? '(f) Fixed' : '(-) Floating'} in {parent.name}</span>
          <button
            onClick={() => dispatch({ type: 'setFixed', id: assembly.id, fixed: !assembly.fixed })}
            title={assembly.fixed ? `Let ${parent.name}'s mates move this sub-assembly` : `Keep this sub-assembly where it is in ${parent.name}`}
          >
            {assembly.fixed ? 'Float' : 'Fix'}
          </button>
        </div>
      )}
      <p className="hint">
        Drag the arrows in the view to move the whole assembly{subs.length ? ', sub-assemblies and all' : ''}; it snaps to walls, the floor and other parts.
      </p>
      <button className="wide" disabled={parts.length === 0} onClick={onRotate} title="Turn the whole assembly as one (R)">
        🔄 Rotate the assembly
      </button>

      <h3>Parts ({direct.length})</h3>
      {direct.length === 0 && subs.length === 0 && <p className="hint">No parts yet. Click <strong>Add parts</strong>, then click parts in the view.</p>}
      <ul className="cut-items">
        {direct.map((b) => (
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

      <h3>Sub-assemblies ({subs.length})</h3>
      <p className="hint">An assembly inside this one, like a drawer in a vanity. It moves as one unit; mate any of its parts to move it whole.</p>
      {subs.length > 0 && (
        <ul className="cut-items">
          {subs.map((a) => (
            <li key={a.id}>
              <button className="link cut-edit" title="Select this sub-assembly" onClick={() => onSelect(a.id)}>
                🧩 {a.fixed ? '(f) ' : ''}
                {a.name}
              </button>
              <button
                className="small danger"
                title={`Take it out of ${assembly.name} (it stays in the model)`}
                onClick={() => dispatch({ type: 'setAssemblyParent', id: a.id, parentId: assembly.parentId ?? null })}
              >
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      {others.some((a) => canNest(project, a.id, assembly.id) && a.parentId !== assembly.id) && (
        <label className="field">
          <span>Put in</span>
          <select
            value=""
            onChange={(e) => e.target.value && dispatch({ type: 'setAssemblyParent', id: e.target.value, parentId: assembly.id })}
            title="Put another assembly inside this one. You can also drag it onto this assembly in the feature tree."
          >
            <option value="">Choose an assembly…</option>
            {others
              .filter((a) => canNest(project, a.id, assembly.id) && a.parentId !== assembly.id)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {assemblyPath(project, a.id)}
                </option>
              ))}
          </select>
        </label>
      )}
      <div className="row-actions tight">
        <button onClick={onInsert} title="Insert an assembly saved to a file as a sub-assembly of this one">
          📥 Insert saved…
        </button>
        <button onClick={onSave} title="Save this assembly to its own file, to insert into other projects">
          💾 Save assembly…
        </button>
      </div>
      <button className="wide" onClick={() => dispatch({ type: 'duplicate', id: assembly.id })} title="A copy of this assembly beside it, in the same place in the tree (Cmd/Ctrl+D)">
        ⧉ Copy assembly
      </button>

      <h3>Mates ({assembly.mates.length})</h3>
      <p className="hint">
        A mate holds two parts together, or a part against a wall: two faces touching or flush, two edges in line, or two corners together. Point at a mate to see it in the view.
      </p>
      {assembly.mates.length > 0 && (
        <ul className="mate-list">
          {assembly.mates.map((m) => (
            <li key={m.id} onMouseEnter={() => onFocusMate({ assemblyId: assembly.id, mateId: m.id })} onMouseLeave={() => onFocusMate(null)}>
              <div className="mate-head">
                <span className="mate-text" title={`${faceOnLabel(project, m.part)} → ${faceOnLabel(project, m.target)}`}>
                  <span className="mate-icon">{MATE_ICONS[m.kind]}</span> {mateLabel(project, m, f)}
                </span>
                <button className="small danger" title="Remove this mate (nothing moves)" onClick={() => dispatch({ type: 'deleteMate', assemblyId: assembly.id, mateId: m.id })}>
                  ✕
                </button>
              </div>
              <div className="mate-fields">
                {m.kind === 'touch' || m.kind === 'flush' ? (
                  <>
                    <select
                      className="mate-kind"
                      value={m.kind}
                      title="Face to face: the faces touch. Flush: the faces line up side by side."
                      onChange={(e) => dispatch({ type: 'updateMate', assemblyId: assembly.id, mateId: m.id, patch: { kind: e.target.value as 'touch' | 'flush' } })}
                    >
                      <option value="touch">{MATE_KIND_LABELS.touch}</option>
                      <option value="flush">{MATE_KIND_LABELS.flush}</option>
                    </select>
                    <LengthInput
                      label={m.kind === 'touch' ? 'Gap' : 'Offset'}
                      valueMm={m.offset}
                      unit={unit}
                      onCommit={(v) => dispatch({ type: 'updateMate', assemblyId: assembly.id, mateId: m.id, patch: { offset: v } })}
                    />
                  </>
                ) : (
                  <span className="mate-kind">{MATE_KIND_LABELS[m.kind]}</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <button className="wide" disabled={parts.length === 0} onClick={onAddMate} title="Click a face, edge or corner on a part, then the one to hold it against">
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
        <button onClick={() => dispatch({ type: 'deleteAssembly', id: assembly.id, keepParts: true })} title="Remove the assembly but keep its parts and sub-assemblies (they move up a level)">
          Ungroup
        </button>
        <button className="danger" onClick={() => dispatch({ type: 'deleteAssembly', id: assembly.id, keepParts: false })} title="Delete the assembly with all its parts and sub-assemblies">
          Delete
        </button>
      </div>
    </aside>
  );
}

const PICK_WORDS = { face: 'face', edge: 'edge', corner: 'corner' } as const;

/**
 * Side panel of the Mate tool, like SolidWorks' Mate PropertyManager: pick
 * two things, the mate type is guessed and the part moves, then the mate
 * toolbar lets you change the type, flip it or set a gap. ✓ OK keeps it; the
 * tool stays open for the next pair until Done.
 */
export function MatePanel({
  project,
  mate,
  unit,
  dispatch,
  setMate,
  onDone,
}: {
  project: Project;
  mate: MateState;
  unit: UnitSystem;
  dispatch: (a: Action) => void;
  setMate: (m: MateState | null) => void;
  onDone: () => void;
}) {
  const kind = mate.part ? PICK_WORDS[endKind(mate.part)] : null;
  const assembly = findAssembly(project, mate.assemblyId);
  const last = mate.last ? assembly?.mates.find((m) => m.id === mate.last) : undefined;
  const fixedPart = assemblyParts(project, mate.assemblyId).find((b) => isFixed(b));
  const f = (mm: number) => formatLength(mm, unit);
  const closeLast = () => setMate({ ...mate, last: undefined });
  return (
    <aside className="inspector mate-panel">
      <h2>🔗 Mate{assembly ? ` in ${assembly.name}` : ''}</h2>
      {last && (
        <div className="mate-toolbar">
          <div className="mate-toolbar-head">
            <span className="mate-icon">{MATE_ICONS[last.kind]}</span> {MATE_KIND_LABELS[last.kind]}
          </div>
          <div className="mate-text">{mateLabel(project, last, f)}</div>
          {(last.kind === 'touch' || last.kind === 'flush') && (
            <LengthInput
              label={last.kind === 'touch' ? 'Gap' : 'Offset'}
              valueMm={last.offset}
              unit={unit}
              onCommit={(v) => dispatch({ type: 'updateMate', assemblyId: mate.assemblyId, mateId: last.id, patch: { offset: v } })}
            />
          )}
          <div className="row-actions">
            <button className="primary" onClick={closeLast} title="Keep this mate">
              ✓ OK
            </button>
            {last.kind !== 'corner' && (
              <button
                onClick={() => dispatch({ type: 'flipMate', assemblyId: mate.assemblyId, mateId: last.id })}
                title={last.kind === 'edge' ? 'Turn the part end for end along the edge' : 'Switch between face to face and flush'}
              >
                ⇄ Flip
              </button>
            )}
            <button
              className="danger"
              onClick={() => {
                dispatch({ type: 'cancelMate', assemblyId: mate.assemblyId, mateId: last.id });
                closeLast();
              }}
              title="Take this mate back; the part goes back where it was"
            >
              ✕ Undo
            </button>
          </div>
        </div>
      )}
      <ol className="steps">
        <li className={mate.part ? 'done' : 'now'}>
          Click a <strong>face</strong>, an <strong>edge</strong> or a <strong>corner</strong> on a part of {assembly?.name ?? 'this assembly'}. A loose part joins it.
          {mate.part && <div className="mate-pick">{faceOnLabel(project, mate.part)}</div>}
        </li>
        <li className={mate.part ? 'now' : ''}>
          {kind ? (
            <>
              Click the <strong>{kind}</strong> to mate it to: on another part, or on a wall.
            </>
          ) : (
            'Click the same kind of thing on another part, or on a wall.'
          )}
          {mate.part && mate.hover && <div className="mate-pick faint">{faceOnLabel(project, mate.hover)}</div>}
        </li>
      </ol>
      <div className="mate-legend">
        <div>
          <span className="swatch face" /> Point in the middle of a face to pick the <strong>face</strong>.
        </div>
        <div>
          <span className="swatch edge" /> Point near the border of a face to pick that <strong>edge</strong>.
        </div>
        <div>
          <span className="swatch corner" /> Point near a corner to pick the <strong>corner</strong>.
        </div>
      </div>
      <p className="hint">
        The mate type is picked for you: two faces touch (face to face) or line up (flush), two edges go in one line, two corners meet. The part turns to line up if it has to. {fixedPart ? `${fixedPart.name} is fixed (f), so it stays put and the other part moves.` : 'The part you click first moves.'}
      </p>
      {mate.error && <p className="warn">{mate.error}</p>}
      <div className="row-actions">
        <button className="primary" onClick={onDone}>
          Done
        </button>
      </div>
      <p className="hint" style={{ marginTop: 12 }}>
        Press <strong>Esc</strong> to {mate.part ? 'clear the first pick' : 'close the Mate tool'}.
      </p>
    </aside>
  );
}

export type { Vec3 };
