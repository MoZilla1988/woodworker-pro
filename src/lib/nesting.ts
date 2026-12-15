// Sheet nesting: lays the cut list's sheet-goods parts out on stock sheets
// (plywood, MDF ...), keeping the grain direction and leaving room for the
// saw blade between parts. Every cut runs edge to edge of the piece it is
// made in (a "guillotine" layout), so the sheets can be broken down on a
// table saw or track saw as well as on a CNC. All lengths are mm.
//
// A sheet's grain runs along its length, which is drawn along X. A part's
// length is along its grain, so with the grain kept a part always lies with
// its length along X.

import type { BomRow } from './bom';
import type { Group, Prim } from './drawing';
import { textWidth, toDxf, type PdfPage } from './export2d';
import { formatLength, type UnitSystem } from './units';

export interface StockSize {
  /** Along the grain. */
  length: number;
  width: number;
}

export interface NestSettings {
  /** Width of the saw cut, left between neighbouring parts. */
  kerf: number;
  /** Trimmed off every edge of a new sheet before parts are laid out. */
  trim: number;
  /** Keep every part's length along the sheet's grain. Off lets parts turn a quarter turn to save material. */
  keepGrain: boolean;
  /** Sheet size per material group (see groupKey); groups not listed use defaultStock. */
  stock: Record<string, StockSize>;
  /** Parts (BomRow key) that may turn even when the grain is kept, e.g. a hidden cleat. */
  free: Record<string, boolean>;
}

export const DEFAULT_NEST: NestSettings = { kerf: 3.175, trim: 0, keepGrain: true, stock: {}, free: {} };

const FT = 304.8;

export const STOCK_PRESETS: { label: string; size: StockSize }[] = [
  { label: '4 x 8 ft', size: { length: 8 * FT, width: 4 * FT } },
  { label: '5 x 5 ft (Baltic birch)', size: { length: 5 * FT, width: 5 * FT } },
  { label: '4 x 4 ft (half sheet)', size: { length: 4 * FT, width: 4 * FT } },
  { label: '2 x 4 ft (quarter sheet)', size: { length: 4 * FT, width: 2 * FT } },
  { label: '4 x 10 ft', size: { length: 10 * FT, width: 4 * FT } },
  { label: '1220 x 2440 mm', size: { length: 2440, width: 1220 } },
  { label: '1250 x 2500 mm', size: { length: 2500, width: 1250 } },
  { label: '1525 x 1525 mm', size: { length: 1525, width: 1525 } },
  { label: '2070 x 2800 mm', size: { length: 2800, width: 2070 } },
];

/** 4 x 8 ft unless the material is Baltic birch (5 x 5 ft). */
export const defaultStock = (material: string): StockSize => (/baltic/i.test(material) ? STOCK_PRESETS[1].size : STOCK_PRESETS[0].size);

export interface NestPart {
  /** Stable id of the cut list row (part document and configuration). */
  key: string;
  item: number;
  name: string;
  length: number;
  width: number;
  qty: number;
}

export interface Placement {
  key: string;
  item: number;
  name: string;
  /** Lower-left corner on the sheet, measured from the sheet's lower-left corner. */
  x: number;
  y: number;
  /** Size as it lies on the sheet: dx along the sheet's length (grain), dy across. */
  dx: number;
  dy: number;
  /** Turned a quarter turn: the part's length runs across the sheet. */
  turned: boolean;
}

export interface Rect {
  x: number;
  y: number;
  dx: number;
  dy: number;
}

export interface NestedSheet {
  placements: Placement[];
  /** Left-over rectangles, biggest first. */
  offcuts: Rect[];
  /** Area covered by parts, mm². */
  used: number;
}

export interface NestGroup {
  key: string;
  material: string;
  thickness: number;
  stock: StockSize;
  sheets: NestedSheet[];
  /** Parts that do not fit on a sheet at all (one entry per row, with how many). */
  tooBig: NestPart[];
  partCount: number;
  partArea: number;
  /** Share of the bought sheets that ends up as parts, 0..1. */
  yield: number;
}

