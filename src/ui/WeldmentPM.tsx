// Weldments on screen: the Weldments tab of the CommandManager, the
// PropertyManagers for Structural Member, Trim/Extend, End Cap and Gusset
// (laid out like SolidWorks'), and the weldment cut list.

import { featureOf, setDraft, startFeature } from '../app/actions';
import { getState, setState, useApp, workPart, type Command, type FeatureKind } from '../app/store';
import { currentMembers, exportWeldCutList, isWeldment, memberLabel, weldRows } from '../app/weldActions';
import type { Feature, PartDoc } from '../lib/doc';
import { formatLength, type UnitSystem } from '../lib/units';
import { libraryProfile, profileDescription, profileShape, profileType, profileTypes, STANDARD_LABEL, type Anchor, type CornerType, type ProfileStandard, type TrimType, type WeldProfile } from '../lib/weldment';
import { loopPoints } from '../lib/sketch/profiles';
import { Modal } from './Dialogs';
import { NumInput } from './LengthInput';
import { Section, Slot } from './PropertyManager';

export const WELD_TITLES: Record<string, [string, string]> = {
  weldment: ['weldment', 'Weldment'],
  structuralMember: ['structuralMember', 'Structural Member'],
  trimExtend: ['trimExtend', 'Trim/Extend'],
  endCap: ['endCap', 'End Cap'],
  gusset: ['gusset', 'Gusset'],
};

interface Btn {
  icon: string;
  label: string;
  title: string;
  run: () => void;
  active?: boolean;
  big?: boolean;
}

/** The Weldments tab of the CommandManager. */
export function weldGroups(): Btn[][] {
  const c = getState().cmd;
  const on = (type: string) => c?.t === 'feature' && c.draft.type === type;
  const feat = (kind: FeatureKind) => () => startFeature(kind);
  return [
    [
      { icon: 'weldment', label: 'Weldment', title: 'Weldment: make this part a weldment, a frame built from lengths of stock, with its own cut list', run: feat('weldment'), big: true },
      { icon: 'structuralMember', label: 'Structural Member', title: 'Structural Member: run a profile (tube, angle, 2x4, face frame stock, a moulding ...) along the lines of a sketch, with mitred or butt corners', run: feat('structuralMember'), big: true, active: on('structuralMember') },
    ],
    [
      { icon: 'trimExtend', label: 'Trim/Extend', title: 'Trim/Extend: cut a member back to, or stretch it out to, another member or a flat face', run: feat('trimExtend'), big: true, active: on('trimExtend') },
      { icon: 'endCap', label: 'End Cap', title: 'End Cap: close the open end of a tube with a plate', run: feat('endCap'), big: true, active: on('endCap') },
    ],
    [{ icon: 'gusset', label: 'Gusset', title: 'Gusset: a triangular or polygonal plate that braces the corner between two members', run: feat('gusset'), big: true, active: on('gusset') }],
    [
      { icon: 'cut', label: 'Extruded Cut', title: 'Extruded Cut: cut through the members', run: feat('cut'), active: on('extrude') },
      { icon: 'hole', label: 'Hole Wizard', title: 'Hole Wizard: holes in the members', run: feat('hole'), active: on('hole') },
      { icon: 'chamfer', label: 'Chamfer', title: 'Chamfer: bevel edges (weld preparation)', run: feat('chamfer'), active: on('chamfer') },
    ],
    [{ icon: 'cutlist', label: 'Weldment Cut List', title: 'Weldment Cut List: every piece with its profile, length and end cut angles', run: () => setState({ dialog: 'weldCutList' }), big: true }],
  ];
}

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

const featName = (part: PartDoc | null, id: string): string => featureOf(part, id)?.name ?? '(missing)';

