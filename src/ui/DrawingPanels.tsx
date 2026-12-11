// PropertyManager pages for drawings: placing views, dimension and annotation
// tools, and the properties of whatever is selected on the sheet.

import { deleteSheet, drawingOf, patchAnnotation, patchDim, patchSheet, patchView, placeStandard3, sheetOf, updateSheet } from '../app/drawingActions';
import { cancelCommand } from '../app/actions';
import { commitDoc, getState, setState, toast, useApp, type Command } from '../app/store';
import { findDoc, SHEET_SIZES, type DrawingView, type Id, type SheetSize, type ViewOrient } from '../lib/doc';
import { scaleLabel, STANDARD_SCALES } from '../lib/drawing';
import { ordinate } from './DrawingSheet';
import { Icon } from './icons';
import { Section } from './PropertyManager';

const ORIENTS: [ViewOrient, string][] = [
  ['front', 'Front'],
  ['top', 'Top'],
  ['right', 'Right'],
  ['back', 'Back'],
  ['bottom', 'Bottom'],
  ['left', 'Left'],
  ['iso', 'Isometric'],
  ['dimetric', 'Dimetric'],
  ['trimetric', 'Trimetric'],
];

/** Sheet metal parts also offer their flat pattern, like SolidWorks' "(A) Flat pattern". */
const orientsFor = (doc: { kind: string; features?: { type: string }[] } | undefined | null): [ViewOrient, string][] =>
  doc?.kind === 'part' && doc.features?.some((f) => f.type === 'baseFlange') ? [...ORIENTS, ['flat', '(A) Flat pattern']] : ORIENTS;

const DISPLAYS: [DrawingView['display'], string][] = [
  ['hlv', 'Hidden Lines Visible'],
  ['hlr', 'Hidden Lines Removed'],
  ['wireframe', 'Wireframe'],
];

/** Start one of the view commands on the Drawing tab. */
export function startPlaceView(kind: Extract<Command, { t: 'placeView' }>['kind']): void {
  const s = getState();
  const sh = sheetOf();
  if (!sh) return;
  const models = s.project.docs.filter((d) => d.kind !== 'drawing');
  if (!models.length) {
    toast('Make a part or an assembly first. A drawing shows views of them.');
    return;
  }
  const selView = s.sel.find((x) => x.k === 'view') as { id: Id } | undefined;
  const parent = selView?.id ?? (sh.views.filter((v) => !v.derived).length === 1 ? sh.views.find((v) => !v.derived)!.id : undefined);
  if ((kind === 'projected' || kind === 'section' || kind === 'detail') && !parent) {
    toast('Click the view to work from first, then choose the command.');
    return;
  }
  const last = sh.views[sh.views.length - 1]?.model;
  const model = (parent ? sh.views.find((v) => v.id === parent)?.model : null) ?? last ?? (models.find((d) => d.kind === 'assembly') ?? models[0]).id;
  setState({ cmd: { t: 'placeView', kind, model, orient: kind === 'model' ? 'iso' : 'front', display: kind === 'model' ? 'hlr' : 'hlv', parent }, leftTab: 'pm' });
}

function Head({ icon, title, onOk, okTitle }: { icon: string; title: string; onOk?: () => void; okTitle?: string }) {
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
        <button className="pm-cancel" title="Cancel" aria-label="Cancel" onClick={cancelCommand}>
          <Icon name="x" size={20} />
        </button>
      </div>
    </div>
  );
}

