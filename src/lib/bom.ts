import { flatPattern } from './sheetmetal';
// Bill of materials and the woodworker's cut list, worked out from the model.

import { instances, type GetBuilt } from './assembly';
import type { BoardBox } from './boardSize';
import { findDoc, materialFor, type AssemblyDoc, type Id, type PartDoc, type Project, type StockKind } from './doc';
import { joineryNote } from './joinery';
import { formatLength, type UnitSystem } from './units';
import { weldPieces } from './weldbuild';
import { weldCutList } from './weldment';

export interface BomRow {
  item: number;
  /** The part or sub-assembly document. */
  docId: Id;
  configId?: Id;
  name: string;
  description: string;
  qty: number;
  /** Finished size, mm: along the grain, across it, and the thickness. Missing for sub-assemblies. */
  length?: number;
  width?: number;
  thickness?: number;
  material?: string;
  stock?: StockKind;
  hardware?: boolean;
  /** Joinery cut on the part ("Tenon ×2"); its length is already in the size. */
  joinery?: string;
  /** Weldment pieces: end cut angles in degrees off square, and how many of the piece one part has. */
  angle1?: number;
  angle2?: number;
  weld?: 'member' | 'plate';
  perPart?: number;
  /** Multibody parts: this row is one body (board) of the part, not the whole part. */
  body?: boolean;
}

type Size = { length: number; width: number; thickness: number };

/**
 * Finished size from a bounding box: thickness is the smallest side, length runs along the grain (the longest side unless set).
 * A board that does not sit square to X, Y and Z comes with its own box (`board`), which is used instead so that
 * a board drawn at an angle is listed at the size of the wood, not of the space it takes up.
 */
function boxSize(box: { min: number[]; max: number[] }, part: PartDoc, board?: BoardBox): Size {
  const grain = part.grain && part.grain !== 'auto' ? 'xyz'.indexOf(part.grain) : -1;
  if (board) {
    const s = [...board.size].sort((a, b) => b - a);
    if (grain < 0) return { length: s[0], width: s[1], thickness: s[2] };
    // Grain set along X, Y or Z: the length is the board's side that runs closest to it.
    const g = [0, 1, 2].reduce((best, i) => (Math.abs(board.axes[i][grain]) > Math.abs(board.axes[best][grain]) ? i : best), 0);
    const rest = board.size.filter((_, i) => i !== g).sort((a, b) => b - a);
    return { length: board.size[g], width: rest[0], thickness: rest[1] };
  }
  const d = [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]];
  if (grain >= 0) {
    const rest = d.filter((_, i) => i !== grain).sort((a, b) => b - a);
    return { length: d[grain], width: rest[0], thickness: rest[1] };
  }
  const s = [...d].sort((a, b) => b - a);
  return { length: s[0], width: s[1], thickness: s[2] };
}

export interface BodyRow extends Size {
  /** The bodies' names ("Boss-Extrude1, Boss-Extrude2"). */
  description: string;
  qty: number;
}

/**
 * The boards of a multibody part: one line per body, bodies of the same size counted together,
 * like the cut list SolidWorks keeps for a multibody part. Empty for a part with a single body.
 */
