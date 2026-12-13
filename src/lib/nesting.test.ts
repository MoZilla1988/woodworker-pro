import { describe, expect, it } from 'vitest';
import type { BomRow } from './bom';
import { toPdf } from './export2d';
import { DEFAULT_NEST, nestCutList, nestParts, nestingDxf, nestingPdfPages, type NestPart, type NestedSheet, type StockSize } from './nesting';

const SHEET: StockSize = { length: 2440, width: 1220 };
const part = (key: string, length: number, width: number, qty = 1): NestPart => ({ key, item: 1, name: key, length, width, qty });

/** No part outside the sheet (inside the trim), and at least a kerf between any two parts. */
function check(sheets: NestedSheet[], stock: StockSize, kerf: number, trim = 0) {
  for (const s of sheets) {
    for (const p of s.placements) {
      expect(p.x).toBeGreaterThanOrEqual(trim - 1e-6);
      expect(p.y).toBeGreaterThanOrEqual(trim - 1e-6);
      expect(p.x + p.dx).toBeLessThanOrEqual(stock.length - trim + 1e-6);
      expect(p.y + p.dy).toBeLessThanOrEqual(stock.width - trim + 1e-6);
    }
    for (let i = 0; i < s.placements.length; i++)
      for (let j = i + 1; j < s.placements.length; j++) {
        const a = s.placements[i];
        const b = s.placements[j];
        const gapX = Math.max(b.x - (a.x + a.dx), a.x - (b.x + b.dx));
        const gapY = Math.max(b.y - (a.y + a.dy), a.y - (b.y + b.dy));
        expect(Math.max(gapX, gapY)).toBeGreaterThanOrEqual(kerf - 1e-6);
      }
    // Offcuts never overlap a part.
    for (const o of s.offcuts) for (const p of s.placements) expect(o.x >= p.x + p.dx - 1e-6 || p.x >= o.x + o.dx - 1e-6 || o.y >= p.y + p.dy - 1e-6 || p.y >= o.y + o.dy - 1e-6).toBe(true);
  }
}