export const groupKey = (material: string, thickness: number): string => `${material}|${Math.round(thickness * 10) / 10}`;

/** One key per cut list row; the boards of a multibody part each get their own. */
export const rowKey = (r: Pick<BomRow, 'docId' | 'configId'> & Partial<Pick<BomRow, 'body' | 'length' | 'width'>>): string =>
  `${r.docId}:${r.configId ?? ''}${r.body ? `:${Math.round((r.length ?? 0) * 100)}x${Math.round((r.width ?? 0) * 100)}` : ''}`;

const EPS = 1e-6;

type Split = 'shortLeft' | 'longLeft' | 'alongGrain' | 'acrossGrain';
type Fit = 'area' | 'shortSide';

interface Piece {
  part: NestPart;
  dx: number;
  dy: number;
  canTurn: boolean;
}

interface Bin {
  free: Rect[];
  placed: Placement[];
}

/** One run of the packer with a fixed order and rule set. Sizes here include one kerf on the right and top of every piece. */
function pack(pieces: Piece[], W: number, H: number, kerf: number, fit: Fit, split: Split): Bin[] {
  const bins: Bin[] = [];
  for (const pc of pieces) {
    let best: { bin: Bin; i: number; turned: boolean; score: number } | null = null;
    const consider = (bin: Bin, bi: number) => {
      bin.free.forEach((f, i) => {
        for (const turned of pc.canTurn ? [false, true] : [false]) {
          const dx = (turned ? pc.dy : pc.dx) + kerf;
          const dy = (turned ? pc.dx : pc.dy) + kerf;
          if (dx > f.dx + EPS || dy > f.dy + EPS) continue;
          const fitScore = fit === 'area' ? f.dx * f.dy - dx * dy : Math.min(f.dx - dx, f.dy - dy);
          // Earlier sheets first, so later sheets only open when they are needed.
          const score = bi * 1e12 + fitScore;
          if (!best || score < best.score - EPS) best = { bin, i, turned, score };
        }
      });
    };
    bins.forEach(consider);
    if (!best) {
      const bin: Bin = { free: [{ x: 0, y: 0, dx: W + kerf, dy: H + kerf }], placed: [] };
      bins.push(bin);
      consider(bin, bins.length - 1);
    }
    if (!best) continue; // does not fit an empty sheet; filtered out before packing, so this cannot happen
    const b = best as { bin: Bin; i: number; turned: boolean };
    const f = b.bin.free[b.i];
    const dx = b.turned ? pc.dy : pc.dx;
    const dy = b.turned ? pc.dx : pc.dy;
    b.bin.placed.push({ key: pc.part.key, item: pc.part.item, name: pc.part.name, x: f.x, y: f.y, dx, dy, turned: b.turned });
    const ux = dx + kerf;
    const uy = dy + kerf;
    const rx = f.dx - ux;
    const ry = f.dy - uy;
    // Split what is left of the free rectangle with one straight cut: either along the grain (a rip, full length) or across it.
    let rip: boolean;
    if (split === 'alongGrain') rip = true;
    else if (split === 'acrossGrain') rip = false;
    else if (split === 'shortLeft') rip = rx > ry;
    else rip = rx <= ry;
    const rest: Rect[] = rip
      ? [
          { x: f.x + ux, y: f.y, dx: rx, dy: uy },
          { x: f.x, y: f.y + uy, dx: f.dx, dy: ry },
        ]
      : [
          { x: f.x + ux, y: f.y, dx: rx, dy: f.dy },
          { x: f.x, y: f.y + uy, dx: ux, dy: ry },
        ];
    b.bin.free.splice(b.i, 1, ...rest.filter((r) => r.dx > kerf + EPS && r.dy > kerf + EPS));
  }
  return bins;
}

