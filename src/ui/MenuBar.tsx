// The menu bar with the quick-access buttons, the document tabs, and the
// status bar along the bottom.

import { saveBodies } from '../app/bodyActions';
import { useEffect, useState } from 'react';
import { canRedoSketch, canUndoSketch, closeDoc, currentSketch, duplicateDoc, openDoc, redoSketch, sketchTool, startFeature, undoSketch, viewBus } from '../app/actions';
import { startAppearance } from '../app/appearanceActions';
import { startMate } from '../app/assemblyActions';
import { deleteDoc, deleteSelection, rebuild, startExplode, startInterference, startMeasure } from '../app/commands';
import { exportDxf, exportPartDxf, exportPdf } from '../app/drawingActions';
import { exportCutList, exportModel, importStep, openProject, saveProject, saveProjectAs, startNewProject } from '../app/io';
import { fileStatus, openRecent, setFilePrompt, useFiles } from '../app/projectFiles';
import { activeDoc, blocksUndo, getState, redo, setState, undo, useApp, workPart, type DisplayMode } from '../app/store';
import { sketchStatus } from '../view3d/SketchLayer';
import { MOD } from './Dialogs';
import { Icon } from './icons';
import { ProjectName } from './ProjectUI';

interface Item {
  label: string;
  run?: () => void;
  key?: string;
  sep?: boolean;
  checked?: boolean;
  disabled?: boolean;
}

// Undo and redo step through the open sketch while one is open, and through the project otherwise.
const inSketch = (): boolean => !!getState().sketch && !getState().cmd;
const undoNow = (): void => void (inSketch() ? undoSketch() : undo());
const redoNow = (): void => void (inSketch() ? redoSketch() : redo());
const undoState = (): { canUndo: boolean; canRedo: boolean } => {
  const s = getState();
  return inSketch() ? { canUndo: canUndoSketch(), canRedo: canRedoSketch() } : { canUndo: s.past.length > 0 && !s.sketch && !blocksUndo(s.cmd), canRedo: s.future.length > 0 && !s.sketch && !blocksUndo(s.cmd) };
};

