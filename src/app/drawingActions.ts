// What the Drawing tab's buttons do: sheets, views, dimensions, annotations,
// tables and export.

import { bomRows } from '../lib/bom';
import { newId, newSheet, SHEET_SIZES, type Annotation, type BomTable, type DrawingDim, type DrawingDoc, type DrawingView, type Id, type Sheet, type ViewOrient } from '../lib/doc';
import { autoDimensions, effectiveCamera, fitScale, layoutSheet, toSheet, viewBox, viewLines, viewScale, type Projector } from '../lib/drawing';
import { CAMERAS, projectedCamera, projectView, type P2, type Projected } from '../lib/drawingView';
import { outlineDxf, toDxf, toPdf } from '../lib/export2d';
import { getBuilt } from './built';
import { download, latin1Blob, safeName } from './files';
import { activeDoc, commitDoc, getState, setState, toast } from './store';

export const drawingOf = (): DrawingDoc | null => {
  const d = activeDoc();
  return d?.kind === 'drawing' ? d : null;
};

export const sheetOf = (d: DrawingDoc | null = drawingOf()): Sheet | null => d?.sheets.find((s) => s.id === d.activeSheet) ?? d?.sheets[0] ?? null;

export const projector = (): Projector => {
  const project = getState().project;
  return (view, cut) => projectView(project, view, getBuilt, cut);
};

export const linesOf = (sheet: Sheet, v: DrawingView): Projected => viewLines(sheet, v, projector());

export function updateSheet(fn: (s: Sheet) => Sheet, extra: Parameters<typeof commitDoc>[1] = {}): void {
  const d = drawingOf();
  const sh = sheetOf(d);
  if (!d || !sh) return;
  commitDoc({ ...d, sheets: d.sheets.map((s) => (s.id === sh.id ? fn(s) : s)) }, extra);
}

export const patchView = (id: Id, patch: Partial<DrawingView>): void => updateSheet((s) => ({ ...s, views: s.views.map((v) => (v.id === id ? { ...v, ...patch } : v)) }));

const viewName = (sheet: Sheet): string => {
  for (let n = 1; ; n++) if (!sheet.views.some((v) => v.name === `Drawing View${n}`)) return `Drawing View${n}`;
};

const nextLetter = (sheet: Sheet): string => {
  const used = new Set(sheet.views.flatMap((v) => [v.section?.label, v.detail?.label]));
  for (const c of 'ABCDEFGHJKLMNPRSTUVWXYZ') if (!used.has(c)) return c;
  return 'A';
};

/** Model size seen from the front, for choosing a sheet scale. */
function modelSize(model: Id): { w: number; h: number; d: number } {
  const p = getState().project;
  const front = projectView(p, { model, orient: 'front' }, getBuilt);
  const top = projectView(p, { model, orient: 'top' }, getBuilt);
  const w = front.bbox ? front.bbox.max[0] - front.bbox.min[0] : 100;
  const h = front.bbox ? front.bbox.max[1] - front.bbox.min[1] : 100;
  const d = top.bbox ? top.bbox.max[1] - top.bbox.min[1] : 100;
  return { w, h, d };
}

/** Standard 3 View: front, top and right (third angle) laid out and lined up. */
export function placeStandard3(model: Id, display: DrawingView['display'] = 'hlv'): void {
  const d = drawingOf();
  const sh = sheetOf(d);
  if (!d || !sh) return;
  const size = modelSize(model);
  const scale = sh.views.length ? sh.scale : fitScale(SHEET_SIZES[sh.size], size);
  const gap = 28;
  const fx = 30 + (size.w * scale) / 2 + 12;
  const fy = 52 + (size.h * scale) / 2 + 12;
  const base = { model, display, dims: [] as DrawingDim[] };
  const front: DrawingView = { ...base, id: newId('v'), name: viewName(sh), orient: 'front', x: fx, y: fy };
  const s1: Sheet = { ...sh, scale, views: [...sh.views, front] };
  const camF = CAMERAS.front;
  const top: DrawingView = { ...base, id: newId('v'), name: viewName(s1), orient: sh.projection === 'third' ? 'top' : 'bottom', cam: projectedCamera(camF, 'up', sh.projection), x: fx, y: fy + (size.h * scale) / 2 + gap + (size.d * scale) / 2, parent: front.id, derived: 'projected', projDir: 'up' };
  const s2: Sheet = { ...s1, views: [...s1.views, top] };
  const right: DrawingView = { ...base, id: newId('v'), name: viewName(s2), orient: sh.projection === 'third' ? 'right' : 'left', cam: projectedCamera(camF, 'right', sh.projection), x: fx + (size.w * scale) / 2 + gap + (size.d * scale) / 2, y: fy, parent: front.id, derived: 'projected', projDir: 'right' };
  updateSheet(() => ({ ...s2, views: [...s2.views, right] }), { cmd: null, leftTab: 'tree', sel: [{ k: 'view', id: front.id }] });
}

