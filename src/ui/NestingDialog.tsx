// Sheet Layout: the cut list's sheet-goods parts nested on stock sheets.

import { useMemo } from 'react';
import { exportNestingDxf, exportNestingPdf, nestRows, nestSettings, setNestSettings } from '../app/nestActions';
import { activeDoc, getState, setState, useApp } from '../app/store';
import { materialFor } from '../lib/doc';
import { formatArea, groupTitle, nestCutList, rowKey, STOCK_PRESETS, type NestedSheet, type NestGroup } from '../lib/nesting';
import { formatLength, type UnitSystem } from '../lib/units';
import { NumInput } from './LengthInput';
import './nesting.css';

const size = (a: number, b: number, unit: UnitSystem) => `${formatLength(a, unit).replace(/ mm$/, '')} x ${formatLength(b, unit)}`;

function SheetSvg({ g, sheet, color, unit, trim }: { g: NestGroup; sheet: NestedSheet; color: string; unit: UnitSystem; trim: number }) {
  const L = g.stock.length;
  const W = g.stock.width;
  const pad = L * 0.01;
  return (
    <svg className="nest-sheet" viewBox={`${-pad} ${-pad} ${L + 2 * pad} ${W + 2 * pad}`} style={{ aspectRatio: `${L + 2 * pad} / ${W + 2 * pad}` }}>
      <defs>
        <pattern id="nest-waste" width={L / 60} height={L / 60} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <line x1="0" y1="0" x2="0" y2={L / 60} stroke="#c3c9d0" strokeWidth={L / 400} />
        </pattern>
      </defs>
      <rect x={0} y={0} width={L} height={W} fill="url(#nest-waste)" stroke="#59636e" strokeWidth={L / 350} />
      {trim > 0 && <rect x={trim} y={trim} width={L - 2 * trim} height={W - 2 * trim} fill="none" stroke="#8a949e" strokeWidth={L / 700} strokeDasharray={`${L / 120} ${L / 160}`} />}
      {sheet.placements.map((p, i) => {
        const y = W - p.y - p.dy;
        const upright = p.dy > p.dx * 1.3;
        const long = upright ? p.dy : p.dx;
        const short = upright ? p.dx : p.dy;
        const label = `${p.item} ${p.name}`;
        const fs = Math.min(L / 38, short * 0.3, (long * 0.92) / (label.length * 0.55));
        const showName = fs >= L / 110;
        const fsN = Math.min(L / 38, short * 0.5, long * 0.4);
        const dims = size(p.turned ? p.dy : p.dx, p.turned ? p.dx : p.dy, unit);
        const showDims = showName && short > fs * 2.9 && dims.length * 0.5 * fs * 0.85 < long * 0.92;
        const cx = p.x + p.dx / 2;
        const cy = y + p.dy / 2;
        return (
          <g key={i} data-nest-part={p.name}>
            <title>{`${p.item}. ${p.name}: ${dims}${p.turned ? ' (turned a quarter turn)' : ''}`}</title>
            <rect x={p.x} y={y} width={p.dx} height={p.dy} fill={color} stroke="#3b444d" strokeWidth={L / 600} />
            <g transform={upright ? `rotate(-90 ${cx} ${cy})` : undefined} textAnchor="middle" fill="#1f2a35">
              {showName ? (
                <>
                  <text x={cx} y={cy + (showDims ? -fs * 0.25 : fs * 0.35)} fontSize={fs} fontWeight={600}>
                    {label}
                  </text>
                  {showDims && (
                    <text x={cx} y={cy + fs * 0.95} fontSize={fs * 0.85}>
                      {dims}
                    </text>
                  )}
                </>
              ) : (
                fsN >= L / 160 && (
                  <text x={cx} y={cy + fsN * 0.35} fontSize={fsN} fontWeight={600}>
                    {p.item}
                  </text>
                )
              )}
            </g>
          </g>
        );
      })}
    </svg>
  );
}

function GroupBlock({ g, unit }: { g: NestGroup; unit: UnitSystem }) {
  const project = getState().project;
  const settings = nestSettings();
  const color = materialFor(project, g.material).color;
  const setStock = (length: number, width: number) => setNestSettings({ stock: { ...settings.stock, [g.key]: { length, width } } });
  const preset = STOCK_PRESETS.findIndex((p) => Math.abs(p.size.length - g.stock.length) < 0.5 && Math.abs(p.size.width - g.stock.width) < 0.5);
  const bought = g.sheets.length * g.stock.length * g.stock.width;
  return (
    <section className="nest-group" data-nest-group={g.material}>
      <h4>{groupTitle(g, unit)}</h4>
      <div className="nest-stock">
        <label>
          Sheet size{' '}
          <select
            aria-label={`Sheet size for ${g.material}`}
            value={preset}
            onChange={(e) => {
              const p = STOCK_PRESETS[Number(e.target.value)];
              if (p) setStock(p.size.length, p.size.width);
            }}
          >
            {STOCK_PRESETS.map((p, i) => (
              <option key={p.label} value={i}>
                {p.label}
              </option>
            ))}
            {preset < 0 && <option value={-1}>Custom</option>}
          </select>
        </label>
        <NumInput label="Length (with the grain)" value={g.stock.length} unit={unit} min={50} onChange={(v) => setStock(v, g.stock.width)} />
        <NumInput label="Width" value={g.stock.width} unit={unit} min={50} onChange={(v) => setStock(g.stock.length, v)} />
      </div>
      {g.sheets.length > 0 && (
        <p className="nest-result">
          <b>
            {g.sheets.length} sheet{g.sheets.length === 1 ? '' : 's'} needed
          </b>{' '}
          for {g.partCount} part{g.partCount === 1 ? '' : 's'}. Parts use {formatArea(g.partArea, unit)} of {formatArea(bought, unit)}: <b>{Math.round(g.yield * 100)}% used</b>, {Math.round((1 - g.yield) * 100)}% waste and offcuts.
        </p>
      )}
      {g.tooBig.map((p) => (
        <p key={p.key} className="nest-warn">
          {p.name} ({size(p.length, p.width, unit)}, {p.qty} needed) does not fit on this sheet{settings.keepGrain && !settings.free[p.key] && p.width <= g.stock.length && p.length <= g.stock.width ? ' with its grain along the sheet. Tick "May turn" for it below, or pick a bigger sheet.' : '. Pick a bigger sheet size.'}
        </p>
      ))}
      <div className="nest-sheets">
        {g.sheets.map((sheet, i) => {
          const off = sheet.offcuts[0];
          return (
            <figure key={i}>
              <SheetSvg g={g} sheet={sheet} color={color} unit={unit} trim={settings.trim} />
              <figcaption>
                Sheet {i + 1}: {Math.round((sheet.used / (g.stock.length * g.stock.width)) * 100)}% used{off ? `, biggest offcut ${size(off.dx, off.dy, unit)}` : ''}
              </figcaption>
            </figure>
          );
        })}
      </div>
    </section>
  );
}

