// PropertyManagers for the sheet metal features, laid out like SolidWorks'.

import { featureOf, setDraft } from '../app/actions';
import { getBuilt } from '../app/built';
import { getState, setState, useApp, workPart, type Command } from '../app/store';
import type { BendPosition, Feature, FlangePosition, Id, PartDoc, SheetMetalParams } from '../lib/doc';
import { allowanceLabel, bendAllowance, bendDeduction, GAUGE_TABLES } from '../lib/sheetmetal';
import { formatLength, type UnitSystem } from '../lib/units';
import { NumInput } from './LengthInput';
import { Section, Slot } from './PropertyManager';

const names = (base: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${base}<${i + 1}>`);
const featName = (part: PartDoc | null, id: Id): string => (id ? (featureOf(part, id)?.name ?? '(missing)') : '');

function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="pm-seg">
      {options.map(([v, label]) => (
        <button key={v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function Flip({ on, onChange, title = 'Reverse Direction' }: { on: boolean; onChange: (v: boolean) => void; title?: string }) {
  return (
    <label className="check">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} /> {title}
    </label>
  );
}

/** The Sheet-Metal parameters: gauge table, thickness, bend radius, bend allowance and relief. */
export function SheetParams({ p, unit, onChange }: { p: SheetMetalParams; unit: UnitSystem; onChange: (p: SheetMetalParams) => void }) {
  const table = GAUGE_TABLES.find((t) => t.name === p.gaugeTable);
  const ba = bendAllowance(90, p.radius, p.thickness, p);
  const bd = bendDeduction(90, p.radius, p.thickness, p);
  return (
    <>
      <Section title="Sheet Metal Gauges">
        <label className="check">
          <input type="checkbox" checked={!!table} onChange={(e) => onChange({ ...p, gaugeTable: e.target.checked ? GAUGE_TABLES[0].name : undefined, gauge: undefined })} /> Use gauge table
        </label>
        {table && (
          <>
            <select aria-label="Gauge table" value={p.gaugeTable} onChange={(e) => onChange({ ...p, gaugeTable: e.target.value, gauge: undefined })}>
              {GAUGE_TABLES.map((t) => (
                <option key={t.name}>{t.name}</option>
              ))}
            </select>
            <select
              aria-label="Gauge"
              value={p.gauge ?? ''}
              onChange={(e) => {
                const r = table.rows.find((x) => x.gauge === e.target.value);
                if (r) onChange({ ...p, gauge: r.gauge, thickness: r.thickness, radius: r.radius, k: r.k, allowance: 'kfactor' });
              }}
            >
              {!p.gauge && <option value="">Pick a gauge</option>}
              {table.rows.map((r) => (
                <option key={r.gauge} value={r.gauge}>
                  {r.gauge} ({formatLength(r.thickness, unit)})
                </option>
              ))}
            </select>
          </>
        )}
      </Section>
      <Section title="Sheet Metal Parameters">
        <NumInput label="Thickness (T1)" value={p.thickness} unit={unit} min={0.01} onChange={(v) => onChange({ ...p, thickness: v, gauge: undefined })} />
        <NumInput label="Bend Radius (R1)" value={p.radius} unit={unit} min={0} onChange={(v) => onChange({ ...p, radius: v })} />
      </Section>
      <Section title="Bend Allowance">
        <select aria-label="Bend allowance type" value={p.allowance} onChange={(e) => onChange({ ...p, allowance: e.target.value as SheetMetalParams['allowance'], allowanceValue: p.allowanceValue ?? (e.target.value === 'allowance' ? ba : bd) })}>
          {(['kfactor', 'allowance', 'deduction'] as const).map((a) => (
            <option key={a} value={a}>
              {allowanceLabel(a)}
            </option>
          ))}
        </select>
        {p.allowance === 'kfactor' && <NumInput label="K-Factor" kind="number" value={p.k} min={0} onChange={(v) => onChange({ ...p, k: Math.min(1, v) })} />}
        {p.allowance !== 'kfactor' && <NumInput label={`${allowanceLabel(p.allowance)} (90°)`} value={p.allowanceValue ?? 0} unit={unit} onChange={(v) => onChange({ ...p, allowanceValue: v })} />}
        <div className="pm-static">
          90° bend: allowance {formatLength(ba, unit)}, deduction {formatLength(bd, unit)}
        </div>
      </Section>
      <Section title="Auto Relief">
        <select aria-label="Relief type" value={p.relief} onChange={(e) => onChange({ ...p, relief: e.target.value as SheetMetalParams['relief'] })}>
          <option value="rectangular">Rectangular</option>
          <option value="tear">Tear</option>
          <option value="obround">Obround</option>
        </select>
        {p.relief !== 'tear' && <NumInput label="Relief Ratio" kind="number" value={p.reliefRatio} min={0.05} onChange={(v) => onChange({ ...p, reliefRatio: v })} />}
      </Section>
    </>
  );
}

const FLANGE_POS: [FlangePosition, string][] = [
  ['materialInside', 'Material Inside'],
  ['materialOutside', 'Material Outside'],
  ['bendOutside', 'Bend Outside'],
  ['virtualSharp', 'Bend from Virtual Sharp'],
];

const BEND_POS: [BendPosition, string][] = [
  ['centerline', 'Bend Centerline'],
  ['materialInside', 'Material Inside'],
  ['materialOutside', 'Material Outside'],
  ['bendOutside', 'Bend Outside'],
];

function Radius({ value, def, unit, onChange }: { value: number | undefined; def: number; unit: UnitSystem; onChange: (v: number | undefined) => void }) {
  return (
    <>
      <label className="check">
        <input type="checkbox" checked={value === undefined} onChange={(e) => onChange(e.target.checked ? undefined : def)} /> Use default radius
      </label>
      {value !== undefined && <NumInput label="Bend Radius" value={value} unit={unit} min={0.01} onChange={onChange} />}
    </>
  );
}

/** The bends of the part, numbered the way they are listed for Unfold and Fold. */
function bendNames(part: PartDoc | null): Map<string, string> {
  const sheet = part ? getBuilt(part)?.sheet : undefined;
  const m = new Map<string, string>();
  sheet?.bends.forEach((b, i) => {
    const f = featureOf(part, b.feature);
    m.set(b.id, `${f?.name ?? 'Bend'} bend ${i + 1}`);
  });
  return m;
}

export function SheetForm({ cmd, unit }: { cmd: Extract<Command, { t: 'feature' }>; unit: UnitSystem }) {
  useApp((s) => s.project);
  const part = workPart();
  const d = cmd.draft;
  const set = (p: Partial<Feature>) => setDraft(p);
  const sm = part?.features.find((f) => f.type === 'sheetMetal');
  const defR = sm?.type === 'sheetMetal' ? sm.params.radius : 1;
  switch (d.type) {
    case 'sheetMetal':
      return <SheetParams p={d.params} unit={unit} onChange={(params) => set({ params })} />;
    case 'baseFlange': {
      const sk = featureOf(part, d.sketchId);
      const open = sk?.type === 'sketch' && getBuilt(part!) && !sk.entities.some((e) => e.type === 'circle') && isOpenSketch(sk);
      return (
        <>
          {open && (
            <Section title="Direction 1">
              <div className="pm-row">
                <button className={`flip${d.flip ? ' on' : ''}`} title="Reverse Direction" onClick={() => set({ flip: !d.flip })}>
                  ⇅
                </button>
                <select aria-label="End Condition" value={d.end} onChange={(e) => set({ end: e.target.value as 'blind' | 'midplane' })}>
                  <option value="blind">Blind</option>
                  <option value="midplane">Mid Plane</option>
                </select>
              </div>
              <NumInput label="Depth (D1)" value={d.depth} unit={unit} min={0.01} onChange={(v) => set({ depth: v })} autoFocus />
            </Section>
          )}
          <Section title="Thickness side">
            <Flip on={!!d.reverse} onChange={(v) => set({ reverse: v })} title="Reverse direction (metal on the other side of the sketch)" />
          </Section>
          {d.params && <SheetParams p={d.params} unit={unit} onChange={(params) => set({ params })} />}
          {!d.params && <div className="pm-note">This is a Tab: it adds a flat piece to the face it is sketched on, using the part's sheet thickness.</div>}
          <Section title="Selected Contours">
            <Slot name="sketch" items={d.sketchId ? [featName(part, d.sketchId)] : []} hint="Click a sketch" />
          </Section>
        </>
      );
    }
    case 'edgeFlange':
      return (
        <>
          <Section title="Flange Parameters">
            <Slot name="edges" items={names('Edge', d.edges.length)} hint="Click the edges of the sheet to put flanges on" onRemove={(i) => set({ edges: d.edges.filter((_, j) => j !== i) })} />
            <Radius value={d.radius} def={defR} unit={unit} onChange={(v) => set({ radius: v })} />
            <NumInput label="Gap distance" value={d.gap} unit={unit} min={0} onChange={(v) => set({ gap: v })} />
          </Section>
          <Section title="Angle">
            <NumInput label="Flange Angle" kind="angle" value={d.angle} min={0.1} onChange={(v) => set({ angle: Math.min(179.9, v) })} />
          </Section>
          <Section title="Flange Length">
            <div className="pm-row">
              <button className={`flip${d.reverse ? ' on' : ''}`} title="Reverse Direction" onClick={() => set({ reverse: !d.reverse })}>
                ⇅
              </button>
              <select aria-label="Length end condition" value="blind" onChange={() => undefined}>
                <option value="blind">Blind</option>
              </select>
            </div>
            <NumInput label="Length" value={d.length} unit={unit} min={0.01} onChange={(v) => set({ length: v })} autoFocus />
            <Seg value={d.lengthRef} options={[['outer', 'Outer Virtual Sharp'], ['inner', 'Inner Virtual Sharp'], ['tangent', 'Tangent Bend']]} onChange={(v) => set({ lengthRef: v })} />
          </Section>
          <Section title="Flange Position">
            <Seg value={d.position} options={FLANGE_POS} onChange={(v) => set({ position: v })} />
          </Section>
          <Section title="Custom Width (offsets)">
            <NumInput label="Start offset" value={d.offsetStart ?? 0} unit={unit} min={0} onChange={(v) => set({ offsetStart: v || undefined })} />
            <NumInput label="End offset" value={d.offsetEnd ?? 0} unit={unit} min={0} onChange={(v) => set({ offsetEnd: v || undefined })} />
          </Section>
        </>
      );
    case 'miterFlange':
      return (
        <>
          <Section title="Miter Parameters">
            <span className="pm-label">Profile sketch (lines, drawn at the end of an edge)</span>
            <Slot name="sketch" items={d.sketchId ? [featName(part, d.sketchId)] : []} hint="Click the profile sketch" />
            <span className="pm-label">Edges along which it runs</span>
            <Slot name="edges" items={names('Edge', d.edges.length)} hint="Click the edges" onRemove={(i) => set({ edges: d.edges.filter((_, j) => j !== i) })} />
            <Radius value={d.radius} def={defR} unit={unit} onChange={(v) => set({ radius: v })} />
            <span className="pm-label">Flange position</span>
            <Seg value={d.position} options={FLANGE_POS.slice(0, 3)} onChange={(v) => set({ position: v })} />
            <NumInput label="Gap distance" value={d.gap} unit={unit} min={0} onChange={(v) => set({ gap: v })} />
          </Section>
          <Section title="Start/End Offset">
            <NumInput label="Start offset" value={d.offsetStart ?? 0} unit={unit} min={0} onChange={(v) => set({ offsetStart: v || undefined })} />
            <NumInput label="End offset" value={d.offsetEnd ?? 0} unit={unit} min={0} onChange={(v) => set({ offsetEnd: v || undefined })} />
          </Section>
        </>
      );
    case 'hem':
      return (
        <>
          <Section title="Edges">
            <Slot name="edges" items={names('Edge', d.edges.length)} hint="Click the edges to hem" onRemove={(i) => set({ edges: d.edges.filter((_, j) => j !== i) })} />
            <Flip on={!!d.reverse} onChange={(v) => set({ reverse: v })} />
            <Seg value={d.position} options={[['materialInside', 'Material Inside'], ['bendOutside', 'Bend Outside']]} onChange={(v) => set({ position: v })} />
          </Section>
          <Section title="Type and Size">
            <Seg value={d.kind} options={[['closed', 'Closed'], ['open', 'Open'], ['tearDrop', 'Tear Drop'], ['rolled', 'Rolled']]} onChange={(v) => set({ kind: v })} />
            {d.kind !== 'rolled' && <NumInput label="Length" value={d.length} unit={unit} min={0.01} onChange={(v) => set({ length: v })} />}
            {d.kind === 'open' && <NumInput label="Gap Distance" value={d.gap} unit={unit} min={0.01} onChange={(v) => set({ gap: v })} />}
            {(d.kind === 'tearDrop' || d.kind === 'rolled') && (
              <>
                <NumInput label="Angle" kind="angle" value={d.angle} min={1} onChange={(v) => set({ angle: Math.min(359, v) })} />
                <NumInput label="Radius" value={d.radius} unit={unit} min={0.01} onChange={(v) => set({ radius: v })} />
              </>
            )}
          </Section>
        </>
      );
    case 'sketchedBend':
    case 'jog':
      return (
        <>
          <Section title={d.type === 'jog' ? 'Selections' : 'Bend Parameters'}>
            <span className="pm-label">Fixed face</span>
            <Slot name="fixed" items={d.fixed ? ['Face<1>'] : []} hint="Click the face that stays put" />
            <span className="pm-label">Bend line sketch</span>
            <Slot name="sketch" items={d.sketchId ? [featName(part, d.sketchId)] : []} hint="Click the sketch with the line" />
            <Radius value={d.radius} def={defR} unit={unit} onChange={(v) => set({ radius: v })} />
          </Section>
          {d.type === 'jog' && (
            <Section title="Jog Offset">
              <NumInput label="Offset" value={d.offset} unit={unit} min={0.01} onChange={(v) => set({ offset: v })} autoFocus />
              <span className="pm-label">Dimension position</span>
              <Seg value={d.dimPos} options={[['outside', 'Outside Offset'], ['inside', 'Inside Offset'], ['overall', 'Overall Dimension']]} onChange={(v) => set({ dimPos: v })} />
              <label className="check">
                <input type="checkbox" checked={d.fixProjected} onChange={(e) => set({ fixProjected: e.target.checked })} /> Fix projected length
              </label>
            </Section>
          )}
          <Section title={d.type === 'jog' ? 'Jog Position' : 'Bend Position'}>
            <Seg value={d.position} options={BEND_POS} onChange={(v) => set({ position: v })} />
          </Section>
          <Section title={d.type === 'jog' ? 'Jog Angle' : 'Bend Angle'}>
            <Flip on={!!d.reverse} onChange={(v) => set({ reverse: v })} />
            <NumInput label="Angle" kind="angle" value={d.angle} min={0.1} onChange={(v) => set({ angle: Math.min(179.9, v) })} />
          </Section>
        </>
      );
    case 'unfold':
    case 'fold': {
      const bn = bendNames(part);
      const ids = d.bends === 'all' ? [...bn.keys()] : d.bends;
      return (
        <Section title="Selections">
          {d.type === 'unfold' && (
            <>
              <span className="pm-label">Fixed face</span>
              <Slot name="fixed" items={d.fixed ? ['Face<1>'] : []} hint="Click the face that stays put" />
            </>
          )}
          <span className="pm-label">Bends to {d.type}</span>
          <Slot name="bends" items={ids.map((i) => bn.get(i) ?? i)} hint="Click the round bend faces" onRemove={(i) => set({ bends: ids.filter((_, j) => j !== i) })} />
          <button className="wide" onClick={() => set({ bends: 'all' })}>
            Collect All Bends
          </button>
        </Section>
      );
    }
    case 'flatPattern':
      return (
        <Section title="Parameters">
          <span className="pm-label">Fixed face</span>
          <Slot name="fixed" items={d.fixed ? ['Face<1>'] : ['(the first flange)']} hint="Click the face that lies flat" />
          <div className="pm-static">Use Flatten on the Sheet Metal tab to show or hide the flat pattern.</div>
        </Section>
      );
    case 'breakCorner':
      return (
        <Section title="Corner Parameters">
          <Slot name="edges" items={names('Edge', d.edges.length)} hint="Click the short corner edges through the thickness" onRemove={(i) => set({ edges: d.edges.filter((_, j) => j !== i) })} />
          <Seg value={d.kind} options={[['chamfer', 'Chamfer'], ['fillet', 'Fillet']]} onChange={(v) => set({ kind: v })} />
          <NumInput label={d.kind === 'fillet' ? 'Radius' : 'Distance'} value={d.size} unit={unit} min={0.01} onChange={(v) => set({ size: v })} autoFocus />
        </Section>
      );
    case 'closedCorner':
      return (
        <Section title="Faces to Extend">
          <Slot name="faces" items={names('Face', d.faces.length)} hint="Click the narrow end faces of flanges at a corner" onRemove={(i) => set({ faces: d.faces.filter((_, j) => j !== i) })} />
          <span className="pm-label">Corner type</span>
          <Seg value={d.kind} options={[['butt', 'Butt'], ['overlap', 'Overlap'], ['underlap', 'Underlap']]} onChange={(v) => set({ kind: v })} />
          <NumInput label="Gap distance" value={d.gap} unit={unit} min={0} onChange={(v) => set({ gap: v })} />
        </Section>
      );
    default:
      return null;
  }
}

function isOpenSketch(sk: Extract<Feature, { type: 'sketch' }>): boolean {
  // Open outlines have line ends that touch only one line.
  const count = new Map<string, number>();
  for (const e of sk.entities) {
    if (e.construction || e.type !== 'line') continue;
    count.set(e.a, (count.get(e.a) ?? 0) + 1);
    count.set(e.b, (count.get(e.b) ?? 0) + 1);
  }
  return [...count.values()].some((n) => n === 1);
}

export const SHEET_TITLES: Record<string, [string, string]> = {
  sheetMetal: ['sheetMetal', 'Sheet-Metal'],
  baseFlange: ['baseFlange', 'Base Flange'],
  edgeFlange: ['edgeFlange', 'Edge-Flange'],
  miterFlange: ['miterFlange', 'Miter Flange'],
  hem: ['hem', 'Hem'],
  sketchedBend: ['sketchedBend', 'Sketched Bend'],
  jog: ['jog', 'Jog'],
  unfold: ['unfold', 'Unfold'],
  fold: ['fold', 'Fold'],
  flatPattern: ['flatPattern', 'Flat-Pattern'],
  breakCorner: ['breakCorner', 'Break Corner'],
  closedCorner: ['closedCorner', 'Closed Corner'],
};

export { getState, setState };