export function placeModelView(model: Id, orient: ViewOrient, display: DrawingView['display'], at: P2, exploded = false): void {
  const d = drawingOf();
  const sh = sheetOf(d);
  if (!d || !sh) return;
  const scale = sh.views.length ? sh.scale : fitScale(SHEET_SIZES[sh.size], modelSize(model));
  const v: DrawingView = { id: newId('v'), name: viewName(sh), model, orient, x: at[0], y: at[1], display, dims: [], ...(exploded ? { exploded: true } : {}) };
  updateSheet((s) => ({ ...s, scale, views: [...s.views, v] }), { cmd: null, leftTab: 'tree', sel: [{ k: 'view', id: v.id }] });
}

/** Projected View: unfolded from the parent toward where you click. */
export function placeProjected(parentId: Id, at: P2): void {
  const sh = sheetOf();
  const parent = sh?.views.find((v) => v.id === parentId);
  if (!sh || !parent) return;
  const dx = at[0] - parent.x;
  const dy = at[1] - parent.y;
  const side = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 'right' : 'left') : dy >= 0 ? 'up' : 'down';
  const cam = projectedCamera(effectiveCamera(sh, parent), side, sh.projection);
  const v: DrawingView = { id: newId('v'), name: viewName(sh), model: parent.model, config: parent.config, orient: parent.orient, cam, x: side === 'up' || side === 'down' ? parent.x : at[0], y: side === 'left' || side === 'right' ? parent.y : at[1], scale: parent.scale, display: parent.display, dims: [], parent: parent.id, derived: 'projected', projDir: side };
  updateSheet((s) => ({ ...s, views: [...s.views, v] }), { cmd: null, leftTab: 'tree', sel: [{ k: 'view', id: v.id }] });
}

/** Section View: cut the parent along a line (parent model mm) and show the cut face beside it. */
export function placeSection(parentId: Id, a: P2, b: P2): void {
  const sh = sheetOf();
  const parent = sh?.views.find((v) => v.id === parentId);
  if (!sh || !parent) return;
  const upright = Math.abs(b[1] - a[1]) >= Math.abs(b[0] - a[0]);
  // Draw the line so that the cut is looked at from the usual side: from the right for an upright line, from below for a flat one.
  const flip = upright ? b[1] < a[1] : b[0] < a[0];
  const [p, q] = flip ? [b, a] : [a, b];
  const section = { a: p, b: q, label: nextLetter(sh) };
  const draft: DrawingView = { id: newId('v'), name: `Section View ${section.label}-${section.label}`, model: parent.model, config: parent.config, orient: parent.orient, x: 0, y: 0, scale: parent.scale, display: 'hlr', dims: [], parent: parent.id, derived: 'section', section };
  const withView: Sheet = { ...sh, views: [...sh.views, draft] };
  const lines = linesOf(withView, draft);
  if (!lines.visible.length) {
    toast('The section line does not cut through the model. Draw it across the view.');
    return;
  }
  const pb = viewBox(sh, parent, linesOf(sh, parent));
  const s = viewScale(sh, draft);
  const w = lines.bbox ? (lines.bbox.max[0] - lines.bbox.min[0]) * s : 40;
  const h = lines.bbox ? (lines.bbox.max[1] - lines.bbox.min[1]) * s : 40;
  const pos: P2 = upright ? [pb[0] - 30 - w / 2, parent.y] : [parent.x, pb[3] + 30 + h / 2];
  const [W] = SHEET_SIZES[sh.size];
  if (pos[0] - w / 2 < 12) pos[0] = Math.min(W - 14 - w / 2, pb[2] + 30 + w / 2);
  const v = { ...draft, x: pos[0], y: pos[1] };
  updateSheet((s2) => ({ ...s2, views: [...s2.views, v] }), { cmd: null, leftTab: 'tree', sel: [{ k: 'view', id: v.id }] });
}

