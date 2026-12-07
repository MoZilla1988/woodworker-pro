// Pop-up windows: New Document, Options, Cut List, Hardware Library, Design
// Table, Mass Properties, Materials and the shortcut list.

import { useState, type ReactNode } from 'react';
import { createDoc, openDoc } from '../app/actions';
import { getBuilt } from '../app/built';
import { exportPartDxf } from '../app/drawingActions';
import { addHardware, exportCutList } from '../app/io';
import { activeDoc, commit, commitDoc, getState, setState, useApp, workPart } from '../app/store';
import { instances } from '../lib/assembly';
import { bomRows, cutSummary } from '../lib/bom';
import { partDimensions, type Feature, type Id, type Material, type PartDoc, type SheetSize } from '../lib/doc';
import { HARDWARE } from '../lib/hardware';
import { faceArea } from '../lib/measure';
import { setDimension } from '../lib/sketch/solver';
import { formatForInput, formatLength, parseLength, type UnitSystem } from '../lib/units';
import { Icon } from './icons';

function Modal({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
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
  return (
    <Modal title="New Woodworker Pro Document">
      <div className="new-grid">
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
      <input className="wide-input" aria-label="Project name" value={project.name} onChange={(e) => commit({ ...project, name: e.target.value })} />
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
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.item}>
              <td>{r.item}</td>
              <td>{r.name}</td>
              <td>{r.qty}</td>
              <td>{f(r.length)}</td>
              <td>{f(r.width)}</td>
              <td>{f(r.thickness)}</td>
              <td>{r.hardware ? 'Hardware' : r.material}</td>
              <td>
                {!r.hardware && (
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
      <div className="modal-actions">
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

function MassDialog() {
  const project = useApp((s) => s.project);
  const unit = useApp((s) => s.unit);
  const doc = activeDoc();
  const solids = doc?.kind === 'part' ? [getBuilt(doc)] : doc?.kind === 'assembly' ? instances(project, doc).map((i) => getBuilt(i.part, i.configId)) : [];
  let volume = 0;
  let area = 0;
  for (const b of solids) {
    if (!b) continue;
    volume += b.volume;
    for (let i = 0; i < b.faces.length; i++) area += faceArea(b, i);
  }
  const box = doc?.kind === 'part' ? getBuilt(doc)?.bbox : null;
  return (
    <Modal title={`Mass Properties: ${doc?.name ?? ''}`}>
      <table className="readings">
        <tbody>
          <tr>
            <td>Volume</td>
            <td>{unit === 'in' ? `${(volume / 16387.064).toFixed(3)} cubic inches` : `${volume.toFixed(1)} cubic millimetres`}</td>
          </tr>
          <tr>
            <td>Board feet</td>
            <td>{(volume / (25.4 ** 3 * 144)).toFixed(3)}</td>
          </tr>
          <tr>
            <td>Surface area</td>
            <td>{unit === 'in' ? `${(area / 645.16).toFixed(2)} square inches` : `${area.toFixed(1)} square millimetres`}</td>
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
              <td>{solids.length}</td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="hint">Weight is left out on purpose: this app does not keep material densities.</p>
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
    <Modal title="About Woodworker Pro">
      <p>Woodworker Pro is a browser-based 3D design tool for furniture and cabinets. It works the SolidWorks way: sketch, add features, assemble with mates, then make drawings and cut lists.</p>
      <p className="hint">Your work is saved in this browser automatically. Use File &gt; Save Project to keep a copy as a file.</p>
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
    case 'library':
      return <LibraryDialog />;
    case 'designTable':
      return <DesignTableDialog />;
    case 'mass':
      return <MassDialog />;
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