export function DrawingPM({ cmd }: { cmd: Command }) {
  const project = useApp((s) => s.project);
  if (cmd.t === 'placeView') {
    const models = project.docs.filter((d) => d.kind !== 'drawing');
    const set = (p: Partial<typeof cmd>) => setState({ cmd: { ...cmd, ...p } });
    const modelDoc = findDoc(project, cmd.model);
    const modelPick = (
      <Section title="Part/Assembly to Insert">
        <select aria-label="Model" value={cmd.model ?? ''} onChange={(e) => set({ model: e.target.value })}>
          {models.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </Section>
    );
    const display = (
      <Section title="Display Style">
        <select aria-label="Display Style" value={cmd.display} onChange={(e) => set({ display: e.target.value })}>
          {DISPLAYS.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
      </Section>
    );
    switch (cmd.kind) {
      case 'standard3':
        return (
          <div className="pm">
            <Head icon="view3" title="Standard 3 View" onOk={() => cmd.model && placeStandard3(cmd.model, cmd.display as DrawingView['display'])} okTitle="Add the three views" />
            <div className="pm-message">Adds the front, top and right views of the model, lined up with each other. Choose the model and click the green check.</div>
            {modelPick}
            {display}
          </div>
        );
      case 'model':
        return (
          <div className="pm">
            <Head icon="modelView" title="Model View" />
            <div className="pm-message">Choose the model and an orientation, then click on the sheet where the view should go.</div>
            {modelPick}
            <Section title="Orientation">
              <div className="mate-types">
                {orientsFor(modelDoc).map(([o, l]) => (
                  <button key={o} className={cmd.orient === o ? 'on' : ''} onClick={() => set({ orient: o })}>
                    {l}
                  </button>
                ))}
              </div>
            </Section>
            {display}
            {modelDoc?.kind === 'assembly' && (
              <Section title="Reference Configuration">
                <label className="check">
                  <input type="checkbox" checked={!!cmd.exploded} onChange={(e) => set({ exploded: e.target.checked })} /> Show in exploded state
                </label>
              </Section>
            )}
          </div>
        );
      case 'projected':
        return (
          <div className="pm">
            <Head icon="projected" title="Projected View" />
            <div className="pm-message">Click on the sheet beside, above or below the selected view. The new view is unfolded from it and stays lined up.</div>
          </div>
        );
      case 'section':
        return (
          <div className="pm">
            <Head icon="sectionView" title="Section View" />
            <div className="pm-message">Click two points across the selected view to draw the cutting line. The section view shows the cut face with hatching.</div>
          </div>
        );
      default:
        return (
          <div className="pm">
            <Head icon="detail" title="Detail View" />
            <div className="pm-message">Click the middle of the area to enlarge in the selected view, then click again to set the size of the circle.</div>
          </div>
        );
    }
  }
  if (cmd.t === 'drawDim') {
    return (
      <div className="pm">
        <Head icon="dimension" title={cmd.kind === 'ordinate' ? 'Ordinate Dimension' : 'Dimension'} onOk={cancelCommand} okTitle="Done" />
        {cmd.kind === 'smart' ? (
          <>
            <div className="pm-message">Click an edge, a circle, or two corners in a view, then click where the dimension should sit. Press Esc when you are finished.</div>
            <Section title="Options">
              <label className="check">
                <input type="checkbox" checked={cmd.ref} onChange={(e) => setState({ cmd: { ...cmd, ref: e.target.checked } })} /> Reference dimension (in brackets)
              </label>
            </Section>
          </>
        ) : (
          <>
            <div className="pm-message">Click the corner to measure from (the zero), then click each corner or edge to label with its distance from it.</div>
            <Section title="Direction">
              <OrdinateDir />
            </Section>
          </>
        )}
      </div>
    );
  }
  if (cmd.t === 'annotate') {
    const text: Record<string, [string, string, string]> = {
      note: ['note', 'Note', 'Click on the sheet to place a note. Click on a view to add a leader arrow pointing at that spot. Then type the text here.'],
      balloon: ['balloon', 'Balloon', 'Click a part in an assembly view. The balloon shows its item number from the bill of materials.'],
      stacked: ['balloon', 'Stacked Balloon', 'Click between two parts in an assembly view to label both from one leader.'],
      finish: ['finish', 'Surface Finish', 'Click where the surface finish symbol goes.'],
      datum: ['datum', 'Datum Feature', 'Click where the datum symbol goes.'],
      gtol: ['gtol', 'Geometric Tolerance', 'Click where the tolerance frame goes.'],
      weld: ['weld', 'Weld / Joint Symbol', 'Click the joint to point at.'],
      centerline: ['centerline', 'Centerline', 'Click the two ends of the centerline.'],
      centermark: ['centermark', 'Center Mark', 'Click a view to turn centre marks on its holes on or off.'],
    };
    const [icon, title, msg] = text[cmd.kind];
    return (
      <div className="pm">
        <Head icon={icon} title={title} onOk={cancelCommand} okTitle="Done" />
        <div className="pm-message">{msg}</div>
      </div>
    );
  }
  return null;
}

function OrdinateDir() {
  useApp((s) => s.tick);
  return (
    <div className="pm-seg">
      <button
        className={ordinate.dir === 'h' ? 'on' : ''}
        onClick={() => {
          ordinate.dir = 'h';
          setState({});
        }}
      >
        Horizontal
      </button>
      <button
        className={ordinate.dir === 'v' ? 'on' : ''}
        onClick={() => {
          ordinate.dir = 'v';
          setState({});
        }}
      >
        Vertical
      </button>
    </div>
  );
}

function Text({ label, value, onChange, area }: { label: string; value: string; onChange: (v: string) => void; area?: boolean }) {
  return (
    <label className="num text">
      <span>{label}</span>
      {area ? <textarea value={value} rows={3} aria-label={label} onChange={(e) => onChange(e.target.value)} /> : <input value={value} aria-label={label} onChange={(e) => onChange(e.target.value)} />}
    </label>
  );
}

const ScaleSelect = ({ value, onChange, allowSheet }: { value: number | undefined; onChange: (v: number | undefined) => void; allowSheet?: boolean }) => (
  <select aria-label="Scale" value={value ?? 'sheet'} onChange={(e) => onChange(e.target.value === 'sheet' ? undefined : Number(e.target.value))}>
    {allowSheet && <option value="sheet">Use sheet scale</option>}
    {STANDARD_SCALES.map((s) => (
      <option key={s} value={s}>
        {scaleLabel(s)}
      </option>
    ))}
    {value !== undefined && !STANDARD_SCALES.includes(value) && <option value={value}>{scaleLabel(value)}</option>}
  </select>
);

/** Properties of what is selected on the sheet, or of the sheet itself. */
export function DrawingSelection() {
  const project = useApp((s) => s.project);
  const sel = useApp((s) => s.sel);
  const d = drawingOf();
  const sh = sheetOf(d);
  if (!d || !sh) return null;
  const s0 = sel[0];
  const view = s0?.k === 'view' ? sh.views.find((v) => v.id === s0.id) : null;
  const annot = s0?.k === 'annot' ? sh.annotations.find((a) => a.id === s0.id) : null;
  const table = s0?.k === 'table' ? sh.tables.find((t) => t.id === s0.id) : null;
  const dimView = s0?.k === 'ddim' ? sh.views.find((v) => v.id === s0.viewId) : null;
  const dim = s0?.k === 'ddim' ? dimView?.dims.find((x) => x.id === s0.id) : null;
  if (view) {
    const model = findDoc(project, view.model);
    return (
      <div className="pm">
        <div className="pm-head">
          <div className="pm-title">
            <Icon name="modelView" /> {view.name}
          </div>
        </div>
        <Section title="Model">
          <div className="pm-static">{model?.name ?? 'missing'}</div>
          {model?.kind === 'part' && model.configs.length > 1 && (
            <select aria-label="Configuration" value={view.config ?? model.activeConfig} onChange={(e) => patchView(view.id, { config: e.target.value })}>
              {model.configs.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
          {model?.kind === 'assembly' && (
            <label className="check">
              <input type="checkbox" checked={!!view.exploded} onChange={(e) => patchView(view.id, { exploded: e.target.checked })} /> Show in exploded state
            </label>
          )}
        </Section>
        {!view.derived && (
          <Section title="Orientation">
            <select aria-label="Orientation" value={view.orient} onChange={(e) => patchView(view.id, { orient: e.target.value as ViewOrient })}>
              {orientsFor(model).map(([o, l]) => (
                <option key={o} value={o}>
                  {l}
                </option>
              ))}
            </select>
          </Section>
        )}
        <Section title="Display Style">
          <select aria-label="Display Style" value={view.display} onChange={(e) => patchView(view.id, { display: e.target.value as DrawingView['display'] })}>
            {DISPLAYS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </Section>
        <Section title="Scale">
          <ScaleSelect value={view.scale} allowSheet onChange={(v) => patchView(view.id, { scale: v })} />
        </Section>
        <Section title="Dimensions">
          <label className="check">
            <input type="checkbox" checked={!!view.showModelDims} onChange={(e) => patchView(view.id, { showModelDims: e.target.checked, hiddenDims: [] })} /> Show model dimensions
          </label>
          <label className="check">
            <input type="checkbox" checked={!!view.centerMarks} onChange={(e) => patchView(view.id, { centerMarks: e.target.checked })} /> Center marks on holes
          </label>
          {view.dims.length > 0 && (
            <button className="wide" onClick={() => patchView(view.id, { dims: [] })}>
              Remove all dimensions from this view
            </button>
          )}
        </Section>
      </div>
    );
  }
  if (dim && dimView) {
    return (
      <div className="pm">
        <div className="pm-head">
          <div className="pm-title">
            <Icon name="dimension" /> Dimension
          </div>
        </div>
        <Section title="Dimension Text">
          <Text label="Text instead of the measured value (hole callouts, notes)" value={dim.text ?? ''} onChange={(v) => patchDim(dimView.id, dim.id, { text: v || undefined })} />
          <label className="check">
            <input type="checkbox" checked={!!dim.ref} onChange={(e) => patchDim(dimView.id, dim.id, { ref: e.target.checked })} /> Reference dimension (in brackets)
          </label>
        </Section>
        <div className="pm-note">Drag the dimension on the sheet to move it. Press Delete to remove it.</div>
      </div>
    );
  }
  if (s0?.k === 'ddim')
    return (
      <div className="pm">
        <div className="pm-head">
          <div className="pm-title">
            <Icon name="dimension" /> Model dimension
          </div>
        </div>
        <div className="pm-note">This dimension comes from the part itself, so it always shows the real size. To change it, open the part and edit the sketch or feature. Press Delete to hide it in this view.</div>
      </div>
    );
  if (annot) {
    return (
      <div className="pm">
        <div className="pm-head">
          <div className="pm-title">
            <Icon name={annot.kind === 'note' ? 'note' : annot.kind} /> {annot.kind[0].toUpperCase() + annot.kind.slice(1)}
          </div>
        </div>
        <Section title="Text">
          {annot.kind === 'note' && <Text area label="Note text" value={annot.text} onChange={(v) => patchAnnotation(annot.id, { text: v })} />}
          {annot.kind === 'note' && (
            <label className="num">
              <span>Text height (mm)</span>
              <input type="number" min={1.5} max={20} step={0.5} value={annot.size ?? 3.5} onChange={(e) => patchAnnotation(annot.id, { size: Number(e.target.value) || 3.5 })} />
            </label>
          )}
          {(annot.kind === 'finish' || annot.kind === 'datum' || annot.kind === 'weld') && <Text label="Text" value={annot.text} onChange={(v) => patchAnnotation(annot.id, { text: v })} />}
          {annot.kind === 'balloon' && <Text label="Item numbers (comma separated)" value={annot.items.join(',')} onChange={(v) => patchAnnotation(annot.id, { items: v.split(',').map((x) => x.trim()).filter(Boolean) })} />}
          {annot.kind === 'gtol' && (
            <>
              <label className="num text">
                <span>Symbol</span>
                <select value={annot.symbol} onChange={(e) => patchAnnotation(annot.id, { symbol: e.target.value })}>
                  {['FLAT', 'STR', 'PERP', 'PAR', 'ANG', 'POS', 'CIRC', 'RUN'].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </label>
              <Text label="Tolerance" value={annot.tol} onChange={(v) => patchAnnotation(annot.id, { tol: v })} />
              <Text label="Datum" value={annot.datum} onChange={(v) => patchAnnotation(annot.id, { datum: v })} />
            </>
          )}
        </Section>
        <div className="pm-note">Drag it on the sheet to move it. Press Delete to remove it.</div>
      </div>
    );
  }
  if (table) {
    const set = (p: Partial<typeof table>) => updateSheet((s) => ({ ...s, tables: s.tables.map((t) => (t.id === table.id ? { ...t, ...p } : t)) }));
    return (
      <div className="pm">
        <div className="pm-head">
          <div className="pm-title">
            <Icon name="table" /> {table.cutList ? 'Cut list' : 'Bill of Materials'}
          </div>
        </div>
        <Section title="BOM Type">
          <label className="check">
            <input type="radio" checked={table.mode === 'parts'} onChange={() => set({ mode: 'parts' })} /> Parts only
          </label>
          <label className="check">
            <input type="radio" checked={table.mode === 'top'} onChange={() => set({ mode: 'top' })} /> Top-level only
          </label>
        </Section>
        <Section title="Columns">
          <label className="check">
            <input type="checkbox" checked={!!table.cutList} onChange={(e) => set({ cutList: e.target.checked })} /> Cut list sizes and material
          </label>
        </Section>
      </div>
    );
  }
  return (
    <div className="pm">
      <div className="pm-head">
        <div className="pm-title">
          <Icon name="drawing" /> Sheet Properties
        </div>
      </div>
      <Section title={sh.name}>
        <label className="num text">
          <span>Sheet size</span>
          <select aria-label="Sheet size" value={sh.size} onChange={(e) => patchSheet({ size: e.target.value as SheetSize })}>
            {(Object.keys(SHEET_SIZES) as SheetSize[]).map((k) => (
              <option key={k} value={k}>
                {k} ({k.length === 1 ? 'ANSI' : 'ISO'})
              </option>
            ))}
          </select>
        </label>
        <label className="num text">
          <span>Scale</span>
          <ScaleSelect value={sh.scale} onChange={(v) => v && patchSheet({ scale: v })} />
        </label>
        <label className="num text">
          <span>Type of projection</span>
          <select aria-label="Projection" value={sh.projection} onChange={(e) => patchSheet({ projection: e.target.value as 'third' | 'first' })}>
            <option value="third">Third angle</option>
            <option value="first">First angle</option>
          </select>
        </label>
        {d.sheets.length > 1 && (
          <button className="wide" onClick={() => deleteSheet(sh.id)}>
            Delete this sheet
          </button>
        )}
      </Section>
      <Section title="Title Block">
        <Text label="Title" value={d.title.description} onChange={(v) => commitDoc({ ...d, title: { ...d.title, description: v } })} />
        <Text label="Company" value={d.title.company} onChange={(v) => commitDoc({ ...d, title: { ...d.title, company: v } })} />
        <Text label="Drawn by" value={d.title.drawnBy} onChange={(v) => commitDoc({ ...d, title: { ...d.title, drawnBy: v } })} />
        <Text label="Drawing number" value={d.title.number} onChange={(v) => commitDoc({ ...d, title: { ...d.title, number: v } })} />
        <Text label="Revision" value={d.title.revision} onChange={(v) => commitDoc({ ...d, title: { ...d.title, revision: v } })} />
      </Section>
    </div>
  );
}
