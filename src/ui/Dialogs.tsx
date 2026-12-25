// Pop-up windows: New Document, Options, Cut List, Hardware Library, Design
// Table, Mass Properties, Materials and the shortcut list.

import { useState, type ReactNode } from 'react';
import { createDoc, openDoc } from '../app/actions';
import { getBuilt, getBuiltBase } from '../app/built';
import { exportPartDxf } from '../app/drawingActions';
import { addHardware, exportCutList } from '../app/io';
import { activeDoc, commit, commitDoc, getState, setState, useApp, workPart } from '../app/store';
import { instances } from '../lib/assembly';
import { bomRows, cutSummary } from '../lib/bom';
import { jointHardware } from '../lib/joinery';
import { densityOf, materialFor, partDimensions, renameGlobal, type Feature, type Id, type Material, type PartDoc, type SheetSize } from '../lib/doc';
import { HARDWARE } from '../lib/hardware';
import { faceArea, meshMass } from '../lib/measure';
import { add, qRotate, type Quat, type Vec3 } from '../lib/quat';
import { fLocal } from '../lib/sheetmetal';
import { setDimension } from '../lib/sketch/solver';
import { formatForInput, formatLength, parseLength, type UnitSystem } from '../lib/units';
import { solveEquations } from '../lib/equations';
import { NewRoomForm } from './RoomPM';
import { Icon } from './icons';
import { WelcomeProjects } from './ProjectUI';
import { NestingDialog } from './NestingDialog';
import { WeldCutListDialog } from './WeldmentPM';

