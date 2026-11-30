import { MM_PER_INCH, formatLength, type UnitSystem } from './units';
import { assemblyPath } from './assembly';
import { materialFor, type Board, type Project, type StockKind } from './model';
import { cutSummary } from './faces';

export interface CutListRow {
  material: string;
  kind: StockKind;
  quantity: number;
  thickness: number;
  width: number;
  length: number;
  names: string[];
  /** Holes, pockets and cutouts, e.g. "2 holes, 1 pocket". */
  notes: string;
  /** The assembly the parts belong to, or '' for loose parts. */
  assembly: string;
}

export interface MaterialTotal {
  material: string;
  kind: StockKind;
  pieces: number;
  /** Solid wood only: board feet of the finished parts (no waste allowance). */
  boardFeet?: number;
  /** Sheet goods only: area of parts divided by one 4x8 sheet. */
  sheetsByArea?: number;
}

// A standard 4' x 8' sheet, in mm^2.
const SHEET_AREA_MM2 = 48 * MM_PER_INCH * 96 * MM_PER_INCH;

// Parts that match to the nearest 0.1 mm count as identical.
const key = (n: number) => Math.round(n * 10);

/** Cuts as a comparable signature, so parts with different holes stay apart. */
function cutKey(b: Board): string {
  const sig = (b.cuts ?? []).map((c) => {
    const s = c.shape;
    const dims =
      s.kind === 'rect'
        ? [s.u, s.v, s.w, s.h, s.r ?? 0]
        : s.kind === 'circle'
          ? [s.u, s.v, s.d]
          : s.points.flatMap((p) => [p.u, p.v, (p.bulge ?? 0) * 1000]);
    const depth = c.depth === null ? 'thru' : key(c.depth);
    const r = c.repeat ? [c.repeat.countU, key(c.repeat.stepU), c.repeat.countV, key(c.repeat.stepV)] : [];
    return [c.face.axis, c.face.side, depth, s.kind, ...dims.map(key), ...r].join(',');
  });
  const shape = b.profile
    ? `P${b.profile.axis}:` + b.profile.points.map((p) => [p.u, p.v, (p.bulge ?? 0) * 1000].map(key).join(',')).join('/')
    : '';
  return shape + '|' + sig.sort().join(';');
}

/**
 * Group identical parts (same material, thickness, width and length) and sort
 * by material, then thickness, then largest part first.
 */
export function buildCutList(project: Project): CutListRow[] {
  const rows = new Map<string, CutListRow>();
  const assemblyName = (b: Board) => (b.assemblyId ? assemblyPath(project, b.assemblyId) : '');
  for (const b of project.boards) {
    const k = [b.material, key(b.thickness), key(b.width), key(b.length), cutKey(b), assemblyName(b)].join('|');
    const row = rows.get(k);
    if (row) {
      row.quantity += 1;
      if (!row.names.includes(b.name)) row.names.push(b.name);
    } else {
      rows.set(k, {
        material: b.material,
        kind: materialFor(project, b.material).kind,
        quantity: 1,
        thickness: b.thickness,
        width: b.width,
        length: b.length,
        names: [b.name],
        notes: cutSummary(b),
        assembly: assemblyName(b),
      });
    }
  }
  return [...rows.values()].sort(
    (a, b) =>
      a.material.localeCompare(b.material) ||
      b.thickness - a.thickness ||
      b.length * b.width - a.length * a.width,
  );
}

export function materialTotals(rows: CutListRow[]): MaterialTotal[] {
  const totals = new Map<string, MaterialTotal>();
  for (const r of rows) {
    const t = totals.get(r.material) ?? { material: r.material, kind: r.kind, pieces: 0 };
    t.pieces += r.quantity;
    if (r.kind === 'solid') {
      const bf = (r.thickness * r.width * r.length) / MM_PER_INCH ** 3 / 144;
      t.boardFeet = (t.boardFeet ?? 0) + bf * r.quantity;
    } else {
      t.sheetsByArea = (t.sheetsByArea ?? 0) + (r.width * r.length * r.quantity) / SHEET_AREA_MM2;
    }
    totals.set(r.material, t);
  }
  return [...totals.values()];
}

/** Whether any part is in an assembly, so the list needs an Assembly column. */
export function hasAssemblies(rows: CutListRow[]): boolean {
  return rows.some((r) => r.assembly);
}

export function cutListCsv(rows: CutListRow[], unit: UnitSystem): string {
  const withAsm = hasAssemblies(rows);
  const header = ['Qty', 'Part', ...(withAsm ? ['Assembly'] : []), 'Material', 'Thickness', 'Width', 'Length', 'Notes'];
  const lines = rows.map((r) =>
    [
      String(r.quantity),
      r.names.join(' / '),
      ...(withAsm ? [r.assembly] : []),
      r.material,
      formatLength(r.thickness, unit),
      formatLength(r.width, unit),
      formatLength(r.length, unit),
      r.notes,
    ]
      .map(csvCell)
      .join(','),
  );
  return [header.join(','), ...lines].join('\r\n') + '\r\n';
}

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
