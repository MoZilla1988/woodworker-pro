// Settings for the sketch tools that have a PropertyManager in SolidWorks:
// Polygon (number of sides, inscribed or circumscribed circle), Sketch Fillet
// (radius) and Sketch Chamfer (distance).

import { getState, setState, useApp } from '../app/store';
import type { UnitSystem } from '../lib/units';
import { NumInput } from './LengthInput';
import { Section } from './PropertyManager';

export function SketchToolOptions({ unit }: { unit: UnitSystem }) {
  const session = useApp((s) => s.sketch);
  if (!session) return null;
  const o = session.opts ?? {};
  const set = (patch: NonNullable<typeof session.opts>) => {
    const s = getState().sketch;
    if (s) setState({ sketch: { ...s, opts: { ...s.opts, ...patch } } });
  };
  switch (session.tool) {
    case 'polygon':
      return (
        <Section title="Polygon Parameters">
          <NumInput label="Number of Sides" kind="count" value={o.sides ?? 6} min={3} onChange={(v) => set({ sides: Math.min(40, Math.max(3, v)) })} />
          <label className="check">
            <input type="radio" name="polygon-circle" checked={!o.circumscribed} onChange={() => set({ circumscribed: false })} /> Inscribed circle
          </label>
          <label className="check">
            <input type="radio" name="polygon-circle" checked={!!o.circumscribed} onChange={() => set({ circumscribed: true })} /> Circumscribed circle
          </label>
          <div className="pm-note">Click the centre, then a corner. Dimension the construction circle to size the polygon.</div>
        </Section>
      );
    case 'sketchFillet':
      return (
        <Section title="Fillet Parameters">
          <NumInput label="Fillet Radius" value={o.radius ?? 10} unit={unit} min={0.01} onChange={(v) => set({ radius: v })} />
          <div className="pm-note">Click each corner to round. Sizes measured to the corner keep working: the sharp corner stays as a point.</div>
        </Section>
      );
    case 'sketchChamfer':
      return (
        <Section title="Chamfer Parameters">
          <NumInput label="Distance" value={o.chamfer ?? 10} unit={unit} min={0.01} onChange={(v) => set({ chamfer: v })} />
          <div className="pm-note">Click each corner to cut off. Both sides are cut back by the same distance.</div>
        </Section>
      );
    default:
      return null;
  }
}
