// The Joinery PropertyManager: the two parts, the joint from the library and
// its sizes. Sizes left alone are worked out from the parts and follow them.

import { getBuiltBase } from '../app/built';
import { cancelJoint, currentJointId, deleteJoint, editJoint, makeIndependent, okJoint, removeJointPick, setJointDraft } from '../app/joineryActions';
import { activeDoc, useApp, type Command } from '../app/store';
import { instanceLabels } from '../lib/assembly';
import { findDoc, type AssemblyDoc, type Id } from '../lib/doc';
import { BISCUITS, evalJoint, JOINT_KINDS, kindInfo, partUses, type Joint, type JointParams } from '../lib/joinery';
import { formatLength } from '../lib/units';
import { Icon } from './icons';
import { NumInput } from './LengthInput';
import { Section } from './PropertyManager';
import './joinery.css';

type JointCmd = Extract<Command, { t: 'joint' }>;

const ROLES: Record<string, [string, string]> = {
  cut: ['Cuts', 'Gets cut'],
  dado: ['Goes in', 'Gets the cut'],
  tongue: ['Tongue on', 'Groove in'],
  tenon: ['Tenon on', 'Mortise in'],
  dowel: ['End of', 'Face of'],
  biscuit: ['End of', 'Face of'],
  dovetail: ['Tails on', 'Pins on'],
  box: ['Fingers on', 'Meets'],
  halfLap: ['First', 'Second'],
};

