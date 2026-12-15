// The Edit Appearance PropertyManager: what to put it on (Selected Geometry),
// the library of appearances, the paint colour, and the grain direction and
// texture size (Mapping), like SolidWorks.

import { addAppearancePick, appearanceScopes, cancelAppearance, okAppearance, removeAppearance, removeAppearancePick, setAppearance, setAppearanceScope } from '../app/appearanceActions';
import { activeDoc, useApp, type Command } from '../app/store';
import { APPEARANCE_GROUPS, APPEARANCES, appearanceDef, PAINT_COLORS, partAtPath, type AppearanceDef, type AppearanceScope } from '../lib/appearance';
import { instanceLabels } from '../lib/assembly';
import { findDoc } from '../lib/doc';
import { textureUrl } from '../view3d/appearanceMaterials';
import { NumInput } from './LengthInput';
import { Section } from './PropertyManager';
import './appearance.css';

type AppCmd = Extract<Command, { t: 'appearance' }>;

const SCOPE_LABEL: Record<AppearanceScope, string> = { face: 'Face', part: 'Part', comp: 'Component', asm: 'Assembly' };
const SCOPE_HELP: Record<AppearanceScope, string> = {
  face: 'Only the faces you click. Every copy of the part shows it.',
  part: 'The whole part, everywhere it is used.',
  comp: 'Only the components you click, and only in this assembly.',
  asm: 'Everything in this assembly.',
};

function swatchStyle(def: AppearanceDef, color?: string): React.CSSProperties {
  const c = color ?? def.color;
  if (def.id === 'chrome') return { background: 'linear-gradient(160deg, #fdfdfd 0%, #8d949c 38%, #f4f6f8 52%, #5d646c 70%, #e4e7ea 100%)' };
  if (def.texture) return { backgroundColor: c, backgroundImage: `url(${textureUrl(def.texture)})`, backgroundSize: def.texture === 'drywall' || def.texture.endsWith('ranite') ? '160px' : '120px', backgroundBlendMode: 'multiply' };
  return { background: def.roughness < 0.2 ? `linear-gradient(150deg, #ffffffcc 0%, ${c} 30%, ${c} 100%)` : c };
}

export function AppearancePM({ cmd }: { cmd: AppCmd }) {
  const project = useApp((s) => s.project);
  const context = useApp((s) => s.context);
  const doc = activeDoc();
  if (!doc || doc.kind === 'drawing') return null;
  const scopes = appearanceScopes();
  const partMode = doc.kind === 'part' || !!context;
  const labels = doc.kind === 'assembly' ? instanceLabels(project, doc) : new Map<string, string>();
  const partName = (path: string[]) => findDoc(project, context?.partId ?? partAtPath(project, doc, path) ?? undefined)?.name ?? 'Part';
  const def = cmd.app ? appearanceDef(cmd.app.id) : null;
  const color = cmd.app?.color ?? def?.color ?? '#ffffff';
  let faceNo = 0;
  const items =
    cmd.scope === 'asm'
      ? [doc.name]
      : cmd.scope === 'part' && partMode
        ? [partName([])]
        : cmd.picks.map((p) => (cmd.scope === 'face' ? `Face<${++faceNo}>${partMode ? '' : ` @ ${labels.get(p.path[0]) ?? 'part'}`}` : cmd.scope === 'comp' ? (labels.get(p.path[0]) ?? 'Component') : partName(p.path)));
  const fixed = cmd.scope === 'asm' || (cmd.scope === 'part' && partMode);
  const groups = APPEARANCE_GROUPS;
  return (
    <>
      <Section title="Selected Geometry">
        <div className="pm-seg">
          {scopes.map((s) => (
            <button key={s} className={cmd.scope === s ? 'on' : ''} title={SCOPE_HELP[s]} onClick={() => setAppearanceScope(s)}>
              {SCOPE_LABEL[s]}
            </button>
          ))}
        </div>
        <div className="slot active" data-slot="appearance">
          {items.length === 0 && <span className="slot-hint">{cmd.scope === 'face' ? 'Click faces in the view' : 'Click parts in the view or the tree'}</span>}
          {items.map((t, i) => (
            <div key={i} className="slot-item">
              {t}
              {!fixed && (
                <button title="Remove from the selection" onClick={() => removeAppearancePick(i)}>
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
        <div className="pm-static">{SCOPE_HELP[cmd.scope]}</div>
      </Section>
      <Section title="Appearance">
        {groups.map((g) => (
          <div key={g}>
            <div className="app-group">{g}</div>
            <div className="app-grid">
              {APPEARANCES.filter((a) => a.group === g).map((a) => (
                <button key={a.id} className={`app-swatch${cmd.app?.id === a.id ? ' on' : ''}`} title={a.name} data-appearance={a.id} onClick={() => setAppearance({ id: a.id })}>
                  <span className="app-chip" style={swatchStyle(a, cmd.app?.id === a.id ? cmd.app.color : undefined)} />
                  <span className="app-name">{a.name}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </Section>
      {def && def.id !== 'chrome' && (
        <Section title={def.paint ? 'Paint Color' : 'Color'}>
          {def.paint && (
            <div className="paint-grid">
              {PAINT_COLORS.map((c) => (
                <button key={c.name} className={`paint${color.toLowerCase() === c.color ? ' on' : ''}`} title={c.name} aria-label={c.name} style={{ background: c.color }} onClick={() => setAppearance({ color: c.color })} />
              ))}
            </div>
          )}
          <label className="app-color">
            <input type="color" value={color} onChange={(e) => setAppearance({ color: e.target.value })} /> {def.paint ? 'Any other color' : 'Stain / tint color'}
          </label>
          {cmd.app?.color && !def.paint && (
            <button className="wide" onClick={() => setAppearance({ color: undefined })}>
              Back to natural color
            </button>
          )}
        </Section>
      )}
      {def?.texture && (
        <Section title="Mapping">
          {def.grain && (
            <>
              <NumInput label="Grain direction" kind="angle" value={cmd.app?.angle ?? 0} title="0 = along the length of the part; 90 = across it" onChange={(v) => setAppearance({ angle: ((v % 360) + 360) % 360 })} />
              <div className="pm-seg">
                <button className={!cmd.app?.angle ? 'on' : ''} onClick={() => setAppearance({ angle: 0 })}>
                  Along length
                </button>
                <button className={cmd.app?.angle === 90 ? 'on' : ''} onClick={() => setAppearance({ angle: 90 })}>
                  Across
                </button>
              </div>
            </>
          )}
          <label className="app-scale">
            Texture size
            <input type="range" min={0.25} max={4} step={0.05} value={cmd.app?.scale ?? 1} onChange={(e) => setAppearance({ scale: Number(e.target.value) })} />
            <span>{Math.round((cmd.app?.scale ?? 1) * 100)}%</span>
          </label>
        </Section>
      )}
      <Section title="Remove">
        <button className="wide" title="Take the appearance off what is selected, so it shows its material again" onClick={removeAppearance}>
          Remove Appearance
        </button>
      </Section>
    </>
  );
}

export { addAppearancePick, cancelAppearance, okAppearance };