describe('sheet nesting', () => {
  it('lays a cabinet out on one sheet, keeping the grain', () => {
    const parts = [part('side', 760, 580, 2), part('bottom', 860, 580), part('top', 860, 580), part('shelf', 858, 560), part('rail', 700, 100, 3)];
    const { sheets, tooBig } = nestParts(parts, SHEET, { kerf: 3, trim: 0, keepGrain: true });
    expect(tooBig).toEqual([]);
    expect(sheets.length).toBe(1);
    expect(sheets[0].placements.length).toBe(8);
    expect(sheets[0].placements.every((p) => !p.turned)).toBe(true);
    for (const p of sheets[0].placements) expect(p.dx).toBeGreaterThanOrEqual(p.dy);
    check(sheets, SHEET, 3);
  });

  it('counts the saw kerf: two half-width rips only fit when the kerf is zero', () => {
    const two = [part('rip', 2440, 610, 2)];
    expect(nestParts(two, SHEET, { kerf: 0, trim: 0, keepGrain: true }).sheets.length).toBe(1);
    expect(nestParts(two, SHEET, { kerf: 3, trim: 0, keepGrain: true }).sheets.length).toBe(2);
    // A full-size part still fits: the kerf is only needed between parts.
    expect(nestParts([part('full', 2440, 1220)], SHEET, { kerf: 3, trim: 0, keepGrain: true }).sheets.length).toBe(1);
  });

  it('takes the edge trim off the usable sheet', () => {
    const r = nestParts([part('full', 2440, 1220)], SHEET, { kerf: 3, trim: 10, keepGrain: true });
    expect(r.sheets.length).toBe(0);
    expect(r.tooBig.length).toBe(1);
    const ok = nestParts([part('a', 1200, 590, 4)], SHEET, { kerf: 3, trim: 10, keepGrain: true });
    expect(ok.sheets.length).toBe(1);
    check(ok.sheets, SHEET, 3, 10);
  });

  it('turns parts only when the grain may be ignored', () => {
    // 1200 long x 700 wide, six needed: with the grain 2 per sheet; turned, 3 per sheet.
    const parts = [part('door', 1200, 700, 6)];
    const kept = nestParts(parts, SHEET, { kerf: 3, trim: 0, keepGrain: true });
    expect(kept.sheets.length).toBe(3);
    const loose = nestParts(parts, SHEET, { kerf: 3, trim: 0, keepGrain: false });
    expect(loose.sheets.length).toBe(2);
    expect(loose.sheets.some((s) => s.placements.some((p) => p.turned))).toBe(true);
    check(loose.sheets, SHEET, 3);
    // One part may be freed on its own.
    const free = nestParts(parts, SHEET, { kerf: 3, trim: 0, keepGrain: true, free: { door: true } });
    expect(free.sheets.length).toBe(2);
  });

  it('reports parts that cannot fit, and fits a too-wide part once it may turn', () => {
    const tall = [part('panel', 1000, 1300)];
    expect(nestParts(tall, SHEET, { kerf: 3, trim: 0, keepGrain: true }).tooBig.length).toBe(1);
    const turned = nestParts(tall, SHEET, { kerf: 3, trim: 0, keepGrain: false });
    expect(turned.tooBig.length).toBe(0);
    expect(turned.sheets[0].placements[0]).toMatchObject({ turned: true, dx: 1300, dy: 1000 });
    expect(nestParts([part('huge', 3000, 1300)], SHEET, { kerf: 3, trim: 0, keepGrain: false }).tooBig.length).toBe(1);
  });

  it('packs a big mixed job without overlaps and close to the area bound', () => {
    const parts: NestPart[] = [];
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let i = 0; i < 40; i++) parts.push(part(`p${i}`, 250 + Math.round(rnd() * 900), 100 + Math.round(rnd() * 500), 1 + Math.floor(rnd() * 3)));
    const { sheets, tooBig } = nestParts(parts, SHEET, { kerf: 3.2, trim: 5, keepGrain: true });
    expect(tooBig).toEqual([]);
    check(sheets, SHEET, 3.2, 5);
    const n = parts.reduce((s, p) => s + p.qty, 0);
    expect(sheets.reduce((s, sh) => s + sh.placements.length, 0)).toBe(n);
    const area = parts.reduce((s, p) => s + p.qty * p.length * p.width, 0);
    const bound = Math.ceil(area / (SHEET.length * SHEET.width));
    expect(sheets.length).toBeLessThanOrEqual(Math.ceil(bound * 1.25));
  });

  const row = (item: number, name: string, length: number, width: number, thickness: number, material: string, qty = 1, stock: 'sheet' | 'solid' = 'sheet'): BomRow => ({ item, docId: `d${item}`, configId: 'c', name, description: '', qty, length, width, thickness, material, stock });

  it('groups the cut list by material and thickness, and leaves out solid wood and hardware', () => {
    const rows: BomRow[] = [
      row(1, 'Side', 760, 580, 19.05, '3/4" Plywood', 2),
      row(2, 'Back', 760, 860, 6.35, '1/4" Plywood'),
      row(3, 'Shelf', 858, 560, 19.05, '3/4" Plywood', 2),
      row(4, 'Thin shelf', 858, 560, 12.7, '3/4" Plywood'),
      row(5, 'Face frame stile', 760, 50, 19.05, 'White Oak', 2, 'solid'),
      { ...row(6, 'Screw', 30, 4, 4, ''), hardware: true },
      row(7, 'Drawer side', 500, 150, 18, '18mm Baltic Birch', 4),
    ];
    const groups = nestCutList(rows, DEFAULT_NEST);
    expect(groups.map((g) => `${g.material}|${g.thickness}`)).toEqual(['1/4" Plywood|6.4', '18mm Baltic Birch|18', '3/4" Plywood|19.1', '3/4" Plywood|12.7']);
    expect(groups[1].stock).toEqual({ length: 1524, width: 1524 });
    expect(groups[2].partCount).toBe(4);
    expect(groups[2].sheets.length).toBe(1);
    expect(groups[2].yield).toBeCloseTo((2 * 760 * 580 + 2 * 858 * 560) / (2438.4 * 1219.2), 6);
    // A custom sheet size for one group.
    const small = nestCutList(rows, { ...DEFAULT_NEST, stock: { [groups[2].key]: { length: 1220, width: 1220 } } });
    expect(small[2].sheets.length).toBe(2);
  });

  it('exports a PDF page per sheet plus a summary, and a full-size DXF', () => {
    const rows: BomRow[] = [row(1, 'Side', 760, 580, 19.05, '3/4" Plywood', 2), row(2, 'Door', 1200, 700, 19.05, '3/4" Plywood', 4), row(3, 'Back', 760, 860, 6.35, '1/4" Plywood')];
    const groups = nestCutList(rows, DEFAULT_NEST);
    const sheets = groups.reduce((n, g) => n + g.sheets.length, 0);
    const pages = nestingPdfPages(groups, { project: 'Shop', model: 'Cabinet', unit: 'in', settings: DEFAULT_NEST });
    expect(pages.length).toBe(sheets + 1);
    const pdf = toPdf(pages);
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf).toContain('(Sheet layout: what to buy)');
    expect(pdf).toContain('1  Side');
    const dxf = nestingDxf(groups, 'mm');
    expect(dxf).toContain('SHEET');
    expect(dxf).toContain('CUT');
    expect(dxf).toContain('1 Side');
    // The sheet outline is drawn at full size.
    expect(dxf).toContain('\n2438.4\n');
    // A true outline replaces the rectangle and follows a turned part.
    const turned = nestCutList([row(1, 'Tall', 1000, 1300, 19.05, '3/4" Plywood')], { ...DEFAULT_NEST, keepGrain: false });
    const withOutline = nestingDxf(turned, 'mm', { 'd1:c': { lines: [[0, 0, 1000, 0, 1000, 1300, 0, 0]], circles: [{ c: [100, 50], r: 10 }] } });
    expect(withOutline).toContain('BOUNDS');
    // Circle centre (100, 50) on the part lands at (1300 - 50, 100) once turned.
    expect(withOutline).toMatch(/CIRCLE\n8\nCUT\n10\n1250\n20\n100\n/);
  });
});
