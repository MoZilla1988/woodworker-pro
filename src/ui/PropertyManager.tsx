// The PropertyManager: the left-hand form for whatever command is running,
// with the green check and red X at the top, like SolidWorks.

import type { ReactNode } from 'react';
import { cancelCommand, currentSketch, exitSketch, featureOf, okFeature, setDraft } from '../app/actions';
import { animateExplode, autoExplode, cancelMate, deleteMate, editMate, insertComponent, okMate, removeMatePick, setExplode, setMateDraft } from '../app/assemblyActions';
import { isMultiPick, MATE_GROUPS, MATE_SPECS } from '../lib/mateSpecs';
import { getBuilt } from '../app/built';
import { addRelationToSelection, cancelOffset, classify, deleteRelation, okOffset, possibleRelations, selectedSketchIds, toggleConstruction } from '../app/sketchActions';
import { activeDoc, getState, setState, useApp, workPart, type Command, type MateOpts } from '../app/store';
import { geoToWorld, instanceLabels, instances, localGeo, mateEndGeo, resolvePath, IDENTITY_POSE } from '../lib/assembly';
import { findAssembly, newId, type AssemblyDoc, type EdgeSig, type FaceSig, type Feature, type GeoRef, type Id, type MateConstraint, type MateType, type PartDoc, type PlaneRef } from '../lib/doc';
import { STD_NAMES } from '../lib/frames';
import { interferences } from '../lib/interference';
import { measureOne, measureTwo, type Reading } from '../lib/measure';
import { relationsOf } from '../lib/sketch/edit';
import { formatLength, type UnitSystem } from '../lib/units';
import { sketchStatus } from '../view3d/SketchLayer';
import { DrawingPM } from './DrawingPanels';
import { JointPM } from './JoineryPM';
import { AppearancePM } from './AppearancePM';
import { cancelAppearance, okAppearance } from '../app/appearanceActions';
import { SheetForm, SHEET_TITLES } from './SheetMetalPM';
import { MoreForm, MORE_TITLES } from './MorePM';
import { SketchToolOptions } from './SketchToolPM';
import { isMoreFeature } from '../lib/more';
import { WeldForm, WELD_TITLES } from './WeldmentPM';
import { isWeldDraft } from '../app/weldActions';
import { Icon } from './icons';
import { NumInput } from './LengthInput';
import { isRoomCommand, RoomPM } from './RoomPM';

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="pm-section">
      <legend>{title}</legend>
      {children}
    </fieldset>
  );
}