function menus(): Record<string, Item[]> {
  const { canUndo, canRedo } = undoState();
  const s = getState();
  const doc = activeDoc();
  const part = workPart();
  const isPart = !!part;
  const asm = doc?.kind === 'assembly';
  const drw = doc?.kind === 'drawing';
  const disp = (m: DisplayMode, label: string): Item => ({ label, run: () => setState({ display: m }), checked: s.display === m, disabled: drw });
  const view = (which: Parameters<typeof viewBus.emit>[0] & { t: 'orient' }, label: string, key: string): Item => ({ label, key, run: () => viewBus.emit(which), disabled: drw });
  return {
    File: [
      { label: 'New Document…', key: `${MOD}+Alt+N`, run: () => setState({ dialog: 'new' }) },
      { label: 'New Project', run: startNewProject },
      { label: 'Open Project…', key: `${MOD}+O`, run: openProject, sep: true },
      { label: 'Open Recent…', run: () => setFilePrompt({ kind: 'recent' }) },
      { label: 'Save Project', key: `${MOD}+S`, run: () => void saveProject(), sep: true },
      { label: 'Save Project As…', key: `${MOD}+Shift+S`, run: () => void saveProjectAs() },
      { label: 'Close Document', run: () => doc && closeDoc(doc.id), disabled: !doc, sep: true },
      { label: 'Make a Copy of This Document', run: () => doc && duplicateDoc(doc.id), disabled: !doc },
      { label: 'Delete This Document', run: () => doc && deleteDoc(doc.id), disabled: !doc },
      { label: 'Import STEP…', run: () => void importStep(), sep: true },
      { label: 'Export STEP', run: () => exportModel('step'), disabled: !doc || drw },
      { label: 'Export STL (3D printing)', run: () => exportModel('stl'), disabled: !doc || drw },
      { label: 'Export Part Outline as DXF (CNC)', run: () => part && exportPartDxf(part.id), disabled: !isPart },
      { label: 'Export Cut List (CSV)', run: exportCutList, disabled: !doc || drw },
      { label: 'Export Drawing as PDF', run: exportPdf, disabled: !drw, sep: true },
      { label: 'Export Sheet as DXF', run: exportDxf, disabled: !drw },
      // The last few projects, numbered as in SolidWorks' File menu.
      ...fileStatus()
        .recents.filter((r) => r.id !== fileStatus().id)
        .slice(0, 4)
        .map((r, i): Item => ({ label: `${i + 1}  ${r.name}${r.fileName ? `  (${r.fileName})` : ''}`, run: () => openRecent(r.id), sep: i === 0 })),
    ],
    Edit: [
      { label: 'Undo', key: `${MOD}+Z`, run: undoNow, disabled: !canUndo },
      { label: 'Redo', key: `${MOD}+Shift+Z`, run: redoNow, disabled: !canRedo },
      { label: 'Rebuild', key: `${MOD}+B`, run: rebuild, sep: true },
      { label: 'Delete', key: 'Del', run: deleteSelection, disabled: !s.sel.length },
    ],
    View: [
      view({ t: 'orient', which: 'front' }, 'Front', `${MOD}+1`),
      view({ t: 'orient', which: 'back' }, 'Back', `${MOD}+2`),
      view({ t: 'orient', which: 'left' }, 'Left', `${MOD}+3`),
      view({ t: 'orient', which: 'right' }, 'Right', `${MOD}+4`),
      view({ t: 'orient', which: 'top' }, 'Top', `${MOD}+5`),
      view({ t: 'orient', which: 'bottom' }, 'Bottom', `${MOD}+6`),
      view({ t: 'orient', which: 'iso' }, 'Isometric', `${MOD}+7`),
      { label: 'Normal To', key: `${MOD}+8`, run: () => viewBus.emit({ t: 'normalTo' }), disabled: drw },
      { label: 'Zoom to Fit', key: 'F', run: () => viewBus.emit({ t: 'fit' }), disabled: drw },
      { ...disp('shadedEdges', 'Shaded With Edges'), sep: true },
      disp('shaded', 'Shaded'),
      disp('hiddenRemoved', 'Hidden Lines Removed'),
      disp('hiddenVisible', 'Hidden Lines Visible'),
      disp('wireframe', 'Wireframe'),
      { label: 'Planes', run: () => setState({ showPlanes: !s.showPlanes }), checked: s.showPlanes, sep: true, disabled: drw },
      { label: 'Sketches', run: () => setState({ showSketches: !s.showSketches }), checked: s.showSketches, disabled: drw },
      { label: 'Section View', run: () => setState({ section: !s.section }), checked: s.section, disabled: drw },
    ],
    Insert: [
      { label: 'Sketch', run: () => sketchTool('select'), disabled: !isPart },
      { label: 'Boss/Base: Extrude…', run: () => startFeature('extrude'), disabled: !isPart, sep: true },
      { label: 'Boss/Base: Revolve…', run: () => startFeature('revolve'), disabled: !isPart },
      { label: 'Boss/Base: Sweep…', run: () => startFeature('sweep'), disabled: !isPart },
      { label: 'Boss/Base: Loft…', run: () => startFeature('loft'), disabled: !isPart },
      { label: 'Cut: Extrude…', run: () => startFeature('cut'), disabled: !isPart, sep: true },
      { label: 'Cut: Revolve…', run: () => startFeature('revolveCut'), disabled: !isPart },
      { label: 'Cut: Sweep…', run: () => startFeature('sweepCut'), disabled: !isPart },
      { label: 'Cut: Loft…', run: () => startFeature('loftCut'), disabled: !isPart },
      { label: 'Features: Fillet/Round…', run: () => startFeature('fillet'), disabled: !isPart, sep: true },
      { label: 'Features: Chamfer…', run: () => startFeature('chamfer'), disabled: !isPart },
      { label: 'Features: Shell…', run: () => startFeature('shell'), disabled: !isPart },
      { label: 'Features: Hole Wizard…', run: () => startFeature('hole'), disabled: !isPart },
      { label: 'Features: Save Bodies…', run: saveBodies, disabled: !isPart },
      { label: 'Pattern/Mirror: Linear Pattern…', run: () => startFeature('linearPattern'), disabled: !isPart, sep: true },
      { label: 'Pattern/Mirror: Circular Pattern…', run: () => startFeature('circularPattern'), disabled: !isPart },
      { label: 'Pattern/Mirror: Mirror…', run: () => startFeature('mirror'), disabled: !isPart },
      { label: 'Weldments: Structural Member…', run: () => startFeature('structuralMember'), disabled: !isPart, sep: true },
      { label: 'Weldments: Trim/Extend…', run: () => startFeature('trimExtend'), disabled: !isPart },
      { label: 'Weldments: End Cap…', run: () => startFeature('endCap'), disabled: !isPart },
      { label: 'Weldments: Gusset…', run: () => startFeature('gusset'), disabled: !isPart },
      { label: 'Reference Geometry: Plane…', run: () => startFeature('plane'), disabled: !isPart, sep: true },
      { label: 'Component: Existing Part/Assembly…', run: () => setState({ cmd: { t: 'insert' }, leftTab: 'pm' }), disabled: !asm, sep: true },
      { label: 'Mate…', run: startMate, disabled: !asm },
      { label: 'Exploded View…', run: startExplode, disabled: !asm },
    ],
    Tools: [
      { label: 'Appearance…', run: startAppearance, disabled: !doc || drw },
      { label: 'Measure…', run: startMeasure, disabled: !doc || drw },
      { label: 'Mass Properties…', run: () => setState({ dialog: 'mass' }), disabled: !doc || drw },
      { label: 'Interference Detection…', run: startInterference, disabled: !asm },
      { label: 'Cut List…', run: () => setState({ dialog: 'cutList' }), disabled: !doc || drw, sep: true },
      { label: 'Sheet Layout (Nesting)…', run: () => setState({ dialog: 'nesting' }), disabled: !doc || drw },
      { label: 'Weldment Cut List…', run: () => setState({ dialog: 'weldCutList' }), disabled: !isPart },
      { label: 'Equations…', run: () => setState({ dialog: 'equations' }), disabled: !isPart },
      { label: 'Design Table…', run: () => setState({ dialog: 'designTable' }), disabled: !isPart },
      { label: 'Hardware Library…', run: () => setState({ dialog: 'library' }) },
      { label: 'Materials…', run: () => setState({ dialog: 'materials' }), sep: true },
      { label: 'Options…', run: () => setState({ dialog: 'options' }) },
    ],
    Window: s.project.docs.map((d) => ({ label: `${d.kind === 'part' ? 'Part' : d.kind === 'assembly' ? 'Assembly' : 'Drawing'}: ${d.name}`, run: () => openDoc(d.id), checked: d.id === s.active })),
    Help: [
      { label: 'Mouse and Keyboard', run: () => setState({ dialog: 'shortcuts' }) },
      { label: 'About Liquidworks', run: () => setState({ dialog: 'about' }) },
    ],
  };
}

