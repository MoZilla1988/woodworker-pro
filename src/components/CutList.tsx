import { buildCutList, hasAssemblies, materialTotals } from '../lib/cutlist';
import type { Project } from '../lib/model';
import { formatLength, type UnitSystem } from '../lib/units';

interface Props {
  project: Project;
  unit: UnitSystem;
}

export function CutList({ project, unit }: Props) {
  const rows = buildCutList(project);
  const totals = materialTotals(rows);
  const f = (mm: number) => formatLength(mm, unit);
  const withAsm = hasAssemblies(rows);

  return (
    <section className="cutlist">
      <h2>Cut list</h2>
      {rows.length === 0 ? (
        <p className="hint">Add boards and they will appear here, grouped when identical.</p>
      ) : (
        <>
          <table>
            <thead>
              <tr>
                <th>Qty</th>
                <th>Part</th>
                {withAsm && <th>Assembly</th>}
                <th>Material</th>
                <th>Thickness</th>
                <th>Width</th>
                <th>Length</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}>
                  <td className="num">{r.quantity}</td>
                  <td>{r.names.join(' / ')}</td>
                  {withAsm && <td>{r.assembly}</td>}
                  <td>{r.material}</td>
                  <td className="num">{f(r.thickness)}</td>
                  <td className="num">{f(r.width)}</td>
                  <td className="num">{f(r.length)}</td>
                  <td>{r.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <ul className="totals">
            {totals.map((t) => (
              <li key={t.material}>
                <strong>{t.material}:</strong> {t.pieces} {t.pieces === 1 ? 'piece' : 'pieces'}
                {t.kind === 'solid' && t.boardFeet !== undefined && (
                  <>, {t.boardFeet.toFixed(2)} board feet finished (add waste when buying)</>
                )}
                {t.kind === 'sheet' && t.sheetsByArea !== undefined && (
                  <>
                    , {t.sheetsByArea.toFixed(2)} of a 4×8 sheet by area (plan for at least{' '}
                    {Math.max(1, Math.ceil(t.sheetsByArea * 1.15))})
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