export function bodyRows(part: PartDoc, getBuilt: GetBuilt, configId?: Id): BodyRow[] {
  if (part.hardware) return [];
  const built = getBuilt(part, configId);
  if (!built?.bodies || built.bodies.length < 2 || built.sheet || built.weld?.items.length) return [];
  const rows: (BodyRow & { names: string[] })[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
  built.bodies.forEach((b, i) => {
    const size = boxSize(b.bbox, part, b.board);
    const name = b.name ?? `Body${i + 1}`;
    const row = rows.find((r) => near(r.length, size.length) && near(r.width, size.width) && near(r.thickness, size.thickness));
    if (row) {
      row.qty += 1;
      row.names.push(name);
    } else rows.push({ ...size, qty: 1, names: [name], description: '' });
  });
  return rows.map(({ names, ...r }) => ({ ...r, description: names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ') }));
}

/** Finished size of a part: thickness is the smallest side, length runs along the grain (the longest side unless set). */
export function partSize(part: PartDoc, getBuilt: GetBuilt, configId?: Id): { length: number; width: number; thickness: number } | null {
  const built = getBuilt(part, configId);
  // Sheet metal: the blank's size (flat pattern bounding box) and the sheet thickness, like SolidWorks' sheet metal cut list.
  if (built?.sheet) {
    const fp = flatPattern(built.sheet);
    if (fp.shape) return { length: fp.size.length, width: fp.size.width, thickness: built.sheet.params.thickness };
  }
  const box = built?.bbox;
  if (!box) return null;
  // One solid body: its own box if it is drawn at an angle. (Weldments are listed piece by piece elsewhere.)
  const one = built.bodies?.length === 1 && !built.weld?.items.length ? built.bodies[0].board : undefined;
  return boxSize(box, part, one);
}

const configName = (part: PartDoc, configId?: Id): string => {
  const c = part.configs.find((x) => x.id === (configId ?? part.activeConfig));
  return c && c !== part.configs[0] ? ` (${c.name})` : '';
};

/**
 * Rows for a BOM table. 'top' lists the assembly's own components (sub-assemblies as one line);
 * 'parts' opens sub-assemblies up and lists every part. A single part gives one row.
 */
export function bomRows(project: Project, doc: AssemblyDoc | PartDoc, getBuilt: GetBuilt, mode: 'top' | 'parts' = 'parts'): BomRow[] {
  const rows = new Map<string, BomRow>();
  const addPart = (part: PartDoc, configId?: Id) => {
    // The walls of a room are not something to cut: they never go on the cut list.
    if (part.room) return;
    const cfg = configId ?? part.activeConfig;
    const key = `${part.id}:${cfg}`;
    const row = rows.get(key);
    if (row) {
      row.qty += 1;
      return;
    }
    // A weldment is listed piece by piece: each structural member and plate with its own length.
    if (rows.has(`${key}:w0`) || rows.has(`${key}:b0`)) {
      for (const [k, r] of rows) if (k.startsWith(`${key}:w`) || k.startsWith(`${key}:b`)) r.qty += r.perPart ?? 1;
      return;
    }
    // A multibody part is listed board by board: each solid body with its own size.
    const boards = bodyRows(part, getBuilt, configId);
    if (boards.length) {
      const mat = materialFor(project, part.material);
      boards.forEach((b, i) => {
        rows.set(`${key}:b${i}`, {
          item: rows.size + 1,
          docId: part.id,
          configId: cfg,
          name: part.name + configName(part, configId),
          description: b.description,
          qty: b.qty,
          perPart: b.qty,
          length: b.length,
          width: b.width,
          thickness: b.thickness,
          material: part.material,
          stock: mat.kind,
          body: true,
        });
      });
      return;
    }
    const weld = part.hardware ? undefined : getBuilt(part, configId)?.weld;
    if (weld?.items.length) {
      weldCutList(weldPieces(weld)).forEach((w, i) => {
        rows.set(`${key}:w${i}`, {
          item: rows.size + 1,
          docId: part.id,
          configId: cfg,
          name: part.name + configName(part, configId),
          description: w.description,
          qty: w.qty,
          perPart: w.qty,
          length: w.length,
          width: w.width,
          thickness: w.thickness,
          material: part.material,
          stock: 'solid',
          weld: w.kind,
          ...(w.kind === 'member' ? { angle1: w.angle1 ?? 0, angle2: w.angle2 ?? 0 } : {}),
        });
      });
      return;
    }
    const size = part.hardware ? null : partSize(part, getBuilt, configId);
    const mat = materialFor(project, part.material);
    rows.set(key, {
      item: rows.size + 1,
      docId: part.id,
      configId: cfg,
      name: part.name + configName(part, configId),
      description: part.description ?? '',
      qty: 1,
      ...(size ?? {}),
      material: part.hardware ? '' : part.material,
      stock: mat.kind,
      hardware: !!part.hardware,
      ...(joineryNote(part) ? { joinery: joineryNote(part) } : {}),
    });
  };
  if (doc.kind === 'part') addPart(doc);
  else if (mode === 'parts') for (const inst of instances(project, doc)) addPart(inst.part, inst.configId);
  else
    for (const c of doc.components) {
      if (c.suppressed) continue;
      const d = findDoc(project, c.ref);
      if (d?.kind === 'part') addPart(d, c.config);
      else if (d?.kind === 'assembly') {
        const row = rows.get(d.id);
        if (row) row.qty += 1;
        else rows.set(d.id, { item: rows.size + 1, docId: d.id, name: d.name, description: d.description ?? '', qty: 1 });
      }
    }
  return [...rows.values()];
}

export interface CutSummary {
  /** Solid wood: board feet per material. */
  boardFeet: Record<string, number>;
  /** Sheet goods: square metres per material. */
  sheetArea: Record<string, number>;
}

export function cutSummary(rows: BomRow[]): CutSummary {
  const out: CutSummary = { boardFeet: {}, sheetArea: {} };
  for (const r of rows) {
    if (r.hardware || r.length === undefined || r.width === undefined || r.thickness === undefined || !r.material) continue;
    if (r.stock === 'sheet') out.sheetArea[r.material] = (out.sheetArea[r.material] ?? 0) + (r.qty * r.length * r.width) / 1e6;
    else out.boardFeet[r.material] = (out.boardFeet[r.material] ?? 0) + (r.qty * r.length * r.width * r.thickness) / (25.4 ** 3 * 144);
  }
  return out;
}

const csvCell = (s: string | number): string => {
  const t = String(s);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

export function cutListCsv(rows: BomRow[], unit: UnitSystem): string {
  // The Joinery column only shows up when some part has joinery.
  const joinery = rows.some((r) => r.joinery);
  const head = ['Item', 'Part', 'Qty', 'Length', 'Width', 'Thickness', 'Material', 'Description', ...(joinery ? ['Joinery'] : [])];
  const f = (v?: number) => (v === undefined ? '' : formatLength(v, unit));
  const lines = rows.map((r) => [r.item, r.name, r.qty, f(r.length), f(r.width), f(r.thickness), r.hardware ? 'Hardware' : (r.material ?? ''), r.weld === 'member' ? `${r.description} (ends ${r.angle1 ?? 0}° / ${r.angle2 ?? 0}°)` : r.description, ...(joinery ? [r.joinery ?? ''] : [])]);
  return [head, ...lines].map((l) => l.map(csvCell).join(',')).join('\n');
}