/** Detail View: a circled area of the parent, enlarged. */
export function placeDetail(parentId: Id, c: P2, r: number): void {
  const sh = sheetOf();
  const parent = sh?.views.find((v) => v.id === parentId);
  if (!sh || !parent || r < 1e-6) return;
  const ps = viewScale(sh, parent);
  const scale = ps * 2;
  const pb = viewBox(sh, parent, linesOf(sh, parent));
  const label = nextLetter(sh);
  const [W, H] = SHEET_SIZES[sh.size];
  const v: DrawingView = { id: newId('v'), name: `Detail View ${label}`, model: parent.model, config: parent.config, orient: parent.orient, x: Math.min(W - 20 - r * scale, pb[2] + 25 + r * scale), y: Math.min(H - 20 - r * scale, pb[3] + 10 + r * scale), scale, display: parent.display, dims: [], parent: parent.id, derived: 'detail', detail: { c, r, label } };
  updateSheet((s) => ({ ...s, views: [...s.views, v] }), { cmd: null, leftTab: 'tree', sel: [{ k: 'view', id: v.id }] });
}

/** Views move with the view they were projected from, and stay lined up with it. */
export function movedViews(sheet: Sheet, id: Id, x: number, y: number): DrawingView[] {
  const v = sheet.views.find((q) => q.id === id);
  if (!v) return sheet.views;
  const parent = v.derived === 'projected' ? sheet.views.find((q) => q.id === v.parent) : undefined;
  if (parent) {
    if (v.projDir === 'up' || v.projDir === 'down') x = parent.x;
    else y = parent.y;
  }
  const dx = x - v.x;
  const dy = y - v.y;
  const moved = new Map<Id, [number, number]>([[id, [dx, dy]]]);
  // Projected children follow along the shared axis, fully for other kinds... keep it simple: they move with the parent.
  let grew = true;
  while (grew) {
    grew = false;
    for (const q of sheet.views) {
      if (moved.has(q.id) || !q.parent || !moved.has(q.parent) || q.derived !== 'projected') continue;
      moved.set(q.id, moved.get(q.parent)!);
      grew = true;
    }
  }
  return sheet.views.map((q) => (moved.has(q.id) ? { ...q, x: q.x + moved.get(q.id)![0], y: q.y + moved.get(q.id)![1] } : q));
}

export function deleteView(id: Id): void {
  updateSheet(
    (s) => {
      const gone = new Set<Id>([id]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const v of s.views)
          if (v.parent && gone.has(v.parent) && !gone.has(v.id)) {
            gone.add(v.id);
            grew = true;
          }
      }
      return { ...s, views: s.views.filter((v) => !gone.has(v.id)), annotations: s.annotations.filter((a) => !(a.kind === 'balloon' && a.viewId && gone.has(a.viewId))) };
    },
    { sel: [] },
  );
}

/** Delete whatever is selected on the sheet. */
export function deleteSelectedDrawing(): void {
  const sel = getState().sel;
  if (!sel.length) return;
  for (const s of sel) {
    if (s.k === 'view') deleteView(s.id);
    else if (s.k === 'annot') updateSheet((sh) => ({ ...sh, annotations: sh.annotations.filter((a) => a.id !== s.id) }));
    else if (s.k === 'table') updateSheet((sh) => ({ ...sh, tables: sh.tables.filter((t) => t.id !== s.id) }));
    else if (s.k === 'ddim')
      updateSheet((sh) => ({
        ...sh,
        views: sh.views.map((v) => (v.id !== s.viewId ? v : s.id.startsWith('model:') ? { ...v, hiddenDims: [...(v.hiddenDims ?? []), s.id.slice(6)] } : { ...v, dims: v.dims.filter((d) => d.id !== s.id) })),
      }));
  }
  setState({ sel: [] });
}