export function Modal({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  const close = () => setState({ dialog: null });
  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && getState().project.docs.length > 0 && close()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-label={title}>
        <div className="modal-head">
          <span>{title}</span>
          <button aria-label="Close" onClick={close}>
            ×
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

function NewDialog() {
  const docs = useApp((s) => s.project.docs);
  const [size, setSize] = useState<SheetSize>('A3');
  const [room, setRoom] = useState(false);
  if (room)
    return (
      <Modal title="New Room">
        <NewRoomForm onBack={() => setRoom(false)} />
      </Modal>
    );
  return (
    <Modal title="New Liquidworks Document">
      <div className="new-grid four">
        <button onClick={() => createDoc('part')}>
          <Icon name="part" size={56} />
          <b>Part</b>
          <span>a 3D representation of a single design component</span>
        </button>
        <button onClick={() => createDoc('assembly')}>
          <Icon name="assembly" size={56} />
          <b>Assembly</b>
          <span>a 3D arrangement of parts and/or other assemblies</span>
        </button>
        <button onClick={() => createDoc('drawing', size)}>
          <Icon name="drawing" size={56} />
          <b>Drawing</b>
          <span>a 2D engineering drawing, typically of a part or assembly</span>
        </button>
        <button onClick={() => setRoom(true)}>
          <Icon name="room" size={56} />
          <b>Room</b>
          <span>walls, doors and windows to fit your furniture into</span>
        </button>
      </div>
      <label className="new-size">
        Drawing sheet size{' '}
        <select value={size} onChange={(e) => setSize(e.target.value as SheetSize)}>
          {(['A4', 'A3', 'A2', 'A1', 'A0', 'A', 'B', 'C', 'D', 'E'] as SheetSize[]).map((s) => (
            <option key={s} value={s}>
              {s} {s.length === 1 ? '(ANSI, landscape)' : '(ISO, landscape)'}
            </option>
          ))}
        </select>
      </label>
      {docs.length === 0 && <WelcomeProjects />}
      {docs.length > 0 && (
        <>
          <h4>Or open a document in this project</h4>
          <div className="doc-list">
            {docs.map((d) => (
              <button
                key={d.id}
                onClick={() => {
                  openDoc(d.id);
                  setState({ dialog: null });
                }}
              >
                <Icon name={d.kind} size={18} /> {d.name}
              </button>
            ))}
          </div>
        </>
      )}
    </Modal>
  );
}

function OptionsDialog() {
  const unit = useApp((s) => s.unit);
  const project = useApp((s) => s.project);
  return (
    <Modal title="Options">
      <h4>Units</h4>
      <label className="check">
        <input type="radio" checked={unit === 'mm'} onChange={() => setState({ unit: 'mm' })} /> MMGS (millimetres)
      </label>
      <label className="check">
        <input type="radio" checked={unit === 'in'} onChange={() => setState({ unit: 'in' })} /> IPS (inches, shown as fractions)
      </label>
      <p className="hint">You can type either unit in any size box at any time, for example 3/4", 19mm or 1' 2 1/2.</p>
      <h4>Project name</h4>
      <input className="wide-input" aria-label="Project name in Options" value={project.name} onChange={(e) => commit({ ...project, name: e.target.value })} />
      <h4>Materials</h4>
      <button onClick={() => setState({ dialog: 'materials' })}>Edit the material list…</button>
    </Modal>
  );
}

function CutListDialog() {
  const project = useApp((s) => s.project);
  const unit = useApp((s) => s.unit);
  const doc = activeDoc();
  if (!doc || doc.kind === 'drawing') return <Modal title="Cut List">Open a part or an assembly to see its cut list.</Modal>;
  const rows = bomRows(project, doc, getBuilt, 'parts');
  const sum = cutSummary(rows);
  const f = (v?: number) => (v === undefined ? '' : formatLength(v, unit));
  const joinery = rows.some((r) => r.joinery);
  const loose = doc.kind === 'assembly' ? jointHardware(project, doc, getBuiltBase) : [];
  return (
    <Modal title={`Cut List: ${doc.name}`} wide>
      <table className="grid">
        <thead>
          <tr>
            <th>Item</th>
            <th>Part</th>
            <th>Qty</th>
            <th>Length</th>
            <th>Width</th>
            <th>Thickness</th>
            <th>Material</th>
            {joinery && <th title="Joinery cut on the part. Tenons, tongues and tails are already included in the length.">Joinery</th>}
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.item}>
              <td>{r.item}</td>
              <td>{r.body && r.description ? `${r.name}: ${r.description}` : r.name}</td>
              <td>{r.qty}</td>
              <td>{f(r.length)}</td>
              <td>{f(r.width)}</td>
              <td>{f(r.thickness)}</td>
              <td>{r.hardware ? 'Hardware' : r.material}</td>
              {joinery && <td>{r.joinery}</td>}
              <td>
                {!r.hardware && !r.body && (
                  <button title="A 1:1 outline of this part for a CNC router or laser" onClick={() => exportPartDxf(r.docId)}>
                    DXF
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="summary">
        {Object.entries(sum.boardFeet).map(([m, v]) => (
          <span key={m}>
            {m}: {v.toFixed(2)} board feet
          </span>
        ))}
        {Object.entries(sum.sheetArea).map(([m, v]) => (
          <span key={m}>
            {m}: {unit === 'in' ? `${(v * 10.7639).toFixed(1)} sq ft` : `${v.toFixed(2)} m²`} ({(v / 2.9768).toFixed(2)} sheets of 4x8)
          </span>
        ))}
      </div>
      {loose.length > 0 && (
        <div className="summary">
          {loose.map((h, i) => (
            <span key={i}>{h.kind === 'dowel' ? `Dowels ${formatLength(h.diameter ?? 0, unit)} × ${formatLength(h.length ?? 0, unit)}: ${h.qty}` : `Biscuits #${h.size}: ${h.qty}`}</span>
          ))}
        </div>
      )}
      <div className="modal-actions">
        <button title="Lay the sheet-goods parts out on plywood sheets" onClick={() => setState({ dialog: 'nesting' })}>
          Sheet Layout…
        </button>
        <button onClick={exportCutList}>Export CSV</button>
      </div>
    </Modal>
  );
}

function LibraryDialog() {
  const doc = activeDoc();
  return (
    <Modal title="Hardware Library">
      <p className="hint">{doc?.kind === 'assembly' ? `Click an item to add it to ${doc.name}.` : 'Click an item to add it to the project as a part. Open an assembly first to drop it straight in.'} Sizes are configurations of the part. Hardware shows in the bill of materials, not in the cut list.</p>
      <div className="doc-list">
        {HARDWARE.map((h) => (
          <button key={h.key} onClick={() => addHardware(h.key)}>
            <Icon name="part" size={18} /> <b>{h.name}</b> <span className="hint">{h.description}</span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

/** Set a dimension for one configuration; the first (Default) row changes the part itself. */
function setDimFor(part: PartDoc, configId: Id, key: string, value: number): PartDoc {
  if (configId !== part.configs[0].id) return { ...part, configs: part.configs.map((c) => (c.id === configId ? { ...c, dims: { ...c.dims, [key]: value } } : c)) };
  const [name, featName] = key.split('@');
  return {
    ...part,
    features: part.features.map((f): Feature => {
      if (f.name !== featName) return f;
      switch (f.type) {
        case 'sketch': {
          const d = f.dims.find((x) => x.name === name);
          if (!d) return f;
          const r = setDimension(f, d.id, value);
          return { ...f, points: r.points, entities: r.entities, dims: f.dims.map((x) => (x.id === d.id ? { ...x, value } : x)) };
        }
        case 'extrude':
          return name === 'D1' ? { ...f, depth: value } : name === 'D2' ? { ...f, depth2: value } : { ...f, thin: value };
        case 'revolve':
          return { ...f, angle: value };
        case 'shell':
          return { ...f, thickness: value };
        case 'fillet':
          return { ...f, radius: value };
        case 'chamfer':
          return { ...f, distance: value };
        case 'plane':
          return { ...f, offset: value };
        case 'linearPattern':
          return name === 'D1' ? { ...f, spacing: value } : { ...f, count: Math.max(1, Math.round(value)) };
        case 'circularPattern':
          return name === 'D1' ? { ...f, count: Math.max(1, Math.round(value)) } : { ...f, angle: value };
        case 'hole':
          return name === 'D1' ? { ...f, diameter: value } : { ...f, depth: value };
        default:
          return f;
      }
    }),
  };
}

function Cell({ value, plain, unit, onChange }: { value: number; plain: boolean; unit: UnitSystem; onChange: (v: number) => void }) {
  const shown = plain ? String(Math.round(value * 1000) / 1000) : formatForInput(value, unit);
  const [text, setText] = useState<string | null>(null);
  const apply = () => {
    if (text === null) return;
    const v = plain ? Number(text) : parseLength(text, unit);
    setText(null);
    if (v !== null && Number.isFinite(v) && v !== value) onChange(v);
  };
  return <input value={text ?? shown} onChange={(e) => setText(e.target.value)} onBlur={apply} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />;
}

function DesignTableDialog() {
  useApp((s) => s.project);
  const unit = useApp((s) => s.unit);
  const part = workPart();
  if (!part) return <Modal title="Design Table">Open a part first.</Modal>;
  const dims = partDimensions(part);
  const feats = part.features.filter((f) => f.type !== 'sketch');
  const plain = (key: string, angle?: boolean) => {
    const [name, featName] = key.split('@');
    const f = part.features.find((x) => x.name === featName);
    return !!angle || (f?.type === 'linearPattern' && name === 'D2') || (f?.type === 'circularPattern' && name === 'D1');
  };
  return (
    <Modal title={`Design Table: ${part.name}`} wide>
      <p className="hint">One row per configuration, one column per dimension. Change a number to give that configuration its own size. The last columns switch features off (S = suppressed, U = unsuppressed) per configuration.</p>
      <div className="grid-scroll">
        <table className="grid design">
          <thead>
            <tr>
              <th>Configuration</th>
              {dims.map((d) => (
                <th key={d.key}>{d.key}</th>
              ))}
              {feats.map((f) => (
                <th key={f.id}>$STATE@{f.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {part.configs.map((c, ci) => (
              <tr key={c.id}>
                <td>
                  <input
                    value={c.name}
                    aria-label="Configuration name"
                    onChange={(e) => commitDoc({ ...part, configs: part.configs.map((x) => (x.id === c.id ? { ...x, name: e.target.value } : x)) })}
                    disabled={ci === 0}
                  />
                </td>
                {dims.map((d) => (
                  <td key={d.key} className={ci > 0 && c.dims[d.key] !== undefined ? 'own' : ''}>
                    <Cell value={ci === 0 ? d.value : (c.dims[d.key] ?? d.value)} plain={plain(d.key, d.angle)} unit={unit} onChange={(v) => commitDoc(setDimFor(part, c.id, d.key, v))} />
                  </td>
                ))}
                {feats.map((f) => {
                  const sup = c.suppressed[f.id] ?? !!f.suppressed;
                  return (
                    <td key={f.id}>
                      <button
                        className={sup ? 'state s' : 'state'}
                        onClick={() =>
                          commitDoc(ci === 0 ? { ...part, features: part.features.map((x) => (x.id === f.id ? { ...x, suppressed: !sup } : x)) } : { ...part, configs: part.configs.map((x) => (x.id === c.id ? { ...x, suppressed: { ...x.suppressed, [f.id]: !sup } } : x)) })
                        }
                      >
                        {sup ? 'S' : 'U'}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="modal-actions">
        <button
          onClick={() => {
            const n = part.configs.length;
            commitDoc({ ...part, configs: [...part.configs, { id: `c${Date.now().toString(36)}`, name: `Configuration${n}`, dims: {}, suppressed: {} }] });
          }}
        >
          Add a configuration (row)
        </button>
        <button onClick={() => setState({ dialog: null })}>Close</button>
      </div>
    </Modal>
  );
}

/**
 * A text box that applies when you press Enter or leave it, not on every key: each change is one
 * undo step and one rebuild of the part, instead of one per letter typed.
 */
function TextCell({ value, label, className, placeholder, onChange }: { value: string; label: string; className?: string; placeholder?: string; onChange: (v: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const apply = () => {
    if (text === null) return;
    setText(null);
    if (text !== value) onChange(text);
  };
  return (
    <input
      aria-label={label}
      className={className}
      placeholder={placeholder}
      value={text ?? value}
      onChange={(e) => setText(e.target.value)}
      onBlur={apply}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          e.stopPropagation();
          setText(null);
        }
      }}
    />
  );
}

function EquationsDialog() {
  useApp((s) => s.project);
  const unit = useApp((s) => s.unit);
  const part = workPart();
  const [newDim, setNewDim] = useState('');
  if (!part) return <Modal title="Equations">Open a part first.</Modal>;
  const eqUnit = part.eqUnit ?? unit;
  const globals = part.globals ?? [];
  const equations = part.equations ?? [];
  const dims = partDimensions(part);
  const cur = dims.map((d) => ({ key: d.key, value: d.value, plain: d.angle || d.count }));
  const res = solveEquations(globals, equations, cur, eqUnit);
  const save = (patch: Partial<PartDoc>) => commitDoc({ ...part, eqUnit, ...patch });
  const plainOf = (key: string) => !!cur.find((d) => d.key === key)?.plain;
  const show = (key: string, v: number | undefined) => (v === undefined ? '' : plainOf(key) ? String(Math.round(v * 1000) / 1000) : formatLength(v, unit));
  const free = dims.filter((d) => !equations.some((e) => e.name === d.key));
  const row = (list: typeof globals, i: number, which: 'globals' | 'equations') => {
    const e = list[i];
    const value = which === 'globals' ? res.globals[e.name] : res.dims[e.name];
    const set = (patch: Partial<typeof e>) => save({ [which]: list.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
    return (
      <tr key={`${which}${i}`} className={res.errors[e.name] ? 'bad' : ''}>
        <td>{which === 'globals' ? <TextCell label="Name" value={e.name} onChange={(v) => commitDoc(renameGlobal({ ...part, eqUnit }, i, v.replace(/"/g, '').trim()))} /> : <code>"{e.name}"</code>}</td>
        <td>
          = <TextCell label="Value / Equation" className="expr" value={e.expr} onChange={(v) => set({ expr: v })} placeholder='e.g. "Width" / 2 - 18' />
        </td>
        <td title={res.errors[e.name]}>{res.errors[e.name] ? `⚠ ${res.errors[e.name]}` : which === 'globals' ? String(Math.round((value ?? 0) * 10000) / 10000) : show(e.name, value)}</td>
        <td>
          <button aria-label="Delete" onClick={() => save({ [which]: list.filter((_, j) => j !== i) })}>
            ×
          </button>
        </td>
      </tr>
    );
  };
  return (
    <Modal title={`Equations, Global Variables, and Dimensions: ${part.name}`} wide>
      <p className="hint">
        Global variables hold sizes you use in many places, like the cabinet width. Equations set a dimension from them, for example <code>"D1@Sketch1" = "Width" / 2 - 18</code>. Put names in double quotes. Numbers are in{' '}
        <select aria-label="Equation units" value={eqUnit} onChange={(ev) => save({ eqUnit: ev.target.value as 'mm' | 'in' })}>
          <option value="mm">millimetres</option>
          <option value="in">inches</option>
        </select>
        ; angles in degrees. You can use + − × ÷ ^, brackets, sin, cos, tan, sqr, abs, int, min, max.
      </p>
      <table className="grid equations">
        <thead>
          <tr>
            <th>Name</th>
            <th>Value / Equation</th>
            <th>Evaluates to</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr className="group">
            <td colSpan={4}>Global Variables</td>
          </tr>
          {globals.map((_, i) => row(globals, i, 'globals'))}
          <tr>
            <td colSpan={4}>
              <button onClick={() => save({ globals: [...globals, { name: `Var${globals.length + 1}`, expr: '100' }] })}>Add global variable</button>
            </td>
          </tr>
          <tr className="group">
            <td colSpan={4}>Equations</td>
          </tr>
          {equations.map((_, i) => row(equations, i, 'equations'))}
          <tr>
            <td colSpan={4}>
              <select aria-label="Dimension" value={newDim} onChange={(ev) => setNewDim(ev.target.value)}>
                <option value="">Pick a dimension…</option>
                {free.map((d) => (
                  <option key={d.key} value={d.key}>
                    {d.key} ({show(d.key, d.value)})
                  </option>
                ))}
              </select>{' '}
              <button
                disabled={!newDim}
                onClick={() => {
                  const d = dims.find((x) => x.key === newDim);
                  if (!d) return;
                  const plain = d.angle || d.count;
                  const v = plain ? d.value : eqUnit === 'in' ? d.value / 25.4 : d.value;
                  save({ equations: [...equations, { name: d.key, expr: String(Math.round(v * 10000) / 10000) }] });
                  setNewDim('');
                }}
              >
                Add equation
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <p className="hint">Press Enter or click away to apply what you typed. Dimensions set by an equation follow it: change the global variable and the part rebuilds. Renaming a global variable renames it in the equations that use it.</p>
    </Modal>
  );
}

function MassDialog() {
  const project = useApp((s) => s.project);
  const unit = useApp((s) => s.unit);
  const [csys, setCsys] = useState('');
  const doc = activeDoc();
  const items =
    doc?.kind === 'part'
      ? [{ part: doc, built: getBuilt(doc), pose: null as null | { pos: Vec3; quat: Quat } }]
      : doc?.kind === 'assembly'
        ? instances(project, doc)
            .filter((i) => !i.part.room)
            .map((i) => ({ part: i.part, built: getBuilt(i.part, i.configId), pose: i.pose as { pos: Vec3; quat: Quat } }))
        : [];
  let volume = 0;
  let area = 0;
  let mass = 0;
  let massKnown = true;
  const moment: Vec3 = [0, 0, 0];
  for (const { part, built, pose } of items) {
    if (!built) continue;
    volume += built.volume;
    if (built.area !== undefined) area += built.area;
    else for (let i = 0; i < built.faces.length; i++) area += faceArea(built, i);
    const density = densityOf(materialFor(project, part.material));
    if (density === undefined) massKnown = false;
    const m = built.volume * 1e-9 * (density ?? 0);
    mass += m;
    let c = built.centre ?? meshMass(built.positions, built.indices).centre;
    if (pose) c = add(pose.pos, qRotate(pose.quat, c));
    for (let k = 0; k < 3; k++) moment[k] += c[k] * (density === undefined ? built.volume : m);
  }
  const total = massKnown && mass > 0 ? mass : volume;
  let centre: Vec3 = total > 0 ? [moment[0] / total, moment[1] / total, moment[2] / total] : [0, 0, 0];
  const systems = doc?.kind === 'part' ? doc.features.filter((f) => f.type === 'coordSys') : [];
  const frame = csys && doc?.kind === 'part' ? getBuilt(doc)?.planes[csys] : undefined;
  if (frame) centre = fLocal(frame, centre);
  const box = doc?.kind === 'part' ? getBuilt(doc)?.bbox : null;
  // Millimetres here go to 2 decimal places, like SolidWorks' MMGS mass properties.
  const len3 = (v: Vec3) => (unit === 'in' ? v.map((x) => formatLength(x, unit)).join(', ') : `${v.map((x) => (Math.abs(x) < 0.005 ? 0 : x).toFixed(2)).join(', ')} mm`);
  return (
    <Modal title={`Mass Properties: ${doc?.name ?? ''}`}>
      {systems.length > 0 && (
        <label className="pm-row">
          Output coordinate system{' '}
          <select value={csys} onChange={(e) => setCsys(e.target.value)}>
            <option value="">-- default --</option>
            {systems.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <table className="readings">
        <tbody>
          {doc?.kind === 'part' && (
            <tr>
              <td>Material</td>
              <td>
                {doc.material}
                {massKnown ? ` (${densityOf(materialFor(project, doc.material))} kg/m³)` : ''}
              </td>
            </tr>
          )}
          <tr>
            <td>Mass</td>
            <td>{massKnown ? (unit === 'in' ? `${(mass * 2.20462).toFixed(3)} pounds` : `${(mass * 1000).toFixed(2)} grams`) : 'Set a density in Tools > Materials'}</td>
          </tr>
          <tr>
            <td>Volume</td>
            <td>{unit === 'in' ? `${(volume / 16387.064).toFixed(3)} cubic inches` : `${volume.toFixed(2)} cubic millimetres`}</td>
          </tr>
          <tr>
            <td>Surface area</td>
            <td>{unit === 'in' ? `${(area / 645.16).toFixed(2)} square inches` : `${area.toFixed(2)} square millimetres`}</td>
          </tr>
          <tr>
            <td>Centre of mass (X, Y, Z)</td>
            <td data-testid="com">{len3(centre)}</td>
          </tr>
          <tr>
            <td>Board feet</td>
            <td>{(volume / (25.4 ** 3 * 144)).toFixed(3)}</td>
          </tr>
          {box && (
            <tr>
              <td>Overall size</td>
              <td>
                {formatLength(box.max[0] - box.min[0], unit)} × {formatLength(box.max[1] - box.min[1], unit)} × {formatLength(box.max[2] - box.min[2], unit)}
              </td>
            </tr>
          )}
          {doc?.kind === 'assembly' && (
            <tr>
              <td>Parts</td>
              <td>{items.length}</td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="hint">
        Mass uses each material's density (Tools &gt; Materials). Centre of mass is measured from {frame ? systems.find((f) => f.id === csys)?.name : 'the origin'}.
      </p>
    </Modal>
  );
}

function MaterialsDialog() {
  const project = useApp((s) => s.project);
  const set = (i: number, patch: Partial<Material>) => {
    const old = project.materials[i];
    const materials = project.materials.map((m, j) => (j === i ? { ...m, ...patch } : m));
    // Parts follow a renamed material.
    const docs = patch.name && patch.name !== old.name ? project.docs.map((d) => (d.kind === 'part' && d.material === old.name ? { ...d, material: patch.name! } : d)) : project.docs;
    commit({ ...project, materials, docs });
  };
  return (
    <Modal title="Materials">
      <table className="grid">
        <thead>
          <tr>
            <th>Name</th>
            <th>Bought as</th>
            <th>Colour</th>
            <th>Density (kg/m³)</th>
          </tr>
        </thead>
        <tbody>
          {project.materials.map((m, i) => (
            <tr key={i}>
              <td>
                <input value={m.name} aria-label="Material name" onChange={(e) => set(i, { name: e.target.value })} />
              </td>
              <td>
                <select value={m.kind} onChange={(e) => set(i, { kind: e.target.value as Material['kind'] })}>
                  <option value="sheet">Sheet (plywood, MDF)</option>
                  <option value="solid">Solid wood / other</option>
                </select>
              </td>
              <td>
                <input type="color" value={m.color} aria-label="Colour" onChange={(e) => set(i, { color: e.target.value })} />
              </td>
              <td>
                <input
                  type="number"
                  min={0}
                  aria-label="Density"
                  style={{ width: 80 }}
                  value={densityOf(m) ?? ''}
                  onChange={(e) => set(i, { density: e.target.value === '' ? undefined : Math.max(0, Number(e.target.value)) })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="modal-actions">
        <button onClick={() => commit({ ...project, materials: [...project.materials, { name: `Material ${project.materials.length + 1}`, kind: 'solid', color: '#d8c3a0' }] })}>Add a material</button>
      </div>
    </Modal>
  );
}

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = mac ? '⌘' : 'Ctrl';

function ShortcutsDialog() {
  const rows: [string, string][] = [
    ['Rotate the view', 'Drag with the middle mouse button, or drag on empty space; on a trackpad hold Alt and drag'],
    ['Pan', 'Drag with the right mouse button (on empty space in an assembly), or Ctrl + middle drag'],
    ['Zoom', 'Scroll wheel or two-finger scroll; pinch on a trackpad'],
    ['Zoom to fit', 'F'],
    ['Front, Back, Left, Right, Top, Bottom, Isometric', `${MOD} + 1 … 7`],
    ['Normal To (look straight at the selected plane, face or sketch)', `${MOD} + 8`],
    ['Select several things', `Hold Ctrl, ${mac ? '⌘ ' : ''}or Shift and click`],
    ['OK (green check)', 'Enter'],
    ['Cancel a command or tool', 'Esc'],
    ['Delete the selection', 'Delete or Backspace'],
    ['Undo / Redo', `${MOD} + Z / ${MOD} + Shift + Z`],
    ['Rebuild', `${MOD} + B`],
    ['Save the project to a file', `${MOD} + S`],
    ['New document / Open project', `${MOD} + Alt + N / ${MOD} + O`],
    ['Line, Circle, Rectangle, Smart Dimension (while sketching)', 'L, C, R, D'],
    ['Move a component', 'Drag it in the assembly'],
    ['Rotate a component', 'Drag it with the right mouse button'],
    ['Edit a feature or sketch', 'Double-click it in the tree, or right-click for the menu'],
    ['Roll back', 'Drag the blue bar in the tree upward; double-click it to roll to the end'],
  ];
  return (
    <Modal title="Mouse and keyboard" wide>
      <table className="readings">
        <tbody>
          {rows.map(([a, b]) => (
            <tr key={a}>
              <td>{a}</td>
              <td>{b}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Modal>
  );
}

function AboutDialog() {
  return (
    <Modal title="About Liquidworks">
      <p>Liquidworks is a browser-based 3D design tool for furniture and cabinets. It works the SolidWorks way: sketch, add features, assemble with mates, then make drawings and cut lists.</p>
      <p className="hint">Your work is saved in this browser automatically. Use File &gt; Save Project to keep a copy as a file.</p>
      <p className="hint" data-build={__BUILD__.sha}>
        Version: {new Date(__BUILD__.built).toLocaleString()} ({__BUILD__.sha}). If this is older than the latest update, reload the page with Cmd+Shift+R (Ctrl+Shift+R on Windows).
      </p>
    </Modal>
  );
}

export function Dialogs() {
  const dialog = useApp((s) => s.dialog);
  switch (dialog) {
    case 'new':
      return <NewDialog />;
    case 'options':
      return <OptionsDialog />;
    case 'cutList':
      return <CutListDialog />;
    case 'nesting':
      return <NestingDialog />;
    case 'library':
      return <LibraryDialog />;
    case 'designTable':
      return <DesignTableDialog />;
    case 'mass':
      return <MassDialog />;
    case 'equations':
      return <EquationsDialog />;
    case 'weldCutList':
      return <WeldCutListDialog />;
    case 'materials':
      return <MaterialsDialog />;
    case 'shortcuts':
      return <ShortcutsDialog />;
    case 'about':
      return <AboutDialog />;
    default:
      return null;
  }
}