const ORDERS: ((a: Piece, b: Piece) => number)[] = [
  (a, b) => b.dx * b.dy - a.dx * a.dy,
  (a, b) => Math.max(b.dx, b.dy) - Math.max(a.dx, a.dy) || b.dx * b.dy - a.dx * a.dy,
  (a, b) => b.dy - a.dy || b.dx - a.dx,
  (a, b) => b.dx - a.dx || b.dy - a.dy,
];
const FITS: Fit[] = ['area', 'shortSide'];
const SPLITS: Split[] = ['shortLeft', 'longLeft', 'alongGrain', 'acrossGrain'];

/** Lay one group of parts out on sheets of one size. */
export function nestParts(parts: NestPart[], stock: StockSize, opts: { kerf: number; trim: number; keepGrain: boolean; free?: Record<string, boolean> }): { sheets: NestedSheet[]; tooBig: NestPart[] } {
  const kerf = Math.max(0, opts.kerf);
  const trim = Math.max(0, opts.trim);
  const W = stock.length - 2 * trim;
  const H = stock.width - 2 * trim;
  const tooBig: NestPart[] = [];
  const pieces: Piece[] = [];
  for (const p of parts) {
    if (!(p.length > 0 && p.width > 0 && p.qty > 0)) continue;
    const may = !opts.keepGrain || !!opts.free?.[p.key];
    const straight = p.length <= W + EPS && p.width <= H + EPS;
    const turned = may && p.width <= W + EPS && p.length <= H + EPS;
    if (!straight && !turned) {
      tooBig.push(p);
      continue;
    }
    for (let i = 0; i < p.qty; i++) pieces.push({ part: p, dx: p.length, dy: p.width, canTurn: may });
  }
  if (!pieces.length || W <= 0 || H <= 0) return { sheets: [], tooBig: W <= 0 || H <= 0 ? parts.filter((p) => p.qty > 0) : tooBig };

  let best: Bin[] | null = null;
  let bestScore = Infinity;
  for (const order of ORDERS) {
    const sorted = [...pieces].sort(order);
    for (const fit of FITS)
      for (const split of SPLITS) {
        const bins = pack(sorted, W, H, kerf, fit, split);
        // Fewest sheets wins; then the layout that leaves the biggest single offcut on the last sheet.
        const last = bins[bins.length - 1];
        const offcut = Math.max(0, ...last.free.map((r) => Math.max(0, r.dx - kerf) * Math.max(0, r.dy - kerf)));
        const score = bins.length - offcut / ((W + kerf) * (H + kerf) + 1);
        if (score < bestScore - 1e-9) {
          bestScore = score;
          best = bins;
        }
      }
  }
  const sheets = (best ?? []).map((b): NestedSheet => {
    const placements = b.placed.map((p) => ({ ...p, x: p.x + trim, y: p.y + trim }));
    const offcuts = b.free
      // A free rectangle that reaches the sheet's edge does not need the spare kerf on that side, but keeping it simple (and safe) costs at most one blade width.
      .map((r) => ({ x: r.x + trim, y: r.y + trim, dx: Math.min(r.dx, W - r.x), dy: Math.min(r.dy, H - r.y) }))
      .filter((r) => r.dx > 1 && r.dy > 1)
      .sort((a, c) => c.dx * c.dy - a.dx * a.dy);
    return { placements, offcuts, used: placements.reduce((s, p) => s + p.dx * p.dy, 0) };
  });
  return { sheets, tooBig };
}