/** A blue selection box: click it to make it the one that clicks in the view fill. */
export function Slot({ name, items, onRemove, hint }: { name: string; items: string[]; onRemove?: (i: number) => void; hint?: string }) {
  const cmd = useApp((s) => s.cmd);
  const active = cmd?.t === 'feature' && cmd.slot === name;
  return (
    <div
      className={`slot${active ? ' active' : ''}`}
      data-slot={name}
      onClick={() => {
        const c = getState().cmd;
        if (c?.t === 'feature') setState({ cmd: { ...c, slot: name } });
      }}
    >
      {items.length === 0 && <span className="slot-hint">{hint ?? 'Click in the view to select'}</span>}
      {items.map((t, i) => (
        <div key={i} className="slot-item">
          {t}
          {onRemove && (
            <button
              title="Remove from the selection"
              onClick={(e) => {
                e.stopPropagation();
                onRemove(i);
              }}
            >
              ×
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

const planeName = (part: PartDoc | null, p: PlaneRef): string => (p.kind === 'std' ? STD_NAMES[p.which] : p.kind === 'plane' ? (featureOf(part, p.featureId)?.name ?? 'Plane') : 'Face<1>');
const names = (base: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${base}<${i + 1}>`);
const featName = (part: PartDoc | null, id: Id): string => featureOf(part, id)?.name ?? '(missing)';

const TITLES: Record<string, [string, string]> = {
  'extrude:boss': ['extrude', 'Boss-Extrude'],
  'extrude:cut': ['cut', 'Cut-Extrude'],
  'revolve:boss': ['revolve', 'Revolve'],
  'revolve:cut': ['revolve', 'Cut-Revolve'],
  'sweep:boss': ['sweep', 'Sweep'],
  'sweep:cut': ['sweep', 'Cut-Sweep'],
  'loft:boss': ['loft', 'Loft'],
  'loft:cut': ['loft', 'Cut-Loft'],
  shell: ['shell', 'Shell'],
  fillet: ['fillet', 'Fillet'],
  chamfer: ['chamfer', 'Chamfer'],
  mirror: ['mirror', 'Mirror'],
  linearPattern: ['lpattern', 'Linear Pattern'],
  circularPattern: ['cpattern', 'Circular Pattern'],
  plane: ['plane', 'Plane'],
  coordSys: ['coordSys', 'Coordinate System'],
  hole: ['hole', 'Hole Wizard'],
  ...SHEET_TITLES,
  ...MORE_TITLES,
  ...WELD_TITLES,
};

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

function FeatureForm({ cmd, unit }: { cmd: Extract<Command, { t: 'feature' }>; unit: UnitSystem }) {
  const part = workPart();
  const d = cmd.draft;
  const set = (p: Partial<Feature>) => setDraft(p);
  const featureList = (ids: Id[], key: 'featureIds') => (
    <Section title="Features to copy">
      <Slot name="features" items={ids.map((i) => featName(part, i))} hint="Click features in the tree" onRemove={(i) => set({ [key]: ids.filter((_, j) => j !== i) } as Partial<Feature>)} />
    </Section>
  );
  switch (d.type) {
    case 'extrude':
      return (
        <>
          <Section title="From">
            <div className="pm-static">Sketch Plane</div>
          </Section>
          <Section title="Direction 1">
            <div className="pm-row">
              <button className={`flip${d.flip ? ' on' : ''}`} title="Reverse Direction" onClick={() => set({ flip: !d.flip })}>
                ⇅
              </button>
              <select aria-label="End Condition" value={d.end} onChange={(e) => set({ end: e.target.value as typeof d.end })}>
                <option value="blind">Blind</option>
                <option value="throughAll">Through All</option>
                <option value="midplane">Mid Plane</option>
              </select>
            </div>
            {d.op === 'cut' && part?.features.some((f) => f.type === 'baseFlange') && (
              <label className="check">
                <input type="checkbox" checked={!!d.linkThickness} onChange={(e) => set({ linkThickness: e.target.checked || undefined })} /> Link to thickness (cut right through the sheet)
              </label>
            )}
            {d.end !== 'throughAll' && !d.linkThickness && <NumInput label="Depth (D1)" value={d.depth} unit={unit} min={0.01} onChange={(v) => set({ depth: v })} autoFocus />}
            {d.op === 'boss' && part?.features.some((f) => f.id !== d.id && f.type !== 'sketch' && f.type !== 'plane') && (
              <label className="check" title="On: the new material joins the body it touches. Off: it stays a separate body, so one part can hold several boards, each on its own line of the cut list.">
                <input type="checkbox" aria-label="Merge result" checked={d.merge !== false} onChange={(e) => set({ merge: e.target.checked ? undefined : false })} /> Merge result
              </label>
            )}
            <label className="check">
              <input type="checkbox" checked={!!d.draft} onChange={(e) => set({ draft: e.target.checked ? 3 : undefined })} /> Draft On/Off
            </label>
            {!!d.draft && (
              <>
                <NumInput label="Draft Angle" kind="angle" value={Math.abs(d.draft)} min={0.01} onChange={(v) => set({ draft: Math.min(89, v) * (d.draft! < 0 ? -1 : 1) })} />
                <label className="check">
                  <input type="checkbox" checked={d.draft < 0} onChange={(e) => set({ draft: Math.abs(d.draft!) * (e.target.checked ? -1 : 1) })} /> Draft outward
                </label>
              </>
            )}
          </Section>
          {d.end === 'blind' && (
            <Section title="Direction 2">
              <label className="check">
                <input type="checkbox" checked={!!d.depth2} onChange={(e) => set({ depth2: e.target.checked ? d.depth : undefined })} /> Extrude the other way too
              </label>
              {!!d.depth2 && <NumInput label="Depth (D2)" value={d.depth2} unit={unit} min={0.01} onChange={(v) => set({ depth2: v })} />}
            </Section>
          )}
          <Section title="Thin Feature">
            <label className="check">
              <input type="checkbox" checked={!!d.thin} onChange={(e) => set({ thin: e.target.checked ? 2 : undefined })} /> Walls only (sheet or tube)
            </label>
            {!!d.thin && <NumInput label="Thickness" value={d.thin} unit={unit} min={0.01} onChange={(v) => set({ thin: v })} />}
          </Section>
          <Section title="Selected Contours">
            <Slot name="sketch" items={[featName(part, d.sketchId)]} />
          </Section>
        </>
      );
    case 'revolve': {
      const sk = featureOf(part, d.sketchId);
      const lines = sk?.type === 'sketch' ? sk.entities.filter((e) => e.type === 'line') : [];
      return (
        <>
          <Section title="Axis of Revolution">
            <select aria-label="Axis of Revolution" value={d.axisId} onChange={(e) => set({ axisId: e.target.value })}>
              {!d.axisId && <option value="">Pick a line</option>}
              {lines.map((l, i) => (
                <option key={l.id} value={l.id}>
                  {l.construction ? 'Centerline' : 'Line'}
                  {i + 1}
                </option>
              ))}
            </select>
          </Section>
          <Section title="Direction 1">
            <NumInput label="Angle" kind="angle" value={d.angle} min={0.1} onChange={(v) => set({ angle: Math.min(360, v) })} autoFocus />
          </Section>
          <Section title="Selected Contours">
            <Slot name="sketch" items={[featName(part, d.sketchId)]} />
          </Section>
        </>
      );
    }
    case 'sweep':
      return (
        <Section title="Profile and Path">
          <span className="pm-label">Profile (a closed sketch)</span>
          <Slot name="profile" items={d.profileId ? [featName(part, d.profileId)] : []} hint="Click the profile sketch" />
          <span className="pm-label">Path (a sketch the profile follows)</span>
          <Slot name="path" items={d.pathId ? [featName(part, d.pathId)] : []} hint="Click the path sketch" />
        </Section>
      );
    case 'loft':
      return (
        <Section title="Profiles">
          <Slot name="profiles" items={d.profileIds.map((i) => featName(part, i))} hint="Click two or more sketches, in order" onRemove={(i) => set({ profileIds: d.profileIds.filter((_, j) => j !== i) })} />
        </Section>
      );
    case 'shell':
      return (
        <Section title="Parameters">
          <NumInput label="Thickness (D1)" value={d.thickness} unit={unit} min={0.01} onChange={(v) => set({ thickness: v })} autoFocus />
          <span className="pm-label">Faces to remove</span>
          <Slot name="faces" items={names('Face', d.faces.length)} hint="Click the faces to open up" onRemove={(i) => set({ faces: d.faces.filter((_, j) => j !== i) })} />
        </Section>
      );
    case 'fillet':
    case 'chamfer':
      return (
        <>
          <Section title={d.type === 'fillet' ? 'Items to Fillet' : 'Items to Chamfer'}>
            <Slot name="edges" items={names('Edge', d.edges.length)} hint="Click edges, or a face for all its edges" onRemove={(i) => set({ edges: d.edges.filter((_: EdgeSig, j: number) => j !== i) })} />
          </Section>
          <Section title={d.type === 'fillet' ? 'Fillet Parameters' : 'Chamfer Parameters'}>
            {d.type === 'fillet' ? (
              <NumInput label="Radius" value={d.radius} unit={unit} min={0.01} onChange={(v) => set({ radius: v })} autoFocus />
            ) : (
              <>
                <NumInput label="Distance" value={d.distance} unit={unit} min={0.01} onChange={(v) => set({ distance: v })} autoFocus />
                <NumInput label="Angle" kind="angle" value={d.angle ?? 45} min={1} title="Angle-Distance chamfer: 45 gives an even bevel; other angles (like 2 x 30°) are measured from the flat face beside the edge" onChange={(v) => set({ angle: Math.min(89, v) === 45 ? undefined : Math.min(89, v) })} />
                {d.angle !== undefined && (
                  <label className="check">
                    <input type="checkbox" checked={!!d.flip} onChange={(e) => set({ flip: e.target.checked || undefined })} /> Flip direction (measure the distance on the other face)
                  </label>
                )}
              </>
            )}
          </Section>
        </>
      );
    case 'mirror':
      return (
        <>
          <Section title="Mirror Face/Plane">
            <Slot name="plane" items={[planeName(part, d.plane)]} />
          </Section>
          <Section title="Features to Mirror">
            <Slot name="features" items={d.featureIds.map((i) => featName(part, i))} hint="Click features in the tree (none = the whole body)" onRemove={(i) => set({ featureIds: d.featureIds.filter((_, j) => j !== i) })} />
          </Section>
        </>
      );
    case 'linearPattern':
      return (
        <>
          <Section title="Direction 1">
            <div className="pm-row">
              <button className={`flip${d.reverse ? ' on' : ''}`} title="Reverse Direction" onClick={() => set({ reverse: !d.reverse })}>
                ⇅
              </button>
              <select aria-label="Pattern Direction" value={typeof d.dir === 'string' ? d.dir : 'edge'} onChange={(e) => e.target.value !== 'edge' && set({ dir: e.target.value as 'x' | 'y' | 'z' })}>
                <option value="x">Along X</option>
                <option value="y">Along Y</option>
                <option value="z">Along Z</option>
                {typeof d.dir !== 'string' && <option value="edge">Along Edge&lt;1&gt;</option>}
              </select>
            </div>
            <Slot name="dir" items={typeof d.dir === 'string' ? [] : ['Edge<1>']} hint="Or click a straight edge" />
            <NumInput label="Spacing (D1)" value={d.spacing} unit={unit} min={0.01} onChange={(v) => set({ spacing: v })} />
            <NumInput label="Instances (D2)" kind="count" value={d.count} min={1} onChange={(v) => set({ count: v })} />
          </Section>
          {featureList(d.featureIds, 'featureIds')}
        </>
      );
    case 'circularPattern':
      return (
        <>
          <Section title="Parameters">
            <select aria-label="Pattern Axis" value={typeof d.axis === 'string' ? d.axis : 'pick'} onChange={(e) => e.target.value !== 'pick' && set({ axis: e.target.value as 'x' | 'y' | 'z' })}>
              <option value="x">About X</option>
              <option value="y">About Y</option>
              <option value="z">About Z</option>
              {typeof d.axis !== 'string' && <option value="pick">About the picked axis</option>}
            </select>
            <Slot name="axis" items={typeof d.axis === 'string' ? [] : ['Axis<1>']} hint="Or click a round face or circular edge" />
            <NumInput label="Angle (D2)" kind="angle" value={d.angle} min={1} onChange={(v) => set({ angle: Math.min(360, v) })} />
            <NumInput label="Instances (D1)" kind="count" value={d.count} min={1} onChange={(v) => set({ count: v })} />
          </Section>
          {featureList(d.featureIds, 'featureIds')}
        </>
      );
    case 'plane':
      return (
        <Section title="First Reference">
          <Slot name="base" items={[planeName(part, d.base)]} />
          <NumInput label="Offset distance" value={Math.abs(d.offset)} unit={unit} min={0} onChange={(v) => set({ offset: d.offset < 0 ? -v : v })} autoFocus />
          <label className="check">
            <input type="checkbox" checked={d.offset < 0} onChange={(e) => set({ offset: e.target.checked ? -Math.abs(d.offset) : Math.abs(d.offset) })} /> Flip offset
          </label>
        </Section>
      );
    case 'coordSys':
      return (
        <Section title="Selections">
          <Slot name="origin" items={[d.origin ? 'Vertex<1>' : 'Origin']} hint="Click a corner for the origin (default: the part origin)" />
          <Slot name="x" items={d.x ? ['Edge<1>'] : []} hint="X axis: click a straight edge (default: model X)" />
          <Slot name="y" items={d.y ? ['Edge<2>'] : []} hint="Y axis: click a straight edge (default: model Y)" />
          <p className="hint">Use it in Mass Properties to report the centre of mass from this point.</p>
        </Section>
      );
    case 'hole': {
      const sk = featureOf(part, d.sketchId);
      const count = sk?.type === 'sketch' ? sk.points.filter((p) => p.id !== 'origin').length : 0;
      return (
        <>
          <Section title="Hole Type">
            <div className="pm-seg">
              {(['simple', 'counterbore', 'countersink'] as const).map((k) => (
                <button key={k} className={d.kind === k ? 'on' : ''} onClick={() => set({ kind: k, ...(k !== 'simple' ? { headDiameter: d.headDiameter ?? d.diameter * 2, headDepth: d.headDepth ?? d.diameter * 0.6 } : {}) })}>
                  {k === 'simple' ? 'Hole' : k === 'counterbore' ? 'Counterbore' : 'Countersink'}
                </button>
              ))}
            </div>
          </Section>
          <Section title="Hole Specifications">
            <NumInput label="Diameter" value={d.diameter} unit={unit} min={0.1} onChange={(v) => set({ diameter: v })} />
            {d.kind !== 'simple' && <NumInput label="Head diameter" value={d.headDiameter ?? d.diameter * 2} unit={unit} min={0.1} onChange={(v) => set({ headDiameter: v })} />}
            {d.kind === 'counterbore' && <NumInput label="Head depth" value={d.headDepth ?? 3} unit={unit} min={0.1} onChange={(v) => set({ headDepth: v })} />}
          </Section>
          <Section title="End Condition">
            <select aria-label="End Condition" value={d.depth === null ? 'through' : 'blind'} onChange={(e) => set({ depth: e.target.value === 'through' ? null : 10 })}>
              <option value="blind">Blind</option>
              <option value="through">Through All</option>
            </select>
            {d.depth !== null && <NumInput label="Depth" value={d.depth} unit={unit} min={0.1} onChange={(v) => set({ depth: v })} />}
          </Section>
          <Section title="Positions">
            <div className="pm-static">{count ? `${count} hole${count > 1 ? 's' : ''} placed. Click a face to add more.` : 'Click a flat face where each hole goes.'}</div>
          </Section>
        </>
      );
    }
    default:
      if (isMoreFeature(d)) return <MoreForm cmd={cmd} unit={unit} />;
      return isWeldDraft(d) ? <WeldForm cmd={cmd} unit={unit} /> : <SheetForm cmd={cmd} unit={unit} />;
  }
}

const refKind = (r: GeoRef): string => (r.t === 'face' ? 'Face' : r.t === 'edge' ? 'Edge' : r.t === 'vertex' ? 'Vertex' : r.t === 'origin' ? 'Origin' : 'Plane');

const CONSTRAINTS: [MateConstraint, string][] = [
  ['centered', 'Centered'],
  ['free', 'Free'],
  ['dimension', 'Dimension'],
  ['percent', 'Percent'],
];

/** The settings under the mate buttons: each mate type shows its own. */
function MateOptions({ cmd, unit }: { cmd: Extract<Command, { t: 'mate' }>; unit: UnitSystem }) {
  const o = cmd.opts;
  const set = (opts: Partial<MateOpts>) => setMateDraft({ opts });
  const t = cmd.type;
  const reverse = (
    <label className="check">
      <input type="checkbox" checked={o.reverse} onChange={(e) => set({ reverse: e.target.checked })} /> Reverse
    </label>
  );
  const ratio = (a: string, b: string, kind: 'number' | 'length') => {
    const r = o.ratio ?? [1, 1];
    return (
      <>
        <NumInput label={a} kind={kind} unit={unit} min={0.001} value={r[0]} onChange={(v) => set({ ratio: [v, r[1]] })} />
        <NumInput label={b} kind={kind} unit={unit} min={0.001} value={r[1]} onChange={(v) => set({ ratio: [r[0], v] })} />
      </>
    );
  };
  switch (t) {
    case 'distance':
      return <NumInput label="Distance" value={cmd.value} unit={unit} min={0} onChange={(v) => setMateDraft({ value: v })} />;
    case 'angle':
      return <NumInput label="Angle" kind="angle" value={cmd.value} onChange={(v) => setMateDraft({ value: v })} />;
    case 'limitDistance':
      return (
        <>
          <NumInput label="Maximum" value={o.maxD} unit={unit} min={0} onChange={(v) => set({ maxD: v })} />
          <NumInput label="Minimum" value={o.minD} unit={unit} min={0} onChange={(v) => set({ minD: v })} />
        </>
      );
    case 'limitAngle':
      return (
        <>
          <NumInput label="Maximum" kind="angle" value={o.maxA} min={0} onChange={(v) => set({ maxA: v })} />
          <NumInput label="Minimum" kind="angle" value={o.minA} min={0} onChange={(v) => set({ minA: v })} />
        </>
      );
    case 'profileCenter':
      return <NumInput label="Offset distance" value={o.offset} unit={unit} min={0} onChange={(v) => set({ offset: v })} />;
    case 'width':
    case 'slot': {
      const how = o.constraint ?? (t === 'width' ? 'centered' : 'free');
      return (
        <>
          <span className="pm-label">Constraint</span>
          <div className="pm-seg">
            {CONSTRAINTS.map(([c, label]) => (
              <button key={c} className={how === c ? 'on' : ''} onClick={() => set({ constraint: c })}>
                {label}
              </button>
            ))}
          </div>
          {how === 'dimension' && <NumInput label={t === 'width' ? 'Distance from the first width face' : 'Distance from slot end 1'} value={o.amount} unit={unit} min={0} onChange={(v) => set({ amount: v })} />}
          {how === 'percent' && <NumInput label={t === 'width' ? 'Percent of the width' : 'Percent along the slot'} kind="number" value={o.percent} min={0} onChange={(v) => set({ percent: Math.min(100, v) })} />}
        </>
      );
    }
    case 'gear':
      return (
        <>
          <span className="pm-label">Ratio (teeth or diameters)</span>
          {o.ratio ? ratio('First', 'Second', 'number') : <button onClick={() => set({ ratio: [1, 1] })}>Type a ratio (now taken from the two round faces)</button>}
          {reverse}
        </>
      );
    case 'linearCoupler':
      return (
        <>
          <span className="pm-label">Ratio (how far each one travels)</span>
          {ratio('First', 'Second', 'length')}
          {reverse}
        </>
      );
    case 'rackPinion':
      return (
        <>
          {o.pitchDia !== undefined ? (
            <NumInput label="Pinion pitch diameter" value={o.pitchDia} unit={unit} min={0.001} onChange={(v) => set({ pitchDia: v })} />
          ) : (
            <button onClick={() => set({ pitchDia: 20 })}>Type a pinion pitch diameter (now the picked round face)</button>
          )}
          {reverse}
        </>
      );
    case 'screw':
      return (
        <>
          <NumInput label="Distance / revolution" value={o.pitch} unit={unit} min={0.001} onChange={(v) => set({ pitch: v })} />
          {reverse}
        </>
      );
    default:
      return null;
  }
}

const ALIGNABLE: MateType[] = ['coincident', 'parallel', 'distance', 'angle', 'profileCenter', 'limitDistance', 'limitAngle', 'hinge'];

function MateForm({ cmd, unit }: { cmd: Extract<Command, { t: 'mate' }>; unit: UnitSystem }) {
  const project = useApp((s) => s.project);
  const status = useApp((s) => s.mateStatus);
  const asm = activeDoc() as AssemblyDoc;
  const labels = instanceLabels(project, asm);
  const spec = MATE_SPECS[cmd.type ?? 'coincident'];
  const named = isMultiPick(cmd.type);
  const item = (i: number) => {
    const p = cmd.picks[i];
    return `${refKind(p.ref)}<${i + 1}>@${labels.get(p.path[0]) ?? 'component'}`;
  };
  return (
    <>
      <Section title="Mate Selections">
        {cmd.type === 'width' && !cmd.picks.length ? (
          // Width takes its faces in any order; they sort into the named boxes once it can tell them apart.
          <div className="slot active">
            {!(cmd.loose ?? []).length && <span className="slot-hint">Click the faces in the view, in any order</span>}
            {(cmd.loose ?? []).map((p, i) => (
              <div key={i} className="slot-item">
                {`${refKind(p.ref)}<${i + 1}>@${labels.get(p.path[0]) ?? 'component'}`}
                {i === (cmd.loose ?? []).length - 1 && (
                  <button title="Clear the selections" onClick={removeMatePick}>
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : named ? (
          // Width, Symmetric, Slot and Hinge name each selection, like the boxes in SolidWorks.
          spec.picks.map((sp, i) => (
            <div key={sp.key}>
              <span className="pm-label">{sp.label}</span>
              <div className={`slot${i === cmd.picks.length ? ' active' : ''}`}>
                {cmd.picks[i] ? (
                  <div className="slot-item">
                    {item(i)}
                    {i === cmd.picks.length - 1 && (
                      <button title={cmd.type === 'width' ? 'Clear the selections and pick again' : 'Remove this selection'} onClick={removeMatePick}>
                        ×
                      </button>
                    )}
                  </div>
                ) : (
                  <span className="slot-hint">{i === cmd.picks.length ? 'Click it in the view' : ''}</span>
                )}
              </div>
            </div>
          ))
        ) : (
          <div className="slot active">
            {cmd.picks.length === 0 && <span className="slot-hint">{spec.hint}</span>}
            {cmd.picks.map((_, i) => (
              <div key={i} className="slot-item">
                {item(i)}
                {i === cmd.picks.length - 1 && (
                  <button title="Remove this selection" onClick={removeMatePick}>
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {named && <div className="pm-note">{spec.hint}.</div>}
      </Section>
      {MATE_GROUPS.map((g) => (
        <Section key={g.id} title={g.title}>
          <div className="mate-types">
            {g.types.map((t) => (
              <button key={t} className={cmd.type === t ? 'on' : ''} title={MATE_SPECS[t].hint} onClick={() => setMateDraft({ type: t })}>
                {MATE_SPECS[t].label}
              </button>
            ))}
          </div>
          {cmd.type && MATE_SPECS[cmd.type].group === g.id && <MateOptions cmd={cmd} unit={unit} />}
          {/* Mate alignment is always there under Standard Mates (as before), and under the group of the mate in use. */}
          {(cmd.type ? MATE_SPECS[cmd.type].group === g.id && ALIGNABLE.includes(cmd.type) : g.id === 'standard') && (
            <>
              <span className="pm-label">Mate alignment</span>
              <div className="pm-seg">
                <button className={cmd.aligned ? 'on' : ''} onClick={() => setMateDraft({ aligned: true })}>
                  Aligned
                </button>
                <button className={!cmd.aligned ? 'on' : ''} onClick={() => setMateDraft({ aligned: false })}>
                  Anti-Aligned
                </button>
              </div>
            </>
          )}
        </Section>
      ))}
      <Section title="Mates">
        {asm.mates.length === 0 && <div className="pm-static">No mates yet.</div>}
        {asm.mates.map((m) => (
          <div key={m.id} className={`mate-row${status[asm.id]?.[m.id] === 'conflict' ? ' bad' : ''}`}>
            <span onDoubleClick={() => editMate(m.id)}>{m.name}</span>
            <button title="Delete this mate" onClick={() => deleteMate(m.id)}>
              ×
            </button>
          </div>
        ))}
      </Section>
    </>
  );
}

function InsertForm() {
  const project = useApp((s) => s.project);
  const active = useApp((s) => s.active);
  const docs = project.docs.filter((d) => d.kind !== 'drawing' && d.id !== active);
  return (
    <>
      <Section title="Part/Assembly to Insert">
        {docs.length === 0 && <div className="pm-static">There are no parts yet. Make a part first (File &gt; New &gt; Part), or add one from the hardware library.</div>}
        {docs.map((d) =>
          d.kind === 'part' && d.configs.length > 1 ? (
            <div key={d.id} className="insert-group">
              {d.configs.map((c) => (
                <button key={c.id} className="insert-row" onClick={() => insertComponent(d.id, c.id)}>
                  <Icon name="part" size={18} /> {d.name} ({c.name})
                </button>
              ))}
            </div>
          ) : (
            <button key={d.id} className="insert-row" onClick={() => insertComponent(d.id)}>
              <Icon name={d.kind} size={18} /> {d.name}
            </button>
          ),
        )}
      </Section>
      <Section title="Hardware">
        <button className="wide" onClick={() => setState({ dialog: 'library' })}>
          <Icon name="library" size={18} /> Hardware library…
        </button>
      </Section>
      <div className="pm-note">The first component is fixed in place (f). Add mates to position the others.</div>
    </>
  );
}

function ExplodeForm({ cmd }: { cmd: Extract<Command, { t: 'explode' }> }) {
  const project = useApp((s) => s.project);
  const sel = useApp((s) => s.sel);
  const t = useApp((s) => s.explodeT);
  const unit = useApp((s) => s.unit);
  const asm = activeDoc() as AssemblyDoc;
  const labels = instanceLabels(project, asm);
  const picked = sel.flatMap((s) => (s.k === 'comp' ? [s.path[0]] : s.k === 'geo' && s.path.length ? [s.path[0]] : []));
  const step = asm.explode.find((e) => e.id === cmd.stepId);
  const addStep = (axis: number, sign: number) => {
    if (!picked.length) return;
    const move: [number, number, number] = [0, 0, 0];
    move[axis] = sign * 100;
    const s = { id: newId('x'), name: `Explode Step${asm.explode.length + 1}`, components: [...new Set(picked)], move };
    setExplode([...asm.explode, s]);
    setState({ cmd: { t: 'explode', stepId: s.id }, explodeT: 1 });
  };
  return (
    <>
      <Section title="Explode Steps">
        {asm.explode.length === 0 && <div className="pm-static">No steps yet.</div>}
        {asm.explode.map((e) => (
          <div key={e.id} className={`mate-row${e.id === cmd.stepId ? ' sel' : ''}`} onClick={() => setState({ cmd: { t: 'explode', stepId: e.id } })}>
            <span>
              {e.name}: {e.components.map((c) => labels.get(c) ?? '?').join(', ')}
            </span>
            <button title="Delete this step" onClick={() => setExplode(asm.explode.filter((x) => x.id !== e.id))}>
              ×
            </button>
          </div>
        ))}
        <button className="wide" onClick={autoExplode}>
          Auto-explode all components
        </button>
      </Section>
      {step && (
        <Section title={step.name}>
          {(['X', 'Y', 'Z'] as const).map((a, i) => (
            <NumInput key={a} label={`Move along ${a}`} value={step.move[i]} unit={unit} onChange={(v) => setExplode(asm.explode.map((x) => (x.id === step.id ? { ...x, move: x.move.map((m, j) => (j === i ? v : m)) as [number, number, number] } : x)))} />
          ))}
        </Section>
      )}
      <Section title="Add a Step">
        <div className="pm-static">{picked.length ? `Move ${[...new Set(picked)].map((c) => labels.get(c) ?? '?').join(', ')} along:` : 'Click the components to move, then pick a direction.'}</div>
        <div className="axis-buttons">
          {(['X', 'Y', 'Z'] as const).map((a, i) => (
            <span key={a}>
              <button disabled={!picked.length} onClick={() => addStep(i, 1)}>
                +{a}
              </button>
              <button disabled={!picked.length} onClick={() => addStep(i, -1)}>
                −{a}
              </button>
            </span>
          ))}
        </div>
      </Section>
      <Section title="Animate">
        <input type="range" aria-label="Explode amount" min={0} max={1} step={0.01} value={t} onChange={(e) => setState({ explodeT: Number(e.target.value) })} />
        <div className="pm-row">
          <button onClick={() => animateExplode(1)}>Explode</button>
          <button onClick={() => animateExplode(0)}>Collapse</button>
        </div>
      </Section>
    </>
  );
}

const fmt = (r: Reading, unit: UnitSystem): string =>
  r.kind === 'length' ? formatLength(r.value, unit) : r.kind === 'angle' ? `${Math.round(r.value * 100) / 100}°` : unit === 'in' ? `${(r.value / 645.16).toFixed(3)} in²` : `${r.value.toFixed(2)} mm²`;

function MeasureForm({ cmd, unit }: { cmd: Extract<Command, { t: 'measure' }>; unit: UnitSystem }) {
  const s = getState();
  const doc = activeDoc();
  const asm = doc?.kind === 'assembly' ? findAssembly(s.project, doc.id) : undefined;
  const geo = cmd.picks.map((p) => {
    const r = asm && p.path.length ? resolvePath(s.project, asm, p.path) : doc?.kind === 'part' ? { part: doc, pose: IDENTITY_POSE, configId: undefined } : null;
    if (!r) return null;
    const built = getBuilt(r.part, r.configId);
    const local = localGeo(built, p.ref);
    return { built, pose: r.pose, world: local ? geoToWorld(local, r.pose) : null, ref: p.ref };
  });
  let rows: Reading[] = [];
  if (geo.length === 1 && geo[0]) rows = measureOne(geo[0].built, geo[0].ref, geo[0].pose);
  if (geo.length === 2 && geo[0]?.world && geo[1]?.world) rows = measureTwo(geo[0].world, geo[1].world);
  return (
    <>
      <Section title="Selection">
        <div className="slot active">
          {cmd.picks.length === 0 && <span className="slot-hint">Click a face, edge or corner. Click a second one for the distance between them.</span>}
          {cmd.picks.map((p, i) => (
            <div key={i} className="slot-item">
              {refKind(p.ref)}&lt;{i + 1}&gt;
            </div>
          ))}
        </div>
      </Section>
      <Section title="Measurements">
        {rows.length === 0 && <div className="pm-static">Nothing measured yet.</div>}
        <table className="readings">
          <tbody>
            {rows.map((r) => (
              <tr key={r.label}>
                <td>{r.label}</td>
                <td>{fmt(r, unit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </>
  );
}

function InterferenceForm({ cmd }: { cmd: Extract<Command, { t: 'interference' }> }) {
  const project = useApp((s) => s.project);
  const unit = useApp((s) => s.unit);
  const asm = activeDoc() as AssemblyDoc;
  const labels = instanceLabels(project, asm);
  const run = () => {
    const solids = instances(project, asm).flatMap((i) => {
      const built = getBuilt(i.part, i.configId);
      return built?.shape && !i.hidden ? [{ id: i.path.join('/'), built, pose: i.pose }] : [];
    });
    setState({ cmd: { t: 'interference', hits: interferences(solids) } });
  };
  const name = (id: string) => labels.get(id.split('/')[0]) ?? id;
  return (
    <>
      <Section title="Selected Components">
        <div className="pm-static">{asm.name} (all components)</div>
        <button className="wide" onClick={run}>
          Calculate
        </button>
      </Section>
      <Section title="Results">
        {cmd.hits === null && <div className="pm-static">Click Calculate to check whether any parts run into each other.</div>}
        {cmd.hits?.length === 0 && <div className="pm-static ok">No Interferences</div>}
        {cmd.hits?.map((h, i) => (
          <button key={i} className="insert-row bad" onClick={() => setState({ sel: [{ k: 'comp', path: [h.a.split('/')[0]] }, { k: 'comp', path: [h.b.split('/')[0]] }] })}>
            Interference{i + 1}: {name(h.a)} and {name(h.b)} ({unit === 'in' ? `${(h.volume / 16387.064).toFixed(3)} in³` : `${h.volume.toFixed(1)} mm³`})
          </button>
        ))}
      </Section>
    </>
  );
}

const REL_LABEL: Record<string, string> = {
  horizontal: 'Horizontal',
  vertical: 'Vertical',
  coincident: 'Coincident',
  parallel: 'Parallel',
  perpendicular: 'Perpendicular',
  equal: 'Equal',
  tangent: 'Tangent',
  concentric: 'Concentric',
  midpoint: 'Midpoint',
  collinear: 'Collinear',
  symmetric: 'Symmetric',
  fix: 'Fix',
};

/** While sketching: relations of what is selected, and the relations that can be added. */
function SketchProperties() {
  useApp((s) => s.project);
  useApp((s) => s.sel);
  const unit = useApp((s) => s.unit);
  const sk = currentSketch();
  if (!sk) return null;
  const ids = selectedSketchIds();
  const status = sketchStatus(sk);
  const pick = classify(sk, ids);
  const existing = [...new Map(ids.flatMap((i) => relationsOf(sk, i)).map((r) => [r.id, r])).values()];
  const possible = possibleRelations(sk, ids);
  const one = ids.length === 1 ? sk.entities.find((e) => e.id === ids[0]) : undefined;
  const P = (id: Id) => sk.points.find((p) => p.id === id);
  return (
    <div className="pm">
      <Header icon="sketch" title={ids.length ? (ids.length === 1 ? (one ? `${one.type[0].toUpperCase()}${one.type.slice(1)} Properties` : 'Point') : 'Properties') : sk.name} onOk={() => exitSketch(true)} okTitle="Exit Sketch and keep it" onCancel={() => exitSketch(false)} />
      {ids.length === 0 && <SketchToolOptions unit={unit} />}
      {ids.length === 0 && (
        <>
          <div className="pm-note">
            Pick a tool on the Sketch tab and draw. Press Esc to stop a tool. Click lines and points (Ctrl or Cmd for several) to add relations between them. Smart Dimension sets sizes.
          </div>
          <Section title="Sketch Status">
            <div className={`pm-static status-${status.status}`}>{status.status === 'fully' ? 'Fully Defined' : status.status === 'over' ? 'Over Defined' : 'Under Defined'}</div>
          </Section>
        </>
      )}
      {ids.length > 0 && (
        <>
          <Section title="Existing Relations">
            {existing.length === 0 && <div className="pm-static">None</div>}
            {existing.map((r) => (
              <div key={r.id} className="mate-row">
                <span>{REL_LABEL[r.type]}</span>
                <button title="Delete this relation" onClick={() => deleteRelation(r.id)}>
                  ×
                </button>
              </div>
            ))}
          </Section>
          <Section title="Add Relations">
            {possible.length === 0 && <div className="pm-static">Select one or two lines, points or circles.</div>}
            <div className="mate-types">
              {possible.map((p) => (
                <button key={p.type} onClick={() => addRelationToSelection(p.type, p.items)}>
                  {REL_LABEL[p.type]}
                </button>
              ))}
            </div>
          </Section>
          {(pick.lines.length > 0 || pick.rounds.length > 0) && (
            <Section title="Options">
              <label className="check">
                <input type="checkbox" checked={[...pick.lines, ...pick.rounds].every((e) => e.construction)} onChange={toggleConstruction} /> For construction
              </label>
            </Section>
          )}
          {one?.type === 'line' && (
            <Section title="Parameters">
              <div className="pm-static">Length: {formatLength(Math.hypot((P(one.a)?.x ?? 0) - (P(one.b)?.x ?? 0), (P(one.a)?.y ?? 0) - (P(one.b)?.y ?? 0)), unit)}</div>
            </Section>
          )}
          {one?.type === 'circle' && (
            <Section title="Parameters">
              <div className="pm-static">Diameter: {formatLength(one.r * 2, unit)}</div>
            </Section>
          )}
        </>
      )}
    </div>
  );
}

export function PropertyManager() {
  const cmd = useApp((s) => s.cmd);
  const sketch = useApp((s) => s.sketch);
  const unit = useApp((s) => s.unit);
  useApp((s) => s.project);
  if (!cmd) {
    if (sketch) return <SketchProperties />;
    return <div className="pm pm-empty">Nothing to set right now. Pick a command from the tabs at the top; its options show here.</div>;
  }
  switch (cmd.t) {
    case 'sketchPlane':
      return (
        <div className="pm">
          <Header icon="sketch" title="Edit Sketch" onCancel={cancelCommand} />
          <div className="pm-message">
            <b>Select:</b> a plane on which to create a sketch for the entity. Click Front, Top or Right Plane in the view or the tree, or a flat face of the part.
          </div>
        </div>
      );
    case 'feature': {
      const d = cmd.draft;
      const [icon, title] = TITLES[d.type === 'extrude' || d.type === 'revolve' || d.type === 'sweep' || d.type === 'loft' ? `${d.type}:${d.op}` : d.type] ?? ['part', 'Feature'];
      return (
        <div className="pm">
          <Header icon={icon} title={cmd.isNew ? title : d.name} onOk={okFeature} onCancel={cancelCommand} />
          <FeatureForm cmd={cmd} unit={unit} />
        </div>
      );
    }
    case 'mate':
      return (
        <div className="pm">
          <Header icon="mate" title="Mate" onOk={() => okMate(cmd.picks.length < 2)} okTitle={cmd.picks.length < 2 ? 'Close' : 'Add the mate'} onCancel={cancelMate} />
          <MateForm cmd={cmd} unit={unit} />
        </div>
      );
    case 'joint':
      return <JointPM cmd={cmd} />;
    case 'insert':
      return (
        <div className="pm">
          <Header icon="insert" title="Insert Component" onOk={cancelCommand} okTitle="Done" onCancel={cancelCommand} />
          <InsertForm />
        </div>
      );
    case 'move':
      return (
        <div className="pm">
          <Header icon={cmd.rotate ? 'rotate' : 'move'} title={cmd.rotate ? 'Rotate Component' : 'Move Component'} onOk={cancelCommand} okTitle="Done" />
          <Section title={cmd.rotate ? 'Rotate' : 'Move'}>
            <div className="pm-static">{cmd.rotate ? 'Drag a component to turn it.' : 'Drag a component to move it.'} Mates still hold, and fixed (f) components stay put.</div>
            <div className="pm-seg">
              <button className={!cmd.rotate ? 'on' : ''} onClick={() => setState({ cmd: { ...cmd, rotate: false } })}>
                Move
              </button>
              <button className={cmd.rotate ? 'on' : ''} onClick={() => setState({ cmd: { ...cmd, rotate: true } })}>
                Rotate
              </button>
            </div>
          </Section>
          <Section title="Options">
            <label className="check">
              <input type="radio" checked={!cmd.collision} onChange={() => setState({ cmd: { ...cmd, collision: false } })} /> Standard Drag
            </label>
            <label className="check">
              <input type="radio" checked={cmd.collision} onChange={() => setState({ cmd: { ...cmd, collision: true } })} /> Collision Detection
            </label>
            {cmd.collision && (
              <label className="check">
                <input type="checkbox" checked={cmd.stop} onChange={(e) => setState({ cmd: { ...cmd, stop: e.target.checked } })} /> Stop at collision
              </label>
            )}
          </Section>
        </div>
      );
    case 'explode':
      return (
        <div className="pm">
          <Header icon="explode" title="Exploded View" onOk={cancelCommand} okTitle="Done" />
          <ExplodeForm cmd={cmd} />
        </div>
      );
    case 'appearance':
      return (
        <div className="pm">
          <Header icon="appearance" title="Appearances" onOk={okAppearance} onCancel={cancelAppearance} />
          <AppearancePM cmd={cmd} />
        </div>
      );
    case 'measure':
      return (
        <div className="pm">
          <Header icon="measure" title="Measure" onOk={cancelCommand} okTitle="Close" />
          <MeasureForm cmd={cmd} unit={unit} />
        </div>
      );
    case 'interference':
      return (
        <div className="pm">
          <Header icon="interference" title="Interference Detection" onOk={cancelCommand} okTitle="Close" />
          <InterferenceForm cmd={cmd} />
        </div>
      );
    case 'offsetEntities':
      return (
        <div className="pm">
          <Header icon="offset" title="Offset Entities" onOk={okOffset} onCancel={cancelOffset} />
          <Section title="Parameters">
            <NumInput label="Offset distance" value={cmd.distance} unit={unit} min={0.01} onChange={(v) => setState({ cmd: { ...cmd, distance: v } })} autoFocus />
            <label className="check" title="Flip the offset to the other side. You can also just click the side you want in the drawing.">
              <input type="checkbox" checked={cmd.reverse} onChange={(e) => setState({ cmd: { ...cmd, reverse: e.target.checked } })} /> Reverse
            </label>
            <label className="check" title="On: the whole connected outline is offset, and a closed outline stays closed. Off: only the lines you picked are offset.">
              <input type="checkbox" checked={cmd.chain} onChange={(e) => setState({ cmd: { ...cmd, chain: e.target.checked } })} /> Select chain (offset the whole outline)
            </label>
            <p className="hint">Click the lines to offset: lines you sketched, or edges of the part. Click a line again to let it go. Then click the side you want the copy on. The yellow line shows where it will land.</p>
          </Section>
        </div>
      );
    default:
      return isRoomCommand(cmd) ? <RoomPM cmd={cmd} unit={unit} /> : <DrawingPM cmd={cmd} />;
  }
}

export type { FaceSig };
export { mateEndGeo };
