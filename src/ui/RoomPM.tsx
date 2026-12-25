// Room mode on screen: the Room tab of the CommandManager, the New Room form, and the
// PropertyManagers for walls, doors and windows, placing a piece, clearance checks and scenes.

import { useState, type ReactNode } from 'react';
import { exitSketch } from '../app/actions';
import {
  addScene,
  cancelRoomEdit,
  createRoom,
  deleteOpening,
  deleteScene,
  editFloorPlan,
  liftPiece,
  okRoomEdit,
  openRoom,
  renameScene,
  roomReport,
  setEye,
  setOpening,
  setWalls,
  showScene,
  snapPiece,
  startClearance,
  startOpening,
  startPlace,
  startScenes,
  startWalls,
  toggleCutaway,
  toggleWalk,
  turnPiece,
  updateScene,
  type RoomReport,
} from '../app/roomActions';
import { startMeasure, startMove } from '../app/commands';
import { getState, select, setState, useApp, type Command } from '../app/store';
import { openingProblem, roomDefaults, wallName, type Opening } from '../lib/room';
import { formatLength, type UnitSystem } from '../lib/units';
import { Icon } from './icons';
import { NumInput } from './LengthInput';
import './room.css';

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = MAC ? 'Cmd' : 'Ctrl';

interface Btn {
  icon: string;
  label: string;
  title: string;
  run: () => void;
  active?: boolean;
  big?: boolean;
}

/** The Room tab of the CommandManager. */
export function roomGroups(): Btn[][] {
  const s = getState();
  const c = s.cmd;
  const r = openRoom();
  const plan = !!s.sketch && !!r && s.context?.partId === r.part.id;
  return [
    [
      { icon: plan ? 'exitSketch' : 'floorPlan', label: plan ? 'Exit Floor Plan' : 'Edit Floor Plan', title: 'Edit Floor Plan: draw the room from above. Each line is the inside face of a wall', run: plan ? () => exitSketch(true) : editFloorPlan, big: true, active: plan },
      { icon: 'walls', label: 'Walls', title: 'Walls: wall height and thickness, the floor and the baseboard', run: startWalls, big: true, active: c?.t === 'roomWalls' },
    ],
    [
      { icon: 'door', label: 'Door', title: 'Door: cut a door opening in a wall', run: () => startOpening('door'), active: c?.t === 'opening' && r?.model.openings.find((o) => o.id === c.id)?.kind === 'door' },
      { icon: 'window', label: 'Window', title: 'Window: cut a window opening in a wall', run: () => startOpening('window'), active: c?.t === 'opening' && r?.model.openings.find((o) => o.id === c.id)?.kind === 'window' },
    ],
    [
      { icon: 'insert', label: 'Insert Components', title: 'Insert Components: bring a cabinet, vanity or any saved part or assembly into the room', run: () => setState({ cmd: { t: 'insert' }, leftTab: 'pm' }), big: true, active: c?.t === 'insert' },
      { icon: 'place', label: 'Place in Room', title: 'Place in Room: snap the selected piece to a wall, a corner or the floor, turn it, or set its height', run: startPlace, big: true, active: c?.t === 'place' },
    ],
    [
      { icon: 'snapWall', label: 'Snap to Wall', title: 'Snap to Wall: put the back of the selected piece against the nearest wall', run: () => snapPiece('wall') },
      { icon: 'snapCorner', label: 'Snap to Corner', title: 'Snap to Corner: push the selected piece into the nearest corner', run: () => snapPiece('corner') },
      { icon: 'snapFloor', label: 'Drop to Floor', title: 'Drop to Floor: stand the selected piece on the floor', run: () => snapPiece('floor') },
    ],
    [
      { icon: 'rotate', label: 'Turn 90°', title: 'Turn 90°: turn the selected piece a quarter turn', run: () => turnPiece(90) },
      { icon: 'move', label: 'Rotate Component', title: 'Rotate Component: drag a piece to turn it by any angle, in 5° steps', run: () => startMove(true), active: c?.t === 'move' && c.rotate },
    ],
    [
      { icon: 'walk', label: s.walk ? 'Stop Walking' : 'Walk Around', title: 'Walk Around: stand in the room at eye level and look around', run: toggleWalk, big: true, active: s.walk },
      { icon: 'scene', label: 'Scenes', title: 'Scenes: save views of the room and come back to them with one click', run: startScenes, big: true, active: c?.t === 'scenes' },
    ],
    [
      { icon: 'clearance', label: 'Clearance Check', title: 'Clearance Check: gaps to the walls and trim, and anything that collides', run: startClearance, big: true, active: c?.t === 'clearance' },
      { icon: 'measure', label: 'Measure', title: 'Measure: sizes, distances and angles', run: startMeasure, big: true, active: c?.t === 'measure' },
    ],
    [{ icon: 'cutaway', label: 'Cutaway', title: 'Cutaway: hide the walls between you and the room so you can see in. Turn it off to see every wall', run: toggleCutaway, big: true, active: r?.info.cutaway !== false }],
  ];
}