/** The sheet-goods rows of a cut list, grouped by material and thickness, each group nested on its own sheets. */
export function nestCutList(rows: BomRow[], settings: NestSettings): NestGroup[] {
  const groups = new Map<string, { material: string; thickness: number; parts: NestPart[] }>();
  for (const r of rows) {
    if (r.hardware || r.stock !== 'sheet' || !r.material || r.length === undefined || r.width === undefined || r.thickness === undefined) continue;
    const key = groupKey(r.material, r.thickness);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { material: r.material, thickness: Math.round(r.thickness * 10) / 10, parts: [] }));
    g.parts.push({ key: rowKey(r), item: r.item, name: r.body && r.description ? `${r.name}: ${r.description}` : r.name, length: r.length, width: r.width, qty: r.qty });
  }
  return [...groups.entries()]
    .sort(([, a], [, b]) => a.material.localeCompare(b.material) || b.thickness - a.thickness)
    .map(([key, g]): NestGroup => {
      const stock = settings.stock[key] ?? defaultStock(g.material);
      const { sheets, tooBig } = nestParts(g.parts, stock, settings);
      const used = sheets.reduce((s, sh) => s + sh.used, 0);
      const bought = sheets.length * stock.length * stock.width;
      return {
        key,
        material: g.material,
        thickness: g.thickness,
        stock,
        sheets,
        tooBig,
        partCount: sheets.reduce((s, sh) => s + sh.placements.length, 0),
        partArea: used,
        yield: bought > 0 ? used / bought : 0,
      };
    });
}

/** Square feet or square metres. */
export function formatArea(mm2: number, unit: UnitSystem): string {
  return unit === 'in' ? `${(mm2 / 92903.04).toFixed(1)} sq ft` : `${(mm2 / 1e6).toFixed(2)} m²`;
}

const sizeText = (a: number, b: number, unit: UnitSystem): string => `${formatLength(a, unit).replace(/ mm$/, '')} x ${formatLength(b, unit)}`;

export const groupTitle = (g: NestGroup, unit: UnitSystem): string => `${g.material}, ${formatLength(g.thickness, unit)} thick`;

// ---------------------------------------------------------------- PDF

const THIN = 0.18;
const THICK = 0.4;

/** Text shrunk (down to `min`) until it fits `room`; null when it cannot fit. */
function fitText(text: string, size: number, room: number, min: number): number | null {
  const w = textWidth(text, 1);
  const s = Math.min(size, room / w);
  return s >= min ? s : null;
}