/** A small picture of the cross-section, with the point the sketch line goes through. */
function ProfilePicture({ profile, anchor, mirror, angle }: { profile: WeldProfile; anchor: Anchor; mirror: boolean; angle: number }) {
  const shape = profileShape(profile, anchor, mirror);
  const [x0, y0, x1, y1] = shape.box;
  const r = Math.max(Math.hypot(x0, y0), Math.hypot(x1, y1), Math.hypot(x0, y1), Math.hypot(x1, y0), 1) * 1.15;
  const path = [shape.region.outer, ...shape.region.holes]
    .map(
      (l) =>
        loopPoints(l)
          .map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(3)} ${(-p[1]).toFixed(3)}`)
          .join(' ') + 'Z',
    )
    .join(' ');
  return (
    <svg className="weld-profile" viewBox={`${-r} ${-r} ${2 * r} ${2 * r}`} width={120} height={120} role="img" aria-label="Profile cross-section">
      <g transform={`rotate(${-angle})`}>
        <path d={path} fillRule="evenodd" />
      </g>
      <circle cx={0} cy={0} r={r * 0.035} className="pierce" />
    </svg>
  );
}

const ANCHORS: Anchor[][] = [
  ['tl', 't', 'tr'],
  ['l', 'c', 'r'],
  ['bl', 'b', 'br'],
];

const CORNERS: [CornerType, string][] = [
  ['miter', 'End Miter'],
  ['butt1', 'End Butt1'],
  ['butt2', 'End Butt2'],
];

const TRIMS: [TrimType, string][] = [
  ['trim', 'End Trim'],
  ['miter', 'End Miter'],
  ['butt1', 'End Butt1'],
  ['butt2', 'End Butt2'],
];

function CutListTable({ part, unit }: { part: PartDoc; unit: UnitSystem }) {
  const rows = weldRows(part);
  const f = (v: number) => formatLength(v, unit);
  if (!rows.length) return <div className="pm-static">No members yet. Sketch the frame as lines and use Structural Member.</div>;
  return (
    <table className="grid weld-cutlist">
      <thead>
        <tr>
          <th>Item</th>
          <th>Qty</th>
          <th>Description</th>
          <th>Length</th>
          <th>Angle1</th>
          <th>Angle2</th>
          <th>Material</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.item}>
            <td>{r.item}</td>
            <td>{r.qty}</td>
            <td>{r.kind === 'plate' ? `${r.description} ${f(r.thickness)} x ${f(r.width)}` : r.description}</td>
            <td>{f(r.length)}</td>
            <td>{r.kind === 'member' ? `${r.angle1 ?? 0}°` : ''}</td>
            <td>{r.kind === 'member' ? `${r.angle2 ?? 0}°` : ''}</td>
            <td>{part.material}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function WeldForm({ cmd, unit }: { cmd: Extract<Command, { t: 'feature' }>; unit: UnitSystem }) {
  useApp((s) => s.project);
  const part = workPart();
  const d = cmd.draft;
  const set = (p: Partial<Feature>) => setDraft(p);
  switch (d.type) {
    case 'weldment':
      return (
        <Section title="Weldment">
          <div className="pm-static">This part is a weldment: a frame made from lengths of stock. Its cut list is on the Weldments tab and in the tree.</div>
        </Section>
      );
    case 'structuralMember': {
      const p = d.profile;
      const type = profileType(p);
      const setProfile = (profile: WeldProfile, extra: Partial<Feature> = {}) => set({ profile, ...extra } as Partial<Feature>);
      const lines = d.sketchIds.reduce((n, id) => {
        const sk = featureOf(part, id);
        return n + (sk?.type === 'sketch' ? sk.entities.filter((e) => e.type === 'line' && !e.construction && !e.refOnly).length : 0);
      }, 0);
      return (
        <>
          <Section title="Selections">
            <label className="pm-label">Standard</label>
            <select
              aria-label="Standard"
              value={p.std}
              onChange={(e) => {
                const np = libraryProfile(e.target.value as ProfileStandard);
                setProfile(np, { anchor: profileType(np)?.anchor ?? 'c' });
              }}
            >
              {(Object.keys(STANDARD_LABEL) as ProfileStandard[]).map((s) => (
                <option key={s} value={s}>
                  {STANDARD_LABEL[s]}
                </option>
              ))}
            </select>
            <label className="pm-label">Type</label>
            <select
              aria-label="Type"
              value={p.type}
              onChange={(e) => {
                const np = libraryProfile(p.std, e.target.value);
                setProfile(np, { anchor: profileType(np)?.anchor ?? 'c' });
              }}
            >
              {profileTypes(p.std).map((t) => (
                <option key={t.type} value={t.type}>
                  {t.label}
                </option>
              ))}
            </select>
            <label className="pm-label">Size</label>
            <select aria-label="Size" value={p.size} onChange={(e) => e.target.value !== 'Custom' && setProfile(libraryProfile(p.std, p.type, e.target.value))}>
              {type?.sizes.map((s) => (
                <option key={s.name} value={s.name}>
                  {s.name}
                </option>
              ))}
              {p.size === 'Custom' && <option value="Custom">Custom</option>}
            </select>
            <div className="weld-profile-row">
              <ProfilePicture profile={p} anchor={d.anchor} mirror={!!d.mirror} angle={d.angle} />
              <div className="pm-static">{profileDescription(p, (v) => formatLength(v, unit))}</div>
            </div>
          </Section>
          <Section title="Path segments">
            <Slot
              name="sketches"
              items={d.sketchIds.map((id) => featName(part, id))}
              hint="Click a sketch, in the view or in the tree"
              onRemove={(i) => set({ sketchIds: d.sketchIds.filter((_, j) => j !== i) } as Partial<Feature>)}
            />
            <div className="pm-static">{lines ? `${lines} member${lines > 1 ? 's' : ''}: one along every line.` : 'Every straight line of the sketch gets a member. Centerlines are left out.'}</div>
          </Section>
          <Section title="Settings">
            <label className="pm-label">Apply corner treatment</label>
            <Seg value={d.corner} options={CORNERS} onChange={(corner) => set({ corner } as Partial<Feature>)} />
            <div className="pm-static">{d.corner === 'miter' ? 'Corners are cut at an angle so both pieces show the same face.' : 'One piece runs through and the other stops against it. Butt1 and Butt2 swap which.'}</div>
            <NumInput label="Gap between connected segments" value={d.gap} unit={unit} min={0} onChange={(gap) => set({ gap } as Partial<Feature>)} />
            <label className="check">
              <input type="checkbox" checked={!!d.mirror} onChange={(e) => set({ mirror: e.target.checked || undefined } as Partial<Feature>)} /> Mirror profile
            </label>
            <NumInput label="Rotation angle" kind="angle" value={d.angle} onChange={(angle) => set({ angle } as Partial<Feature>)} />
            <label className="pm-label">Locate profile (where the sketch line goes through)</label>
            <div className="weld-anchor" role="group" aria-label="Locate profile">
              {ANCHORS.flat().map((a) => (
                <button key={a} className={d.anchor === a ? 'on' : ''} aria-label={`Locate profile ${a}`} title={a === 'c' ? 'Through the middle' : 'Through this corner or side'} onClick={() => set({ anchor: a } as Partial<Feature>)} />
              ))}
            </div>
          </Section>
          <Section title="Profile sizes">
            {type?.fields.map(([k, label]) => (
              <NumInput key={k} label={label} value={p.dims[k] ?? 0} unit={unit} min={k === 'r' ? 0 : 0.01} onChange={(v) => setProfile({ ...p, size: 'Custom', dims: { ...p.dims, [k]: v } })} />
            ))}
          </Section>
        </>
      );
    }
    case 'trimExtend': {
      const members = currentMembers(part);
      const faceMode = cmd.slot === 'boundaryFace' || d.boundary?.t === 'face';
      const boundaryItems = !d.boundary ? [] : d.boundary.t === 'face' ? ['Face<1>'] : [memberLabel(part, d.boundary.key, members)];
      return (
        <>
          <Section title="Corner Type">
            <Seg value={d.corner} options={TRIMS} onChange={(corner) => set({ corner } as Partial<Feature>)} />
            <div className="pm-static">
              {d.corner === 'trim' ? 'The member is cut off (or stretched) to stop at the boundary.' : d.corner === 'miter' ? 'Both members are cut at an angle where they meet.' : d.corner === 'butt1' ? 'The trimmed member stops against the side of the boundary member.' : 'The boundary member stops against the side of the trimmed member.'}
            </div>
          </Section>
          <Section title="Bodies to be Trimmed">
            <Slot name="bodies" items={d.bodies.map((k) => memberLabel(part, k, members))} hint="Click the members to trim or extend" onRemove={(i) => set({ bodies: d.bodies.filter((_, j) => j !== i) } as Partial<Feature>)} />
          </Section>
          <Section title="Trimming Boundary">
            <label className="check">
              <input type="radio" checked={!faceMode} onChange={() => setState({ cmd: { ...cmd, draft: { ...d, boundary: null }, slot: 'boundary' } })} /> Bodies
            </label>
            <label className="check">
              <input type="radio" checked={faceMode} onChange={() => setState({ cmd: { ...cmd, draft: { ...d, boundary: null }, slot: 'boundaryFace' } })} /> Face / Plane
            </label>
            <Slot name={faceMode ? 'boundaryFace' : 'boundary'} items={boundaryItems} hint={faceMode ? 'Click here, then a flat face or a plane' : 'Click here, then the member to trim to'} onRemove={() => set({ boundary: null } as Partial<Feature>)} />
            <NumInput label="Weld gap" value={d.gap} unit={unit} min={0} onChange={(gap) => set({ gap } as Partial<Feature>)} />
          </Section>
        </>
      );
    }
    case 'endCap': {
      const members = currentMembers(part);
      return (
        <>
          <Section title="Parameters">
            <Slot
              name="ends"
              items={d.ends.map((e) => `${memberLabel(part, e.key, members)} end ${e.end + 1}`)}
              hint="Click the open end face of a member"
              onRemove={(i) => set({ ends: d.ends.filter((_, j) => j !== i) } as Partial<Feature>)}
            />
            <label className="pm-label">Thickness direction</label>
            <Seg
              value={d.direction}
              options={[
                ['outward', 'Outward'],
                ['inward', 'Inward'],
                ['internal', 'Internal'],
              ]}
              onChange={(direction) => set({ direction } as Partial<Feature>)}
            />
            <div className="pm-static">{d.direction === 'outward' ? 'The plate sits on the end and adds to the length.' : d.direction === 'inward' ? 'The member is shortened by the plate, so the overall length stays the same.' : 'The plate fits inside the tube.'}</div>
            <NumInput label="Thickness" value={d.thickness} unit={unit} min={0.01} onChange={(thickness) => set({ thickness } as Partial<Feature>)} />
          </Section>
          <Section title="Offset">
            <NumInput label={d.direction === 'internal' ? 'Distance in from the end' : 'In from the outside edge'} value={d.inset} unit={unit} min={0} onChange={(inset) => set({ inset } as Partial<Feature>)} />
          </Section>
        </>
      );
    }
    case 'gusset':
      return (
        <>
          <Section title="Supporting Faces">
            <Slot name="faces" items={d.faces.map((_, i) => `Face<${i + 1}>`)} hint="Click the two flat faces that meet in the corner" onRemove={(i) => set({ faces: d.faces.filter((_, j) => j !== i) } as Partial<Feature>)} />
          </Section>
          <Section title="Profile">
            <Seg
              value={d.profile}
              options={[
                ['triangular', 'Triangular'],
                ['polygonal', 'Polygonal'],
              ]}
              onChange={(profile) => set({ profile } as Partial<Feature>)}
            />
            <NumInput label="Profile Distance1 (d1)" value={d.d1} unit={unit} min={0.1} onChange={(d1) => set({ d1 } as Partial<Feature>)} />
            <NumInput label="Profile Distance2 (d2)" value={d.d2} unit={unit} min={0.1} onChange={(d2) => set({ d2 } as Partial<Feature>)} />
            {d.profile === 'polygonal' && <NumInput label="Profile Distance3 (d3)" value={d.d3} unit={unit} min={0} onChange={(d3) => set({ d3 } as Partial<Feature>)} />}
            <NumInput label="Chamfer (room for the weld in the corner)" value={d.chamfer} unit={unit} min={0} onChange={(chamfer) => set({ chamfer } as Partial<Feature>)} />
          </Section>
          <Section title="Thickness">
            <Seg
              value={d.side}
              options={[
                ['inner', 'Inner Side'],
                ['mid', 'Both Sides'],
                ['outer', 'Outer Side'],
              ]}
              onChange={(side) => set({ side } as Partial<Feature>)}
            />
            <NumInput label="Gusset Thickness" value={d.thickness} unit={unit} min={0.01} onChange={(thickness) => set({ thickness } as Partial<Feature>)} />
          </Section>
          <Section title="Location">
            <NumInput label="Offset from the middle" value={d.offset} unit={unit} onChange={(offset) => set({ offset } as Partial<Feature>)} />
          </Section>
        </>
      );
    default:
      return null;
  }
}

/** The weldment cut list of the open part: Tools > Weldment Cut List, or the Cut list folder in the tree. */
export function WeldCutListDialog() {
  useApp((s) => s.project);
  const unit = useApp((s) => s.unit);
  const part = workPart();
  if (!part || !isWeldment(part)) return <Modal title="Weldment Cut List">Open a weldment part to see its cut list. Start one with Weldments &gt; Structural Member.</Modal>;
  const rows = weldRows(part);
  const total = rows.filter((r) => r.kind === 'member').reduce((s, r) => s + r.qty * r.length, 0);
  return (
    <Modal title={`Weldment Cut List: ${part.name}`} wide>
      <CutListTable part={part} unit={unit} />
      <div className="summary">
        <span>
          {rows.reduce((s, r) => s + r.qty, 0)} pieces, {formatLength(total, unit)} of stock in all (before saw cuts)
        </span>
      </div>
      <div className="modal-actions">
        <button onClick={() => exportWeldCutList(part)}>Export CSV</button>
      </div>
    </Modal>
  );
}

/** How many different pieces the cut list has, for the "Cut list(n)" folder in the tree. */
export const weldCutCount = (part: PartDoc): number => weldRows(part).reduce((s, r) => s + r.qty, 0);