export function NestingDialog() {
  const project = useApp((s) => s.project);
  const unit = useApp((s) => s.unit);
  useApp((s) => s.tick);
  const doc = activeDoc();
  const settings = nestSettings();
  const close = () => setState({ dialog: null });
  const rows = useMemo(() => nestRows(), [project, doc?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const groups = useMemo(() => nestCutList(rows, settings), [rows, project.nesting]); // eslint-disable-line react-hooks/exhaustive-deps
  const sheetRows = rows.filter((r) => !r.hardware && r.stock === 'sheet' && r.length !== undefined);
  const solid = rows.filter((r) => !r.hardware && r.stock !== 'sheet').reduce((n, r) => n + r.qty, 0);
  const total = groups.reduce((n, g) => n + g.sheets.length, 0);
  return (
    <div className="modal-back" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal nest" role="dialog" aria-label="Sheet Layout">
        <div className="modal-head">
          <span>Sheet Layout{doc ? `: ${doc.name}` : ''}</span>
          <button aria-label="Close" onClick={close}>
            ×
          </button>
        </div>
        <div className="modal-body">
          {!doc || doc.kind === 'drawing' ? (
            <p>Open a part or an assembly to lay its parts out on sheets.</p>
          ) : !sheetRows.length ? (
            <p>
              Nothing here is made from sheet goods yet. Give parts a sheet material such as 3/4" Plywood (right-click Material in the design tree), or mark a material as a sheet material in Tools, Materials.
            </p>
          ) : (
            <>
              <p className="hint">
                Every sheet-goods part in the cut list, laid out on full sheets. The grain runs along the length of each sheet (left to right), and each part&apos;s length follows it. Every cut goes straight across, so the layout works on a table saw or track saw as well as a CNC.
              </p>
              <div className="nest-settings">
                <NumInput label="Saw kerf (blade width)" value={settings.kerf} unit={unit} min={0} onChange={(v) => setNestSettings({ kerf: v })} />
                <NumInput label="Trim off each sheet edge" value={settings.trim} unit={unit} min={0} onChange={(v) => setNestSettings({ trim: v })} />
                <label className="check" title="Off lets any part turn a quarter turn if that saves material (fine for MDF or painted work)">
                  <input type="checkbox" checked={settings.keepGrain} onChange={(e) => setNestSettings({ keepGrain: e.target.checked })} /> Keep grain direction
                </label>
                <span className="nest-total">
                  {total} sheet{total === 1 ? '' : 's'} to buy
                </span>
              </div>
              {groups.map((g) => (
                <GroupBlock key={g.key} g={g} unit={unit} />
              ))}
              <h4>Parts</h4>
              <table className="grid">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Part</th>
                    <th>Qty</th>
                    <th>Length (grain)</th>
                    <th>Width</th>
                    <th>Material</th>
                    <th title="Let this part turn a quarter turn even when the grain is kept, e.g. a hidden cleat or a painted part">May turn</th>
                  </tr>
                </thead>
                <tbody>
                  {sheetRows.map((r) => (
                    <tr key={rowKey(r)}>
                      <td>{r.item}</td>
                      <td>{r.body && r.description ? `${r.name}: ${r.description}` : r.name}</td>
                      <td>{r.qty}</td>
                      <td>{formatLength(r.length ?? 0, unit)}</td>
                      <td>{formatLength(r.width ?? 0, unit)}</td>
                      <td>{r.material}</td>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`${r.name} may turn`}
                          disabled={!settings.keepGrain}
                          checked={!settings.keepGrain || !!settings.free[rowKey(r)]}
                          onChange={(e) => setNestSettings({ free: { ...settings.free, [rowKey(r)]: e.target.checked } })}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {solid > 0 && <p className="hint">{solid} solid-wood part{solid === 1 ? ' is' : 's are'} not shown here: sheet layout is for plywood and other sheet goods. The Cut List gives board feet for solid wood.</p>}
              <div className="modal-actions">
                <button onClick={() => setState({ dialog: 'cutList' })}>Cut List…</button>
                <button title="A printable page per sheet, with the parts listed" onClick={exportNestingPdf}>
                  Export PDF
                </button>
                <button title="All sheets at full size, for a CNC router or another CAD program" onClick={exportNestingDxf}>
                  Export DXF
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