/** One sheet drawn at a scale inside a box whose lower-left corner is (ox, oy). Y runs up, as on paper. */
export function sheetPrims(g: NestGroup, sheet: NestedSheet, ox: number, oy: number, scale: number, unit: UnitSystem, trim: number): Prim[] {
  const out: Prim[] = [];
  const L = g.stock.length * scale;
  const Wd = g.stock.width * scale;
  out.push({ t: 'line', pts: [ox, oy, ox + L, oy, ox + L, oy + Wd, ox, oy + Wd, ox, oy], w: THICK });
  if (trim > 0) {
    const t = trim * scale;
    out.push({ t: 'line', pts: [ox + t, oy + t, ox + L - t, oy + t, ox + L - t, oy + Wd - t, ox + t, oy + Wd - t, ox + t, oy + t], w: THIN, dash: [1.5, 1] });
  }
  // Offcuts big enough to keep are outlined with dashes and given their size.
  for (const r of sheet.offcuts) {
    if (Math.min(r.dx, r.dy) < 100) continue;
    const x0 = ox + r.x * scale;
    const y0 = oy + r.y * scale;
    const w = r.dx * scale;
    const h = r.dy * scale;
    out.push({ t: 'line', pts: [x0 + 0.6, y0 + 0.6, x0 + w - 0.6, y0 + 0.6, x0 + w - 0.6, y0 + h - 0.6, x0 + 0.6, y0 + h - 0.6, x0 + 0.6, y0 + 0.6], w: 0.1, dash: [0.8, 1.2] });
    const text = `offcut ${sizeText(r.dx, r.dy, unit)}`;
    const s = fitText(text, 2.4, Math.max(w, h) - 3, 1.4);
    if (s !== null && Math.min(w, h) > s * 1.6) out.push(h > w * 1.3 ? { t: 'text', x: x0 + w / 2 + s * 0.35, y: y0 + h / 2, text, size: s, anchor: 'middle', rot: 90 } : { t: 'text', x: x0 + w / 2, y: y0 + h / 2 - s * 0.35, text, size: s, anchor: 'middle' });
  }
  for (const p of sheet.placements) {
    const x = ox + p.x * scale;
    const y = oy + p.y * scale;
    const w = p.dx * scale;
    const h = p.dy * scale;
    out.push({ t: 'line', pts: [x, y, x + w, y, x + w, y + h, x, y + h, x, y], w: 0.3 });
    const partL = p.turned ? p.dy : p.dx;
    const partW = p.turned ? p.dx : p.dy;
    const label = `${p.item}  ${p.name}`;
    const size = sizeText(partL, partW, unit);
    // Write along the longer side of the part.
    const upright = h > w * 1.3;
    const room = (upright ? h : w) - 2;
    const depth = upright ? w : h;
    const s1 = fitText(label, Math.min(3.2, depth * 0.3), room, 1.3) ?? fitText(String(p.item), Math.min(3.2, depth * 0.5), room, 1);
    if (s1 === null) continue;
    const text1 = fitText(label, Math.min(3.2, depth * 0.3), room, 1.3) !== null ? label : String(p.item);
    const s2 = depth > s1 * 3 ? fitText(size, s1 * 0.85, room, 1.2) : null;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const put = (text: string, s: number, off: number, bold?: boolean) => out.push(upright ? { t: 'text', x: cx - off + s * 0.35, y: cy, text, size: s, anchor: 'middle', rot: 90, bold } : { t: 'text', x: cx, y: cy + off - s * 0.35, text, size: s, anchor: 'middle', bold });
    if (s2 !== null) {
      put(text1, s1, s1 * 0.7, true);
      put(size, s2, -s2 * 0.8);
    } else put(text1, s1, 0, true);
  }
  // Grain arrow under the sheet.
  const ay = oy - 4;
  out.push({ t: 'line', pts: [ox, ay, ox + 22, ay], w: THIN }, { t: 'line', pts: [ox + 19.5, ay + 1.2, ox + 22, ay, ox + 19.5, ay - 1.2], w: THIN }, { t: 'line', pts: [ox + 2.5, ay + 1.2, ox, ay, ox + 2.5, ay - 1.2], w: THIN }, { t: 'text', x: ox + 24, y: ay - 0.9, text: 'grain', size: 2.6 });
  return out;
}

export interface NestDocInfo {
  project: string;
  model: string;
  unit: UnitSystem;
  settings: NestSettings;
}

const pct = (v: number): string => `${Math.round(v * 100)}%`;

