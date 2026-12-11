// PropertyManagers for Draft, Rib, Dome and the surface features, laid out like SolidWorks'.

import { featureOf, setDraft } from '../app/actions';
import { useApp, workPart, type Command } from '../app/store';
import type { Feature, Id, PartDoc, PlaneRef } from '../lib/doc';
import { STD_NAMES } from '../lib/frames';
import type { MoreFeature } from '../lib/more';
import type { UnitSystem } from '../lib/units';
import { NumInput } from './LengthInput';
import { Section, Slot } from './PropertyManager';

const names = (base: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${base}<${i + 1}>`);
const featName = (part: PartDoc | null, id: Id): string => (id ? (featureOf(part, id)?.name ?? '(missing)') : '');
const planeName = (part: PartDoc | null, p: PlaneRef): string => (p.kind === 'std' ? STD_NAMES[p.which] : p.kind === 'plane' ? (featureOf(part, p.featureId)?.name ?? 'Plane') : 'Face<1>');

/** [icon, title] for each PropertyManager. */
export const MORE_TITLES: Record<string, [string, string]> = {
  draft: ['draft', 'Draft'],
  rib: ['rib', 'Rib'],
  dome: ['dome', 'Dome'],
  surfaceExtrude: ['surfaceExtrude', 'Surface-Extrude'],
  surfaceRevolve: ['surfaceRevolve', 'Surface-Revolve'],
  surfacePlanar: ['surfacePlanar', 'Planar Surface'],
  surfaceOffset: ['surfaceOffset', 'Offset Surface'],
  surfaceTrim: ['surfaceTrim', 'Trim Surface'],
  surfaceKnit: ['surfaceKnit', 'Knit Surface'],
  thicken: ['thicken', 'Thicken'],
};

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

function Check({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="check">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} /> {label}
    </label>
  );
}

export function MoreForm({ cmd, unit }: { cmd: Extract<Command, { t: 'feature' }>; unit: UnitSystem }) {
  useApp((s) => s.project);
  const part = workPart();
  const d = cmd.draft as MoreFeature;
  const set = (p: Partial<MoreFeature>) => setDraft(p as Partial<Feature>);
  const sketchSlot = (title: string, hint: string, id: Id) => (
    <Section title={title}>
      <Slot name="sketch" items={id ? [featName(part, id)] : []} hint={hint} />
    </Section>
  );
  switch (d.type) {
    case 'draft':
      return (
        <>
          <Section title="Type of Draft">
            <div className="pm-static">Neutral Plane</div>
          </Section>
          <Section title="Draft Angle">
            <NumInput label="Draft Angle" kind="angle" value={d.angle} min={0.01} onChange={(v) => set({ angle: Math.min(89, v) })} autoFocus />
          </Section>
          <Section title="Neutral Plane">
            <Slot name="neutral" items={d.neutral ? [planeName(part, d.neutral)] : []} hint="Click a flat face or a plane. The draft pivots where the faces meet it." />
            <Check on={!!d.reverse} onChange={(v) => set({ reverse: v || undefined })} label="Reverse Direction" />
          </Section>
          <Section title="Faces to Draft">
            <Slot name="faces" items={names('Face', d.faces.length)} hint="Click the faces to lean" onRemove={(i) => set({ faces: d.faces.filter((_, j) => j !== i) })} />
          </Section>
        </>
      );
    case 'rib':
      return (
        <>
          <Section title="Parameters">
            <span className="pm-label">Thickness</span>
            <Seg
              value={d.side}
              options={[
                ['first', 'First Side'],
                ['both', 'Both Sides'],
                ['second', 'Second Side'],
              ]}
              onChange={(v) => set({ side: v })}
            />
            <NumInput label="Rib Thickness" value={d.thickness} unit={unit} min={0.01} onChange={(v) => set({ thickness: v })} autoFocus />
            <span className="pm-label">Extrusion direction</span>
            <Seg
              value={d.dir}
              options={[
                ['parallel', 'Parallel to Sketch'],
                ['normal', 'Normal to Sketch'],
              ]}
              onChange={(v) => set({ dir: v })}
            />
            <Check on={!!d.flip} onChange={(v) => set({ flip: v })} label="Flip material side" />
          </Section>
          {sketchSlot('Selected Contours', 'Click the sketch with the rib line', d.sketchId)}
          <div className="pm-note">Draw one open line between the walls. The ends are extended to meet the part, and the rib fills in up to it.</div>
        </>
      );
    case 'dome':
      return (
        <Section title="Parameters">
          <Slot name="face" items={d.face ? ['Face<1>'] : []} hint="Click a round flat face" />
          <NumInput label="Distance" value={d.distance} unit={unit} min={0.01} onChange={(v) => set({ distance: v })} autoFocus />
          <Check on={!!d.reverse} onChange={(v) => set({ reverse: v || undefined })} label="Reverse Direction (a hollow instead of a bump)" />
          <div className="pm-static">Elliptical dome</div>
        </Section>
      );
    case 'surfaceExtrude':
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
              <select aria-label="End Condition" value={d.end} onChange={(e) => set({ end: e.target.value as 'blind' | 'midplane' })}>
                <option value="blind">Blind</option>
                <option value="midplane">Mid Plane</option>
              </select>
            </div>
            <NumInput label="Depth (D1)" value={d.depth} unit={unit} min={0.01} onChange={(v) => set({ depth: v })} autoFocus />
          </Section>
          {sketchSlot('Selected Contours', 'Click a sketch (open or closed)', d.sketchId)}
        </>
      );
    case 'surfaceRevolve': {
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
          {sketchSlot('Selected Contours', 'Click a sketch with a centerline', d.sketchId)}
        </>
      );
    }
    case 'surfacePlanar':
      return sketchSlot('Bounding Entities', 'Click a closed sketch', d.sketchId);
    case 'surfaceOffset':
      return (
        <Section title="Offset Parameters">
          <Slot name="faces" items={names('Face', d.faces.length)} hint="Click the faces or surfaces to offset" onRemove={(i) => set({ faces: d.faces.filter((_, j) => j !== i) })} />
          <div className="pm-row">
            <button className={`flip${d.flip ? ' on' : ''}`} title="Flip Offset Direction" onClick={() => set({ flip: !d.flip })}>
              ⇅
            </button>
            <NumInput label="Offset distance" value={d.distance} unit={unit} min={0} onChange={(v) => set({ distance: v })} autoFocus />
          </div>
          <div className="pm-note">A distance of 0 copies the faces in place.</div>
        </Section>
      );
    case 'surfaceTrim':
      return (
        <>
          <Section title="Trim Type">
            <div className="pm-static">Standard</div>
          </Section>
          <Section title="Selections">
            <span className="pm-label">Trim tool</span>
            <Slot name="tool" items={d.toolSketchId ? [featName(part, d.toolSketchId)] : d.toolPlane ? [planeName(part, d.toolPlane)] : []} hint="Click a sketch drawn across the surface, or a plane" />
            <Seg
              value={d.mode}
              options={[
                ['keep', 'Keep selections'],
                ['remove', 'Remove selections'],
              ]}
              onChange={(v) => set({ mode: v })}
            />
            <Slot name="target" items={d.target ? ['Surface-Trim piece<1>'] : []} hint={d.mode === 'keep' ? 'Click the part of the surface to keep' : 'Click the part of the surface to remove'} />
          </Section>
        </>
      );
    case 'surfaceKnit':
      return (
        <Section title="Selections">
          <Slot name="surfaces" items={names('Surface', d.surfaces.length)} hint="Click the surfaces to join" onRemove={(i) => set({ surfaces: d.surfaces.filter((_, j) => j !== i) })} />
          <Check on={!!d.solid} onChange={(v) => set({ solid: v || undefined })} label="Create solid (when the surfaces close up)" />
          <Check on onChange={() => undefined} label="Merge entities" />
        </Section>
      );
    case 'thicken':
      return (
        <Section title="Thicken Parameters">
          <Slot name="surface" items={d.surface ? ['Surface<1>'] : []} hint="Click the surface to thicken" />
          <span className="pm-label">Thickness</span>
          <Seg
            value={d.side}
            options={[
              ['one', 'Side 1'],
              ['both', 'Both Sides'],
              ['other', 'Side 2'],
            ]}
            onChange={(v) => set({ side: v })}
          />
          <NumInput label="Thickness" value={d.thickness} unit={unit} min={0.01} onChange={(v) => set({ thickness: v })} autoFocus />
          <Check on onChange={() => undefined} label="Merge result" />
        </Section>
      );
  }
}
