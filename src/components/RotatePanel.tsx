import { useState } from 'react';
import { findAssembly } from '../lib/assembly';
import type { Board, Project } from '../lib/model';
import { isTurned, rotateTargets } from '../lib/pose';
import { parseAngle, qToEuler } from '../lib/quat';
import type { Action } from '../lib/store';

/** How far a ring drag jumps, in degrees; null turns freely. */
export const SNAP_CHOICES: (number | null)[] = [null, 5, 15, 45, 90];

const AXES = [
  { label: 'X', name: 'left–right', className: 'axis-x' },
  { label: 'Y', name: 'up–down', className: 'axis-y' },
  { label: 'Z', name: 'front–back', className: 'axis-z' },
] as const;

interface Props {
  project: Project;
  /** The part or assembly being turned, or null when nothing is picked yet. */
  targetId: string | null;
  snap: number | null;
  setSnap: (deg: number | null) => void;
  dispatch: (a: Action) => void;
  /** Pick something else to turn (e.g. the whole assembly a part is in). */
  onSelect: (id: string) => void;
  onDone: () => void;
}

/**
 * The Rotate tool's side panel, like SolidWorks' Rotate Component: drag the
 * rings in the view, or type an angle and pick the axis to turn about.
 */
export function RotatePanel({ project, targetId, snap, setSnap, dispatch, onSelect, onDone }: Props) {
  const [text, setText] = useState('90');
  const angle = parseAngle(text);
  const assembly = targetId ? findAssembly(project, targetId) : undefined;
  const part: Board | undefined = targetId ? project.boards.find((b) => b.id === targetId) : undefined;
  const parts = targetId ? rotateTargets(project, targetId) : [];
  const partAsm = part?.assemblyId ? findAssembly(project, part.assemblyId) : undefined;

  if (!targetId || parts.length === 0) {
    return (
      <aside className="inspector rotate-panel">
        <h2>🔄 Rotate</h2>
        <p>Click a part in the view to turn it.</p>
        <p className="hint">To turn a whole assembly as one, click its name in the feature tree (🧩).</p>
        <div className="row-actions">
          <button onClick={onDone}>Done</button>
        </div>
      </aside>
    );
  }

  if (part && part.fixed && partAsm) {
    return (
      <aside className="inspector rotate-panel">
        <h2>🔄 Rotate</h2>
        <p className="rotate-what">🪵 {part.name} <span className="dof fixed">(f) Fixed</span></p>
        <p>This part is fixed in {partAsm.name}, so it stays put, like in SolidWorks.</p>
        <div className="row-actions">
          <button onClick={() => dispatch({ type: 'setFixed', id: part.id, fixed: false })}>Float it</button>
          <button onClick={() => onSelect(partAsm.id)}>Rotate all of {partAsm.name}</button>
        </div>
        <div className="row-actions">
          <button onClick={onDone}>Done</button>
        </div>
      </aside>
    );
  }

  const lead = parts.find((b) => b.rotation) ?? parts[0];
  const euler = lead.rotation ? qToEuler(lead.rotation) : ([0, 0, 0] as const);
  const mated = (project.assemblies ?? []).some((a) =>
    a.mates.some((m) => (assembly ? a.id === assembly.id : m.part.id === targetId)),
  );
  const turn = (axis: 0 | 1 | 2, sign: 1 | -1) => {
    if (angle === null || angle === 0) return;
    dispatch({ type: 'rotateBy', id: targetId, axis, degrees: sign * angle });
  };

  return (
    <aside className="inspector rotate-panel">
      <h2>🔄 Rotate</h2>
      <p className="rotate-what">
        {assembly ? `🧩 ${assembly.name} (whole assembly, ${parts.length} ${parts.length === 1 ? 'part' : 'parts'})` : `🪵 ${part!.name}`}
      </p>
      {partAsm && (
        <button className="wide" onClick={() => onSelect(partAsm.id)} title="Turn every part of the assembly together">
          Rotate all of 🧩 {partAsm.name} instead
        </button>
      )}

      <h3>Drag in the view</h3>
      <p className="hint">
        Drag a ring to turn about one axis: <span className="axis-x">red</span> about X (left–right), <span className="axis-y">green</span> about Y (up), <span className="axis-z">blue</span> about Z (front–back). Drag inside the rings to turn freely; the grey outer ring turns it about your line of sight.
      </p>
      <div className="snap-row">
        <span>Snap to</span>
        <div className="segmented small-seg" role="group" aria-label="Snap angle">
          {SNAP_CHOICES.map((d) => (
            <button key={String(d)} className={snap === d ? 'active' : ''} onClick={() => setSnap(d)} title={d ? `Jump in ${d}° steps` : 'Turn smoothly to any angle'}>
              {d ? `${d}°` : 'Free'}
            </button>
          ))}
        </div>
      </div>

      <h3>Or type an angle</h3>
      <label className="field">
        <span>Angle (°)</span>
        <input
          className={`angle-input${angle === null ? ' invalid' : ''}`}
          value={text}
          inputMode="decimal"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && turn(1, 1)}
          aria-label="Angle in degrees"
        />
      </label>
      <div className="turn-grid">
        {AXES.map((a, i) => (
          <div key={a.label} className="turn-row">
            <span className={`axis-chip ${a.className}`}>{a.label}</span>
            <button disabled={angle === null} onClick={() => turn(i as 0 | 1 | 2, 1)} title={`Turn ${angle ?? ''}° about ${a.label} (${a.name}), counter-clockwise looking down the axis`}>
              ↺ +{angle ?? '?'}°
            </button>
            <button disabled={angle === null} onClick={() => turn(i as 0 | 1 | 2, -1)} title={`Turn ${angle ?? ''}° the other way about ${a.label}`}>
              ↻ −{angle ?? '?'}°
            </button>
          </div>
        ))}
      </div>
      <p className="hint">Press Enter in the angle box to turn about Y (the vertical).</p>

      <h3>Turned now</h3>
      <p className="rotate-now">
        Y {euler[1]}° · X {euler[0]}° · Z {euler[2]}°
      </p>
      <button className="wide" disabled={!isTurned(project, targetId)} onClick={() => dispatch({ type: 'straighten', id: targetId })} title="Square it back up, keeping it where it is">
        ⟲ Straighten
      </button>
      {mated && (
        <p className="hint edit-note">
          This has mates. They still hold after a turn, so it only stays turned in the ways its mates allow (a part mated face to face can still spin on that face).
        </p>
      )}
      <p className="hint">Sizes and the cut list never change when you rotate. Undo with {navigator.platform.includes('Mac') ? '⌘Z' : 'Ctrl+Z'}.</p>
      <div className="row-actions">
        <button className="primary" onClick={onDone}>
          Done
        </button>
      </div>
    </aside>
  );
}