/** A printable set: a summary page, then one page per sheet with its parts listed. */
export function nestingPdfPages(groups: NestGroup[], info: NestDocInfo): PdfPage[] {
  const { unit } = info;
  const page: [number, number] = unit === 'in' ? [279.4, 215.9] : [297, 210];
  const M = 12;
  const [PW, PH] = page;
  const pages: PdfPage[] = [];
  const fl = (v: number) => formatLength(v, unit);
  const head = (title: string, sub: string): Prim[] => [
    { t: 'text', x: M, y: PH - M - 5, text: title, size: 5, bold: true },
    { t: 'text', x: M, y: PH - M - 10.5, text: sub, size: 3 },
    { t: 'text', x: PW - M, y: PH - M - 5, text: `${info.project} - ${info.model}`, size: 3, anchor: 'end' },
    { t: 'line', pts: [M, PH - M - 13, PW - M, PH - M - 13], w: THIN },
  ];
  const rules = `Saw kerf ${fl(info.settings.kerf)}${info.settings.trim > 0 ? `, edge trim ${fl(info.settings.trim)}` : ''}, ${info.settings.keepGrain ? 'grain direction kept' : 'parts may turn (grain ignored)'}`;

  // Summary
  const sum: Prim[] = head('Sheet layout: what to buy', rules);
  const cols = [M, M + 82, M + 112, M + 162, M + 184, M + 206, M + 232];
  const heads = ['Material', 'Thickness', 'Sheet size', 'Sheets', 'Parts', 'Used', 'Waste'];
  let y = PH - M - 22;
  heads.forEach((h, i) => sum.push({ t: 'text', x: cols[i], y, text: h, size: 3, bold: true }));
  sum.push({ t: 'line', pts: [M, y - 2, PW - M, y - 2], w: THIN });
  for (const g of groups) {
    y -= 7;
    const cells = [g.material, fl(g.thickness), sizeText(g.stock.width, g.stock.length, unit), String(g.sheets.length), String(g.partCount), pct(g.yield), g.sheets.length ? pct(1 - g.yield) : ''];
    cells.forEach((c, i) => sum.push({ t: 'text', x: cols[i], y, text: c, size: 3 }));
    for (const p of g.tooBig) {
      y -= 5;
      sum.push({ t: 'text', x: cols[0] + 4, y, text: `Does not fit on this sheet: ${p.name} (${sizeText(p.length, p.width, unit)}), ${p.qty} needed`, size: 2.6 });
    }
  }
  pages.push({ size: page, groups: [{ prims: sum }] });

  for (const g of groups)
    g.sheets.forEach((sheet, si) => {
      const prims = head(`${groupTitle(g, unit)}: sheet ${si + 1} of ${g.sheets.length}`, `Sheet ${sizeText(g.stock.width, g.stock.length, unit)}. ${rules}. This sheet: ${pct(sheet.used / (g.stock.length * g.stock.width))} used.`);
      // Parts on this sheet, counted.
      const counts = new Map<string, { p: Placement; n: number }>();
      for (const p of sheet.placements) {
        const c = counts.get(p.key);
        if (c) c.n += 1;
        else counts.set(p.key, { p, n: 1 });
      }
      const list = [...counts.values()].sort((a, b) => a.p.item - b.p.item);
      const perCol = Math.max(1, Math.ceil(list.length / 3));
      const listH = Math.min(perCol, 14) * 4.2 + 8;
      const top = PH - M - 18;
      const availH = top - M - listH - 8;
      const availW = PW - 2 * M;
      const scale = Math.min(availW / g.stock.length, availH / g.stock.width);
      const oy = top - g.stock.width * scale;
      prims.push(...sheetPrims(g, sheet, M, oy, scale, unit, info.settings.trim));
      // Overall sizes.
      prims.push({ t: 'text', x: M + (g.stock.length * scale) / 2, y: oy - 4.9, text: fl(g.stock.length), size: 2.8, anchor: 'middle' });
      prims.push({ t: 'text', x: M + g.stock.length * scale + 3.5, y: oy + (g.stock.width * scale) / 2, text: fl(g.stock.width), size: 2.8, anchor: 'middle', rot: 90 });
      let ly = oy - 12;
      prims.push({ t: 'text', x: M, y: ly, text: 'Parts on this sheet (length x width, length runs with the grain)', size: 2.8, bold: true });
      ly -= 4.6;
      const colW = availW / 3;
      list.slice(0, 42).forEach((c, i) => {
        const col = Math.floor(i / Math.min(perCol, 14));
        const row = i % Math.min(perCol, 14);
        if (col > 2) return;
        const partL = c.p.turned ? c.p.dy : c.p.dx;
        const partW = c.p.turned ? c.p.dx : c.p.dy;
        let text = `${c.p.item}  ${c.p.name}  -  ${sizeText(partL, partW, unit)}  -  ${c.n} off${c.p.turned ? ' (turned)' : ''}`;
        while (textWidth(text, 2.6) > colW - 3 && text.length > 12) text = `${text.slice(0, -2)}…`;
        prims.push({ t: 'text', x: M + col * colW, y: ly - row * 4.2, text, size: 2.6 });
      });
      pages.push({ size: page, groups: [{ prims }] });
    });
  return pages;
}