export function MenuBar() {
  useApp((s) => s.tick);
  useFiles((f) => f.recents);
  const dirty = useFiles((f) => f.dirty);
  const [open, setOpen] = useState<string | null>(null);
  const all = menus();
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(null);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);
  const { canUndo, canRedo } = undoState();
  return (
    <div className="menubar">
      <span className="brand">Liquidworks</span>
      {Object.keys(all).map((m) => (
        <div key={m} className="menu-wrap" onPointerDown={(e) => e.stopPropagation()}>
          <button className={`menu-title${open === m ? ' on' : ''}`} onClick={() => setOpen(open === m ? null : m)} onMouseEnter={() => open && setOpen(m)}>
            {m}
          </button>
          {open === m && (
            <div className="menu-drop" role="menu">
              {all[m].length === 0 && <div className="menu-none">No documents yet</div>}
              {all[m].map((it) => (
                <button
                  key={it.label}
                  role="menuitem"
                  className={`${it.sep ? 'sep' : ''}${it.checked ? ' checked' : ''}`}
                  disabled={it.disabled}
                  onClick={() => {
                    setOpen(null);
                    it.run?.();
                  }}
                >
                  <span>{it.label}</span>
                  {it.key && <kbd>{it.key}</kbd>}
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
      <div className="quick">
        <button title="New" aria-label="New" onClick={() => setState({ dialog: 'new' })}>
          <Icon name="newDoc" size={18} />
        </button>
        <button title={`Open Project (${MOD}+O)`} aria-label="Open Project" onClick={openProject}>
          <Icon name="open" size={18} />
        </button>
        <button title={`Save Project (${MOD}+S)${dirty ? ': there are unsaved changes' : ''}`} aria-label="Save Project" className={dirty ? 'save-dirty' : ''} onClick={() => void saveProject()}>
          <Icon name="save" size={18} />
        </button>
        <button title={`Undo (${MOD}+Z)`} aria-label="Undo" disabled={!canUndo} onClick={undoNow}>
          <Icon name="undo" size={18} />
        </button>
        <button title={`Redo (${MOD}+Shift+Z)`} aria-label="Redo" disabled={!canRedo} onClick={redoNow}>
          <Icon name="redo" size={18} />
        </button>
        <button title={`Rebuild (${MOD}+B)`} aria-label="Rebuild" onClick={rebuild}>
          <Icon name="rebuild" size={18} />
        </button>
        <button title="Options" aria-label="Options" onClick={() => setState({ dialog: 'options' })}>
          <Icon name="options" size={18} />
        </button>
      </div>
      <ProjectName />
    </div>
  );
}

export function DocTabs() {
  const project = useApp((s) => s.project);
  const open = useApp((s) => s.open);
  const active = useApp((s) => s.active);
  return (
    <div className="doc-tabs" role="tablist" aria-label="Open documents">
      {open.map((id) => {
        const d = project.docs.find((x) => x.id === id);
        if (!d) return null;
        return (
          <div key={id} className={`doc-tab${id === active ? ' on' : ''}`} role="tab" aria-selected={id === active} onClick={() => id !== active && openDoc(id)}>
            <Icon name={d.kind} size={16} />
            <span>{d.name}</span>
            <button
              aria-label={`Close ${d.name}`}
              title="Close (the document stays in the project; reopen it from the Window menu)"
              onClick={(e) => {
                e.stopPropagation();
                closeDoc(id);
              }}
            >
              ×
            </button>
          </div>
        );
      })}
      <button className="doc-new" title="New document" onClick={() => setState({ dialog: 'new' })}>
        +
      </button>
    </div>
  );
}

const TOOL_HINT: Record<string, string> = {
  select: 'Click sketch entities to select them; drag them to move. Hold Ctrl to select several.',
  line: 'Line: click to start, click again for each corner. Double-click or Esc to finish.',
  centerline: 'Centerline: click two points.',
  rect: 'Corner Rectangle: click one corner, then the opposite corner.',
  centerRect: 'Center Rectangle: click the middle, then a corner.',
  circle: 'Circle: click the centre, then a point on the edge.',
  arc3: '3 Point Arc: click the two ends, then a point on the arc.',
  tangentArc: 'Tangent Arc: click the end of a line, then where the arc ends.',
  centerArc: 'Centerpoint Arc: click the centre, the start, then the end.',
  ellipse: 'Ellipse: click the centre, then the long radius, then the short radius.',
  spline: 'Spline: click points; double-click to finish.',
  slot: 'Straight Slot: click the two centres, then the width.',
  point: 'Point: click to place points.',
  dimension: 'Smart Dimension: click a line or circle (or two things), click to place it, then type the size and press Enter.',
  trim: 'Trim Entities: click the pieces to remove.',
};

export function StatusBar() {
  const toastText = useApp((s) => s.toast);
  const sketch = useApp((s) => s.sketch);
  const unit = useApp((s) => s.unit);
  const cmd = useApp((s) => s.cmd);
  useApp((s) => s.project);
  useApp((s) => s.active);
  const doc = activeDoc();
  const sk = currentSketch();
  const st = sk ? sketchStatus(sk).status : null;
  const hint = toastText ?? (sketch ? TOOL_HINT[sketch.tool] : cmd ? 'Set the options on the left, then click the green check.' : doc ? 'Ready' : 'Choose File > New to begin.');
  return (
    <div className="statusbar">
      <span className={`status-hint${toastText ? ' toast' : ''}`} role="status">
        {hint}
      </span>
      {st && <span className={`status-def status-${st}`}>{st === 'fully' ? 'Fully Defined' : st === 'over' ? 'Over Defined' : 'Under Defined'}</span>}
      <span className="status-mode">{sk ? `Editing ${sk.name}` : doc ? `Editing ${doc.kind === 'part' ? 'Part' : doc.kind === 'assembly' ? 'Assembly' : 'Drawing'}` : ''}</span>
      <select className="status-units" aria-label="Unit system" value={unit} onChange={(e) => setState({ unit: e.target.value as 'mm' | 'in' })}>
        <option value="mm">MMGS (mm)</option>
        <option value="in">IPS (inch)</option>
      </select>
    </div>
  );
}