export function JointPM({ cmd }: { cmd: JointCmd }) {
  const project = useApp((s) => s.project);
  const unit = useApp((s) => s.unit);
  const asm = activeDoc() as AssemblyDoc;
  if (asm?.kind !== 'assembly') return null;
  const labels = instanceLabels(project, asm);
  const info = kindInfo(cmd.kind);
  const joint: Joint | undefined = asm.joints?.find((j) => j.id === currentJointId());
  const ev = joint && cmd.picks.length === 2 ? evalJoint(project, asm, joint, getBuiltBase) : null;
  const r = ev?.resolved ?? {};
  const set = (p: JointParams) => setJointDraft({ params: { ...cmd.params, ...p } });
  const typed = Object.keys(cmd.params).length > 0;
  const nameOf = (path: Id[]) => labels.get(path[0]) ?? 'part';
  const roles = ROLES[cmd.kind];
  const len = (v?: number) => formatLength(v ?? 0, unit);

  // A part used more than once gets the joint on every copy.
  const shared = cmd.picks
    .map((path, i) => {
      if (path.length !== 1 || (cmd.kind === 'cut' && i === 0)) return null;
      const comp = asm.components.find((c) => c.id === path[0]);
      const doc = findDoc(project, comp?.ref);
      const uses = doc ? partUses(project, doc.id) : 0;
      return comp && doc && uses > 1 ? { compId: comp.id, name: doc.name, label: nameOf(path), uses } : null;
    })
    .filter((x): x is { compId: Id; name: string; label: string; uses: number } => !!x);

  const sizes = () => {
    if (!ev || ev.error) return null;
    switch (cmd.kind) {
      case 'dado':
      case 'halfLap':
        return r.depth !== undefined && (cmd.kind === 'dado' || ev.into !== undefined) ? <NumInput label={cmd.kind === 'dado' ? 'Depth' : 'Lap length'} value={r.depth} unit={unit} min={0.1} onChange={(v) => set({ depth: v })} /> : null;
      case 'tongue':
        return (
          <>
            <NumInput label="Tongue thickness" value={r.thickness ?? 0} unit={unit} min={0.1} onChange={(v) => set({ thickness: v })} />
            <NumInput label="Depth" value={r.depth ?? 0} unit={unit} min={0.1} onChange={(v) => set({ depth: v })} />
          </>
        );
      case 'tenon':
        return (
          <>
            <NumInput label="Tenon thickness" value={r.thickness ?? 0} unit={unit} min={0.1} onChange={(v) => set({ thickness: v })} />
            <NumInput label="Tenon width" value={r.width ?? 0} unit={unit} min={0.1} onChange={(v) => set({ width: v })} />
            <NumInput label="Tenon length" value={r.depth ?? 0} unit={unit} min={0.1} onChange={(v) => set({ depth: v })} />
            <button className="wide" onClick={() => set({ depth: ev.into })}>
              Through tenon
            </button>
          </>
        );
      case 'dowel':
        return (
          <>
            <NumInput label="Number of dowels" kind="count" value={r.count ?? 1} min={1} onChange={(v) => set({ count: v })} />
            <NumInput label="Diameter" value={r.diameter ?? 0} unit={unit} min={0.1} onChange={(v) => set({ diameter: v })} />
            <NumInput label={`Depth in ${nameOf(cmd.picks[1])}`} value={r.depth ?? 0} unit={unit} min={0.1} onChange={(v) => set({ depth: v })} />
            <NumInput label={`Depth in ${nameOf(cmd.picks[0])}`} value={r.depthA ?? 0} unit={unit} min={0.1} onChange={(v) => set({ depthA: v })} />
          </>
        );
      case 'biscuit':
        return (
          <>
            <label className="num">
              <span>Biscuit size</span>
              <select aria-label="Biscuit size" value={r.size ?? 20} onChange={(e) => set({ size: Number(e.target.value) as 0 | 10 | 20 })}>
                {Object.entries(BISCUITS).map(([k, b]) => (
                  <option key={k} value={k}>
                    #{k} ({len(b.length)} × {len(b.width)})
                  </option>
                ))}
              </select>
            </label>
            <NumInput label="Number of biscuits" kind="count" value={r.count ?? 1} min={1} onChange={(v) => set({ count: v })} />
          </>
        );
      case 'dovetail':
        return (
          <>
            <NumInput label="Number of tails" kind="count" value={r.count ?? 1} min={1} onChange={(v) => set({ count: v })} />
            <NumInput label="Slope (1 in ...)" kind="number" value={r.slope ?? 8} min={1} onChange={(v) => set({ slope: v })} title="6 is usual for softwood, 8 for hardwood" />
            <NumInput label="Pin width (narrow end)" value={r.pin ?? 0} unit={unit} min={0.1} onChange={(v) => set({ pin: v })} />
            <NumInput label="Tail length" value={r.depth ?? 0} unit={unit} min={0.1} onChange={(v) => set({ depth: v })} title="The full thickness gives through dovetails; less gives half-blind dovetails" />
          </>
        );
      case 'box':
        return (
          <>
            <NumInput label="Number of fingers" kind="count" value={r.count ?? 3} min={2} onChange={(v) => set({ count: v })} />
            <NumInput label="Finger length" value={r.depth ?? 0} unit={unit} min={0.1} onChange={(v) => set({ depth: v })} />
          </>
        );
      default:
        return null;
    }
  };

  const summary = (): string | null => {
    if (!ev || ev.error) return null;
    const a = nameOf(cmd.picks[0]);
    const b = nameOf(cmd.picks[1]);
    if (cmd.kind === 'cut') return `${b} is cut to fit around ${a}. ${a} is not changed.`;
    if (cmd.kind === 'dowel') return `${r.count} dowel${r.count === 1 ? '' : 's'}, ${len(r.diameter)} × ${len((r.depth ?? 0) + (r.depthA ?? 0))}. They are counted in the cut list.`;
    if (cmd.kind === 'biscuit') return `${r.count} #${r.size} biscuit${r.count === 1 ? '' : 's'}. They are counted in the cut list.`;
    if (cmd.kind === 'halfLap' && !ev.grows) return `${a} and ${b} each lose half their thickness where they cross.`;
    const what = ev.labelB === 'Dado' || ev.labelB === 'Groove' || ev.labelB === 'Rabbet' ? `a ${ev.labelB.toLowerCase()}` : cmd.kind === 'tenon' ? 'a mortise' : cmd.kind === 'tongue' ? 'a groove' : 'the matching cut';
    return `${a} gets ${len(ev.grows)} longer and ${b} gets ${what}. The extra length is in the cut list.`;
  };

  const s = summary();
  return (
    <div className="pm">
      <div className="pm-head">
        <div className="pm-title">
          <Icon name={cmd.kind === 'cut' ? 'cutWith' : 'joint'} /> {cmd.editing ? (joint?.name ?? 'Joint') : cmd.kind === 'cut' ? 'Cut With Part' : 'Joinery'}
        </div>
        <div className="pm-buttons">
          <button className="pm-ok" title={cmd.picks.length < 2 ? 'Close' : 'OK: keep the joint'} aria-label="OK" onClick={() => okJoint()}>
            <Icon name="check" size={20} />
          </button>
          <button className="pm-cancel" title="Cancel" aria-label="Cancel" onClick={cancelJoint}>
            <Icon name="x" size={20} />
          </button>
        </div>
      </div>
      <Section title="Parts">
        <div className="slot active" data-slot="joint-parts">
          {cmd.picks.length === 0 && <span className="slot-hint">{cmd.kind === 'cut' ? 'Click the part that does the cutting, then the part to cut' : 'Click two parts that touch'}</span>}
          {cmd.picks.map((p, i) => (
            <div key={p.join('/')} className="slot-item">
              <span>
                <span className="joint-role">{roles[cmd.picks.length === 2 ? i : 0]}</span>
                {nameOf(p)}
              </span>
              {!cmd.editing && (
                <button title="Remove from the selection" onClick={() => removeJointPick(i)}>
                  ×
                </button>
              )}
            </div>
          ))}
          {cmd.picks.length === 1 && <span className="slot-hint">Now click the part it meets</span>}
        </div>
        {cmd.picks.length === 2 && (
          <button className="wide" title="Swap which part goes into which" onClick={() => setJointDraft({ swap: true })}>
            ⇄ Swap the two parts
          </button>
        )}
      </Section>
      {cmd.kind !== 'cut' && (
        <Section title="Joint Type">
          <div className="joint-types">
            {JOINT_KINDS.filter((k) => k.kind !== 'cut').map((k) => (
              <button key={k.kind} className={cmd.kind === k.kind ? 'on' : ''} onClick={() => setJointDraft({ kind: k.kind })}>
                {k.label}
              </button>
            ))}
          </div>
          <p className="hint">{info.hint}</p>
        </Section>
      )}
      {cmd.kind === 'cut' && <div className="pm-note">{info.hint}</div>}
      {ev?.error && (
        <Section title="Cannot make this joint yet">
          <div className="pm-static joint-error">{ev.error}</div>
        </Section>
      )}
      {ev && !ev.error && cmd.kind !== 'cut' && (
        <Section title="Sizes">
          {sizes()}
          {cmd.kind === 'halfLap' && (
            <label className="check">
              <input type="checkbox" checked={cmd.flip} onChange={(e) => setJointDraft({ flip: e.target.checked })} /> Flip which half each part keeps
            </label>
          )}
          {typed ? (
            <button className="wide" title="Go back to sizes worked out from the parts; they then follow the parts when they change" onClick={() => setJointDraft({ params: {} })}>
              Back to automatic sizes
            </button>
          ) : (
            <p className="hint">These sizes are worked out from the parts and follow them. Type a size to fix it.</p>
          )}
        </Section>
      )}
      {s && <div className="pm-note">{s}</div>}
      {shared.map((x) => (
        <div key={x.compId} className="joint-warn">
          {x.name} is used {x.uses} times, so every copy gets this cut. If only {x.label} should have it:
          <br />
          <button onClick={() => makeIndependent(x.compId)}>Make {x.label} its own part</button>
        </div>
      ))}
      {!cmd.editing && (
        <Section title="Joints">
          {!(asm.joints ?? []).filter((j) => j.id !== currentJointId()).length && <div className="pm-static">No joints yet.</div>}
          {(asm.joints ?? [])
            .filter((j) => j.id !== currentJointId())
            .map((j) => (
              <div key={j.id} className="mate-row">
                <span onDoubleClick={() => cmd.picks.length === 0 && (cancelJoint(), editJoint(j.id))}>
                  {j.name} ({nameOf(j.a)}, {nameOf(j.b)})
                </span>
                {cmd.picks.length === 0 && (
                  <button title="Delete this joint" onClick={() => deleteJoint(j.id)}>
                    ×
                  </button>
                )}
              </div>
            ))}
        </Section>
      )}
    </div>
  );
}