// ---------------------------------------------------------------- DXF

/** True outlines of parts as they lie with length along X: polylines in part-flat mm inside [0,length] x [0,width]. */
export type Outlines = Record<string, { lines: number[][]; circles: { c: [number, number]; r: number }[] }>;

/**
 * All sheets at full size (mm), side by side, for a CNC router or to open in any CAD program.
 * Layers: SHEET (sheet edges), CUT (part edges), LABELS_TEXT (names), OFFCUT (left-over rectangles).
 * Parts with a true outline (not a plain rectangle) are drawn with it on CUT and their bounding box on BOUNDS.
 */
export function nestingDxf(groups: NestGroup[], unit: UnitSystem, outlines: Outlines = {}): string {
  const layers = new Map<Group, string>();
  const out: Group[] = [];
  const add = (layer: string, prims: Prim[]) => {
    const g: Group = { prims };
    layers.set(g, layer);
    out.push(g);
  };
  const box = (x: number, y: number, dx: number, dy: number): Prim => ({ t: 'line', pts: [x, y, x + dx, y, x + dx, y + dy, x, y + dy, x, y], w: 0.1 });
  let oy = 0;
  for (const g of groups) {
    if (!g.sheets.length) continue;
    const gap = Math.max(150, g.stock.length * 0.08);
    add('LABELS', [{ t: 'text', x: 0, y: oy + g.stock.width + 60, text: `${groupTitle(g, unit)} - ${g.sheets.length} sheet${g.sheets.length === 1 ? '' : 's'} of ${sizeText(g.stock.width, g.stock.length, unit)}`, size: 70 }]);
    g.sheets.forEach((sheet, si) => {
      const ox = si * (g.stock.length + gap);
      add('SHEET', [box(ox, oy, g.stock.length, g.stock.width)]);
      add('OFFCUT', sheet.offcuts.map((r) => box(ox + r.x, oy + r.y, r.dx, r.dy)));
      const cut: Prim[] = [];
      const bounds: Prim[] = [];
      const labels: Prim[] = [];
      for (const p of sheet.placements) {
        const x = ox + p.x;
        const y = oy + p.y;
        const o = outlines[p.key];
        if (o) {
          // A turned part is rotated a quarter turn anticlockwise about its lower-left corner, then slid back into its box.
          const map = (px: number, py: number): [number, number] => (p.turned ? [x + p.dx - py, y + px] : [x + px, y + py]);
          for (const l of o.lines) {
            const pts: number[] = [];
            for (let i = 0; i + 1 < l.length; i += 2) pts.push(...map(l[i], l[i + 1]));
            cut.push({ t: 'line', pts, w: 0.1 });
          }
          for (const c of o.circles) {
            const [cx, cy] = map(c.c[0], c.c[1]);
            cut.push({ t: 'circle', cx, cy, r: c.r, w: 0.1 });
          }
          bounds.push(box(x, y, p.dx, p.dy));
        } else cut.push(box(x, y, p.dx, p.dy));
        const size = Math.max(6, Math.min(40, Math.min(p.dx, p.dy) * 0.22, (Math.max(p.dx, p.dy) * 0.9) / Math.max(1, textWidth(`${p.item} ${p.name}`, 1))));
        const upright = p.dy > p.dx * 1.3;
        labels.push(upright ? { t: 'text', x: x + p.dx / 2 + size * 0.35, y: y + p.dy / 2, text: `${p.item} ${p.name}`, size, anchor: 'middle', rot: 90 } : { t: 'text', x: x + p.dx / 2, y: y + p.dy / 2 - size * 0.35, text: `${p.item} ${p.name}`, size, anchor: 'middle' });
      }
      add('CUT', cut);
      if (bounds.length) add('BOUNDS', bounds);
      add('LABELS', labels);
    });
    oy -= g.stock.width + 400;
  }
  return toDxf(out, (g) => layers.get(g) ?? '0');
}