// ---------------------------------------------------------------- shared bits

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="pm-section">
      <legend>{title}</legend>
      {children}
    </fieldset>
  );
}

function Header({ icon, title, onOk, onCancel, okTitle }: { icon: string; title: string; onOk?: () => void; onCancel?: () => void; okTitle?: string }) {
  return (
    <div className="pm-head">
      <div className="pm-title">
        <Icon name={icon} /> {title}
      </div>
      <div className="pm-buttons">
        {onOk && (
          <button className="pm-ok" title={okTitle ?? 'OK'} aria-label="OK" onClick={onOk}>
            <Icon name="check" size={20} />
          </button>
        )}
        {onCancel && (
          <button className="pm-cancel" title="Cancel" aria-label="Cancel" onClick={onCancel}>
            <Icon name="x" size={20} />
          </button>
        )}
      </div>
    </div>
  );
}

const close = (): void => setState({ cmd: null, leftTab: 'tree' });

// ---------------------------------------------------------------- new room

/** The size boxes of File > New > Room. */
export function NewRoomForm({ onBack }: { onBack: () => void }) {
  const unit = useApp((s) => s.unit);
  const d = roomDefaults(unit);
  const [v, setV] = useState({ width: d.width, depth: d.depth, height: d.height, thickness: d.thickness });
  const [trim, setTrim] = useState(true);
  const num = (key: keyof typeof v, label: string, auto = false) => <NumInput label={label} unit={unit} min={1} value={v[key]} onChange={(x) => setV({ ...v, [key]: x })} autoFocus={auto} />;
  return (
    <div className="new-room">
      <p className="hint">Start with a plain rectangle. Afterwards you can change the floor plan to any shape, and add doors and windows.</p>
      {num('width', 'Room width (inside)', true)}
      {num('depth', 'Room depth (inside)')}
      {num('height', 'Ceiling height')}
      {num('thickness', 'Wall thickness')}
      <label className="check">
        <input type="checkbox" checked={trim} onChange={(e) => setTrim(e.target.checked)} /> Baseboard along the walls
      </label>
      <div className="new-room-buttons">
        <button onClick={onBack}>Back</button>
        <button className="primary" onClick={() => createRoom({ ...v, eye: d.eye, baseboard: trim ? d.baseboard : null })}>
          Create Room
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- walls

function WallsPM({ unit }: { unit: UnitSystem }) {
  const r = openRoom();
  if (!r) return null;
  const f = r.model.feature;
  const d = roomDefaults(unit);
  return (
    <div className="pm">
      <Header icon="walls" title="Walls" onOk={okRoomEdit} onCancel={cancelRoomEdit} />
      <Section title="Walls">
        <NumInput label="Wall height" unit={unit} min={1} value={f.height} onChange={(v) => setWalls({ height: v })} autoFocus />
        <NumInput label="Wall thickness" unit={unit} min={1} value={f.thickness} onChange={(v) => setWalls({ thickness: v })} />
        <label className="check" title="The lines of the floor plan are the inside faces of the walls. Tick this if the walls grew to the wrong side.">
          <input type="checkbox" checked={!!f.flip} onChange={(e) => setWalls({ flip: e.target.checked })} /> Walls on the other side of the lines
        </label>
        <label className="check">
          <input type="checkbox" checked={f.floor} onChange={(e) => setWalls({ floor: e.target.checked })} /> Floor
        </label>
        <div className="pm-static">
          {r.model.walls.length} {r.model.walls.length === 1 ? 'wall' : 'walls'} from the floor plan.
        </div>
      </Section>
      <Section title="Baseboard">
        <label className="check">
          <input type="checkbox" checked={!!f.baseboard} onChange={(e) => setWalls({ baseboard: e.target.checked ? d.baseboard : null })} /> Baseboard along the walls
        </label>
        {f.baseboard && (
          <>
            <NumInput label="Height" unit={unit} min={1} value={f.baseboard.height} onChange={(v) => setWalls({ baseboard: { ...f.baseboard!, height: v } })} />
            <NumInput label="Thickness" unit={unit} min={0.5} value={f.baseboard.thickness} onChange={(v) => setWalls({ baseboard: { ...f.baseboard!, thickness: v } })} />
          </>
        )}
      </Section>
      <div className="pm-note">To change the shape of the room, use Edit Floor Plan. The walls follow the lines you draw there.</div>
    </div>
  );
}

// ---------------------------------------------------------------- doors and windows

function OpeningPM({ cmd, unit }: { cmd: Extract<Command, { t: 'opening' }>; unit: UnitSystem }) {
  const r = openRoom();
  const o = r?.model.openings.find((x) => x.id === cmd.id);
  if (!r || !o) return null;
  const wall = r.model.walls.find((w) => w.id === o.wall);
  const problem = openingProblem(o, r.model.walls, r.model.height);
  const door = o.kind === 'door';
  const seg = <K extends keyof Opening>(key: K, options: [Opening[K], string][]) => (
    <div className="pm-seg">
      {options.map(([value, label]) => (
        <button key={label} className={o[key] === value ? 'on' : ''} onClick={() => setOpening({ [key]: value } as Partial<Opening>)}>
          {label}
        </button>
      ))}
    </div>
  );
  return (
    <div className="pm">
      <Header icon={o.kind} title={o.name} onOk={okRoomEdit} onCancel={cancelRoomEdit} />
      <div className="pm-message">
        <b>Click a wall</b> in the view to put the {o.kind} there, or type where it goes below.
      </div>
      <Section title="Where">
        <label className="num text">
          <span>Wall</span>
          <select value={o.wall} onChange={(e) => setOpening({ wall: e.target.value })}>
            {r.model.walls.map((w) => (
              <option key={w.id} value={w.id}>
                {wallName(w)} ({formatLength(w.length, unit)} long)
              </option>
            ))}
            {!wall && <option value={o.wall}>(wall is gone)</option>}
          </select>
        </label>
        <NumInput label="From the left end of the wall" title="Measured along the wall as you face it from inside the room" unit={unit} min={0} value={o.at} onChange={(v) => setOpening({ at: v })} />
        {wall && <div className="pm-static">{formatLength(Math.max(0, wall.length - o.at - o.width), unit)} left to the right end.</div>}
      </Section>
      <Section title="Size">
        <NumInput label="Width" unit={unit} min={1} value={o.width} onChange={(v) => setOpening({ width: v })} />
        <NumInput label="Height" unit={unit} min={1} value={o.height} onChange={(v) => setOpening({ height: v })} />
        {!door && <NumInput label="Sill height off the floor" unit={unit} min={0} value={o.sill} onChange={(v) => setOpening({ sill: v })} />}
      </Section>
      {door && (
        <Section title="Door swing">
          <span className="pm-label">Hinge side (seen from inside)</span>
          {seg('hinge', [
            ['left', 'Left'],
            ['right', 'Right'],
          ])}
          <span className="pm-label">Opens</span>
          {seg('swing', [
            ['in', 'Into the room'],
            ['out', 'Outward'],
            ['none', 'No door'],
          ])}
          <div className="pm-static">The swing is drawn on the floor, and the Clearance Check warns when a piece is in its way.</div>
        </Section>
      )}
      {problem && <div className="pm-message room-bad">{problem}</div>}
      <Section title="Remove">
        <button className="wide" onClick={() => deleteOpening(o.id)}>
          <Icon name="trash" size={18} /> Delete this {o.kind}
        </button>
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------- gaps and collisions

const gapText = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1);

function Gaps({ report, unit }: { report: RoomReport; unit: UnitSystem }) {
  if (!report.piece) return <div className="pm-static">Click a piece of furniture to see the free space around it.</div>;
  if (!report.gaps.length) return <div className="pm-static">Nothing is close to {report.piece.name}.</div>;
  return (
    <div className="room-list">
      {report.gaps.map((g, i) => (
        <div key={i} className={`room-row${g.gap < 0.5 ? ' touch' : ''}`}>
          <span>{gapText(g.to.name)}</span>
          <b>{g.gap < 0.5 ? 'touching' : formatLength(g.gap, unit)}</b>
        </div>
      ))}
    </div>
  );
}

function Clashes({ report, unit }: { report: RoomReport; unit: UnitSystem }) {
  if (!report.boxes.length) return <div className="pm-static">The room is empty. Insert Components to bring something in.</div>;
  if (!report.clashes.length) return <div className="pm-static ok">✓ Nothing collides, and no door or window is blocked.</div>;
  return (
    <div className="room-list">
      {report.clashes.map((c, i) => (
        <button key={i} className={`room-row clash${c.hard ? ' hard' : ''}`} title="Click to select this piece" onClick={() => select({ k: 'comp', path: [c.id] })}>
          <Icon name="warn" size={16} />
          <span>
            {c.text}
            {c.amount !== undefined ? ` ${formatLength(c.amount, unit)}` : ''}
          </span>
        </button>
      ))}
    </div>
  );
}

function PlacePM({ cmd, unit }: { cmd: Extract<Command, { t: 'place' }>; unit: UnitSystem }) {
  const report = roomReport();
  if (!report) return null;
  const p = report.piece;
  return (
    <div className="pm">
      <Header icon="place" title="Place in Room" onOk={close} okTitle="Done" />
      <Section title="Piece">
        <div className={`slot${p ? '' : ' active'}`}>{p ? <div className="slot-item">{p.name}</div> : <span className="slot-hint">Click a piece of furniture in the view</span>}</div>
        <div className="pm-row">
          <button disabled={!p} onClick={() => snapPiece('wall')} title="Back against the nearest wall">
            Snap to Wall
          </button>
          <button disabled={!p} onClick={() => snapPiece('corner')} title="Into the nearest corner">
            Snap to Corner
          </button>
        </div>
        <div className="pm-row">
          <button disabled={!p} onClick={() => snapPiece('floor')} title="Stand it on the floor">
            Drop to Floor
          </button>
          <button disabled={!p} onClick={() => turnPiece(90)} title="A quarter turn">
            Turn 90°
          </button>
        </div>
        {p && <NumInput label="Height off the floor" title="For wall cabinets and shelves: how high the bottom sits" unit={unit} value={Math.abs(p.y0) < 0.005 ? 0 : p.y0} onChange={liftPiece} />}
      </Section>
      <Section title="Snapping">
        <NumInput label="Gap to leave at the wall" unit={unit} min={0} value={cmd.gap} onChange={(v) => setState({ cmd: { ...cmd, gap: v } })} />
        <label className="check" title="On: the piece stops at the baseboard. Off: it goes back to the wall itself, as when you notch the piece around the baseboard.">
          <input type="checkbox" checked={cmd.trim} onChange={(e) => setState({ cmd: { ...cmd, trim: e.target.checked } })} /> Stop at the baseboard
        </label>
      </Section>
      <Section title="Free space">
        <Gaps report={report} unit={unit} />
      </Section>
      <div className="pm-note">
        Drag a piece to slide it over the floor: it snaps to walls, corners and other pieces. Hold Shift to lift it, or {MOD} to move freely. Rotate Component turns it in 5° steps.
      </div>
    </div>
  );
}

function ClearancePM({ unit }: { unit: UnitSystem }) {
  const report = roomReport();
  if (!report) return null;
  return (
    <div className="pm">
      <Header icon="clearance" title="Clearance Check" onOk={close} okTitle="Close" />
      <Section title="Collisions">
        <Clashes report={report} unit={unit} />
      </Section>
      <Section title={report.piece ? `Free space around ${report.piece.name}` : 'Free space'}>
        <Gaps report={report} unit={unit} />
      </Section>
      <div className="pm-note">Gaps are measured straight out from each side of the piece to the nearest wall, baseboard or other piece. Pieces that collide turn red in the view. You can keep dragging pieces while this is open.</div>
    </div>
  );
}

// ---------------------------------------------------------------- walking and scenes

function ScenesPM({ unit }: { unit: UnitSystem }) {
  const walk = useApp((s) => s.walk);
  const [renaming, setRenaming] = useState<string | null>(null);
  const r = openRoom();
  if (!r) return null;
  return (
    <div className="pm">
      <Header icon="scene" title="Scenes" onOk={close} okTitle="Done" />
      <Section title="Walk around">
        <button className={`wide${walk ? ' room-on' : ''}`} onClick={toggleWalk}>
          <Icon name="walk" size={18} /> {walk ? 'Stop walking' : 'Walk around at eye level'}
        </button>
        <NumInput label="Eye height" unit={unit} min={100} value={r.info.eye} onChange={setEye} />
        <label className="check" title="Hides the walls between you and the room in the normal view">
          <input type="checkbox" checked={r.info.cutaway !== false} onChange={toggleCutaway} /> Cutaway (hide the walls in front)
        </label>
      </Section>
      <Section title="Saved scenes">
        <button className="wide" onClick={addScene}>
          <Icon name="scene" size={18} /> Save this view as a scene
        </button>
        {r.info.scenes.length === 0 && <div className="pm-static">No scenes yet. Set up a view you like, walking or not, and save it.</div>}
        <div className="room-list">
          {r.info.scenes.map((sc) => (
            <div key={sc.id} className="room-row scene" data-scene={sc.name}>
              {renaming === sc.id ? (
                <input
                  autoFocus
                  defaultValue={sc.name}
                  onBlur={(e) => (renameScene(sc.id, e.target.value), setRenaming(null))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    if (e.key === 'Escape') setRenaming(null);
                    e.stopPropagation();
                  }}
                />
              ) : (
                <button className="scene-go" title="Show this scene. Double-click to rename" onClick={() => showScene(sc.id)} onDoubleClick={() => setRenaming(sc.id)}>
                  <Icon name={sc.walk ? 'walk' : 'scene'} size={16} /> {sc.name}
                </button>
              )}
              <button title="Update this scene to the view as it is now" onClick={() => updateScene(sc.id)}>
                ↻
              </button>
              <button title="Delete this scene" onClick={() => deleteScene(sc.id)}>
                ×
              </button>
            </div>
          ))}
        </div>
      </Section>
      <div className="pm-note">While walking: drag to look around, scroll or use the arrow keys (or W A S D) to move, Q and E to turn, and double-click a spot on the floor to walk there.</div>
    </div>
  );
}

/** The PropertyManager for a Room command, or null when the command is not one of them. */
export function RoomPM({ cmd, unit }: { cmd: Command; unit: UnitSystem }) {
  useApp((s) => s.sel);
  useApp((s) => s.kernel);
  switch (cmd.t) {
    case 'roomWalls':
      return <WallsPM unit={unit} />;
    case 'opening':
      return <OpeningPM cmd={cmd} unit={unit} />;
    case 'place':
      return <PlacePM cmd={cmd} unit={unit} />;
    case 'clearance':
      return <ClearancePM unit={unit} />;
    case 'scenes':
      return <ScenesPM unit={unit} />;
    default:
      return null;
  }
}

export const isRoomCommand = (cmd: Command): boolean => cmd.t === 'roomWalls' || cmd.t === 'opening' || cmd.t === 'place' || cmd.t === 'clearance' || cmd.t === 'scenes';
