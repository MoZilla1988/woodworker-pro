// Sheet Layout (nesting): the settings kept with the project, and the PDF and DXF exports.

import { bomRows, type BomRow } from '../lib/bom';
import { projectView } from '../lib/drawingView';
import { toPdf } from '../lib/export2d';
import { DEFAULT_NEST, nestCutList, nestingDxf, nestingPdfPages, rowKey, type NestGroup, type NestSettings, type Outlines } from '../lib/nesting';
import { getBuilt } from './built';
import { download, latin1Blob, safeName } from './files';
import { activeDoc, commit, getState, toast } from './store';

export const nestSettings = (): NestSettings => ({ ...DEFAULT_NEST, ...(getState().project.nesting ?? {}) });

export function setNestSettings(patch: Partial<NestSettings>): void {
  const p = getState().project;
  commit({ ...p, nesting: { ...nestSettings(), ...patch } });
}

export function nestRows(): BomRow[] {
  const doc = activeDoc();
  if (!doc || doc.kind === 'drawing') return [];
  return bomRows(getState().project, doc, getBuilt, 'parts');
}

/**
 * The true outline of every nested part that is not a plain rectangle, laid flat
 * with its length along X. Parts whose outline cannot be matched to the cut list
 * size are left out and exported as their bounding rectangle.
 */
export function partOutlines(rows: BomRow[], groups: NestGroup[]): Outlines {
  const project = getState().project;
  const wanted = new Set(groups.flatMap((g) => g.sheets.flatMap((s) => s.placements.map((p) => p.key))));
  const out: Outlines = {};
  for (const r of rows) {
    const key = rowKey(r);
    // The boards of a multibody part are laid out as their bounding rectangles.
    if (!wanted.has(key) || r.body || r.length === undefined || r.width === undefined) continue;
    const part = project.docs.find((d) => d.id === r.docId);
    if (!part || part.kind !== 'part') continue;
    try {
      const built = getBuilt(part, r.configId);
      const box = built?.bbox;
      if (!box || built?.sheet) continue;
      const d = [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]];
      const thin = d.indexOf(Math.min(...d));
      const view = projectView(project, { model: part.id, config: r.configId, orient: thin === 0 ? 'right' : thin === 1 ? 'top' : 'front' }, getBuilt);
      const xs: number[] = [];
      const ys: number[] = [];
      for (const l of view.visible) for (let i = 0; i + 1 < l.length; i += 2) (xs.push(l[i]), ys.push(l[i + 1]));
      if (!xs.length) continue;
      const x0 = Math.min(...xs);
      const y0 = Math.min(...ys);
      const bw = Math.max(...xs) - x0;
      const bh = Math.max(...ys) - y0;
      const tol = 0.05;
      const straight = Math.abs(bw - r.length) < tol && Math.abs(bh - r.width) < tol;
      const quarter = Math.abs(bw - r.width) < tol && Math.abs(bh - r.length) < tol;
      if (!straight && !quarter) continue;
      // A plain rectangle needs no outline: its edges add up to the box's perimeter and it has no holes.
      let total = 0;
      for (const l of view.visible) for (let i = 0; i + 3 < l.length; i += 2) total += Math.hypot(l[i + 2] - l[i], l[i + 3] - l[i + 1]);
      const full = view.circles.filter((c) => c.full);
      if (!full.length && Math.abs(total - 2 * (bw + bh)) < 0.5) continue;
      const map = (x: number, y: number): [number, number] => (straight ? [x - x0, y - y0] : [bh - (y - y0), x - x0]);
      const onCircle = (l: number[]) => full.some((c) => l.length > 4 && Math.abs(Math.hypot(l[0] - c.c[0], l[1] - c.c[1]) - c.r) < 1e-3 && Math.abs(Math.hypot(l[l.length - 2] - c.c[0], l[l.length - 1] - c.c[1]) - c.r) < 1e-3);
      out[key] = {
        lines: view.visible.filter((l) => !onCircle(l)).map((l) => {
          const pts: number[] = [];
          for (let i = 0; i + 1 < l.length; i += 2) pts.push(...map(l[i], l[i + 1]));
          return pts;
        }),
        circles: full.map((c) => ({ c: map(c.c[0], c.c[1]), r: c.r })),
      };
    } catch (err) {
      console.error(err);
    }
  }
  return out;
}

function current(): { rows: BomRow[]; groups: NestGroup[]; name: string } | null {
  const doc = activeDoc();
  if (!doc || doc.kind === 'drawing') return null;
  const rows = nestRows();
  const groups = nestCutList(rows, nestSettings());
  if (!groups.some((g) => g.sheets.length)) {
    toast('There are no sheet-goods parts to lay out.');
    return null;
  }
  return { rows, groups, name: doc.name };
}

export function exportNestingPdf(): void {
  const c = current();
  if (!c) return;
  const s = getState();
  const pdf = toPdf(nestingPdfPages(c.groups, { project: s.project.name, model: c.name, unit: s.unit, settings: nestSettings() }));
  download(`${safeName(c.name)} sheet layout.pdf`, latin1Blob(pdf, 'application/pdf'));
}

export function exportNestingDxf(): void {
  const c = current();
  if (!c) return;
  download(`${safeName(c.name)} sheet layout.dxf`, nestingDxf(c.groups, getState().unit, partOutlines(c.rows, c.groups)), 'application/dxf');
}