export const addDim = (viewId: Id, dim: DrawingDim): void => updateSheet((s) => ({ ...s, views: s.views.map((v) => (v.id === viewId ? { ...v, dims: [...v.dims, dim] } : v)) }));

export const patchDim = (viewId: Id, id: Id, patch: Partial<DrawingDim>): void =>
  updateSheet((s) => ({ ...s, views: s.views.map((v) => (v.id === viewId ? { ...v, dims: v.dims.map((d) => (d.id === id ? { ...d, ...patch } : d)) } : v)) }));

const targetView = (): DrawingView | null => {
  const sh = sheetOf();
  const sel = getState().sel.find((s) => s.k === 'view');
  return sh?.views.find((v) => v.id === (sel as { id: Id } | undefined)?.id) ?? (sh?.views.length === 1 ? sh.views[0] : null);
};

/** Autodimension: baseline dimensions for the selected view (or every flat view when none is selected). */
export function autoDimension(): void {
  const sh = sheetOf();
  if (!sh) return;
  const one = targetView();
  const targets = one ? [one] : sh.views.filter((v) => !v.derived || v.derived === 'projected').filter((v) => v.orient !== 'iso' && v.orient !== 'dimetric' && v.orient !== 'trimetric');
  if (!targets.length) {
    toast('Add a view first, then click Autodimension.');
    return;
  }
  const ids = new Set(targets.map((v) => v.id));
  updateSheet((s) => ({ ...s, views: s.views.map((v) => (ids.has(v.id) ? { ...v, dims: [...v.dims, ...autoDimensions(linesOf(s, v), () => newId('n'), viewScale(s, v))] } : v)) }));
}

/** Model Items: show the dimensions that were used to build the part in the views where they lie flat. */
export function insertModelItems(): void {
  const sh = sheetOf();
  if (!sh) return;
  const one = targetView();
  const all = sh.views.every((v) => v.showModelDims);
  updateSheet((s) => ({ ...s, views: s.views.map((v) => (!one || one.id === v.id ? { ...v, showModelDims: one ? !v.showModelDims : !all, hiddenDims: [] } : v)) }));
}

export function toggleCenterMarks(): void {
  const one = targetView();
  updateSheet((s) => ({ ...s, views: s.views.map((v) => (!one || one.id === v.id ? { ...v, centerMarks: !v.centerMarks } : v)) }));
}

export const addAnnotation = (a: Annotation): void => updateSheet((s) => ({ ...s, annotations: [...s.annotations, a] }), { sel: [{ k: 'annot', id: a.id }] });

export const patchAnnotation = (id: Id, patch: Partial<Annotation>): void => updateSheet((s) => ({ ...s, annotations: s.annotations.map((a) => (a.id === id ? ({ ...a, ...patch } as Annotation) : a)) }));

/** The assembly (or part) a table or balloon should describe: the selected view's model, else the first view's. */
function tableModel(): Id | null {
  const sh = sheetOf();
  const v = targetView() ?? sh?.views.find((x) => getState().project.docs.find((d) => d.id === x.model)?.kind === 'assembly') ?? sh?.views[0];
  return v?.model ?? null;
}

export function addBom(cutList: boolean): void {
  const sh = sheetOf();
  const model = tableModel();
  if (!sh || !model) {
    toast('Add a view of the assembly first.');
    return;
  }
  const [W, H] = SHEET_SIZES[sh.size];
  const below = sh.tables.length * 40;
  const t: BomTable = { id: newId('t'), model, x: W - 10, y: H - 10 - below, mode: 'parts', cutList };
  updateSheet((s) => ({ ...s, tables: [...s.tables, t] }), { sel: [{ k: 'table', id: t.id }] });
}

/** Item number of a part in the BOM of the view's model. */
export function itemNumber(model: Id, docId: Id, configId?: Id): string {
  const p = getState().project;
  const doc = p.docs.find((d) => d.id === model);
  if (!doc || doc.kind === 'drawing') return '1';
  const rows = bomRows(p, doc, getBuilt, 'parts');
  const part = p.docs.find((d) => d.id === docId);
  const cfg = configId ?? (part?.kind === 'part' ? part.activeConfig : undefined);
  return String(rows.find((r) => r.docId === docId && (!r.configId || r.configId === cfg))?.item ?? rows.find((r) => r.docId === docId)?.item ?? 1);
}

/** AutoBalloon: one balloon per BOM item, pointing at the part, placed around the view. */
export function autoBalloon(): void {
  const sh = sheetOf();
  const v = targetView() ?? sh?.views.find((x) => getState().project.docs.find((d) => d.id === x.model)?.kind === 'assembly');
  if (!sh || !v) {
    toast('Select a view of an assembly first.');
    return;
  }
  const lines = linesOf(sh, v);
  const box = viewBox(sh, v, lines);
  const seen = new Set<string>();
  const made: Annotation[] = [];
  const targets = lines.parts
    .map((p) => ({ item: itemNumber(v.model, p.docId, p.configId), at: toSheet(sh, v, lines, p.c) }))
    .filter((t) => (seen.has(t.item) ? false : (seen.add(t.item), true)))
    .sort((a, b) => b.at[1] - a.at[1]);
  targets.forEach((t, i) => {
    const right = i % 2 === 0;
    made.push({ id: newId('b'), kind: 'balloon', x: right ? box[2] + 14 : box[0] - 14, y: box[3] - 4 - Math.floor(i / 2) * 14, leader: t.at, items: [t.item], viewId: v.id });
  });
  updateSheet((s) => ({ ...s, annotations: [...s.annotations.filter((a) => !(a.kind === 'balloon' && a.viewId === v.id)), ...made] }));
}

// ---------------------------------------------------------------- sheets

export function addSheet(): void {
  const d = drawingOf();
  if (!d) return;
  const cur = sheetOf(d);
  const sh = { ...newSheet(d.sheets.length + 1, cur?.size ?? 'A3'), projection: cur?.projection ?? 'third' };
  commitDoc({ ...d, sheets: [...d.sheets, sh], activeSheet: sh.id }, { sel: [] });
}

export function deleteSheet(id: Id): void {
  const d = drawingOf();
  if (!d || d.sheets.length < 2) return;
  const sheets = d.sheets.filter((s) => s.id !== id);
  commitDoc({ ...d, sheets, activeSheet: d.activeSheet === id ? sheets[0].id : d.activeSheet }, { sel: [] });
}

export const patchSheet = (patch: Partial<Sheet>): void => updateSheet((s) => ({ ...s, ...patch }));

// ---------------------------------------------------------------- export

const groupsOf = (d: DrawingDoc, sheet: Sheet) => {
  const s = getState();
  return layoutSheet({ project: s.project, drawing: d, sheet, unit: s.unit, projector: projector(), getBuilt });
};

export function exportPdf(): void {
  const d = drawingOf();
  if (!d) return;
  const pdf = toPdf(d.sheets.map((sheet) => ({ size: SHEET_SIZES[sheet.size], groups: groupsOf(d, sheet) })));
  download(`${safeName(d.name)}.pdf`, latin1Blob(pdf, 'application/pdf'));
}

export function exportDxf(): void {
  const d = drawingOf();
  const sh = sheetOf(d);
  if (!d || !sh) return;
  download(`${safeName(d.name)} - ${safeName(sh.name)}.dxf`, toDxf(groupsOf(d, sh), (g) => (g.owner?.k === 'ddim' ? 'DIMENSIONS' : g.owner?.k === 'view' ? 'VIEWS' : g.owner ? 'ANNOTATIONS' : 'SHEET')), 'application/dxf');
}

/** A 1:1 DXF of a part laid flat (seen along its thickness), for a CNC router or laser. */
export function exportPartDxf(partId: Id): void {
  const p = getState().project;
  const part = p.docs.find((d) => d.id === partId);
  const box = part?.kind === 'part' ? getBuilt(part)?.bbox : null;
  if (!part || part.kind !== 'part' || !box) return;
  const d = [box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]];
  const thin = d.indexOf(Math.min(...d));
  const lines = projectView(p, { model: part.id, orient: thin === 0 ? 'right' : thin === 1 ? 'top' : 'front' }, getBuilt);
  download(`${safeName(part.name)}.dxf`, outlineDxf(lines.visible, lines.circles), 'application/dxf');
}
