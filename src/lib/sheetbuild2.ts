// Builds the sheet metal features that start from something other than a
// Base-Flange: Convert to Sheet Metal, Rip, Insert Bends (Flatten-Bends and
// Process-Bends), Lofted Bend, and forming tools.

import type { Feature, Id } from './doc';
import { sketchOf, smRefresh, type Ctx } from './build';
import { to3 } from './frames';
import type { Vec3 } from './quat';
import { ripTool, skinToSheet } from './sheetconvert';
import { addForms, formToolInfo } from './sheetform';
import { facetProfiles, loftedSheet } from './sheetloft';
import { DEFAULT_SHEET, findPanelByFace, panelFrames } from './sheetmetal';
import { sketchProfiles } from './sketch/profiles';

export function buildSheetFeature2(ctx: Ctx, f: Feature): void {
  switch (f.type) {
    case 'convertSheet': {
      if (ctx.sm) throw new Error('This part is already sheet metal.');
      if (!ctx.body) throw new Error('Convert to Sheet Metal needs a solid part to start from.');
      if (!f.fixed) throw new Error('Pick the fixed face: the flat face that stays put.');
      const params = f.params ?? ctx.smParams ?? DEFAULT_SHEET;
      ctx.sm = skinToSheet(ctx.body, { fixed: f.fixed, params, radius: f.radius ?? params.radius, bends: f.bends, rips: [], reverse: f.reverse, ripKind: f.ripKind, gap: f.gap, thin: false, id: f.id });
      smRefresh(ctx);
      return;
    }
    case 'rip': {
      if (ctx.sm) throw new Error('Rip is for a solid, thin-walled part, before Insert Bends.');
      if (!ctx.body) throw new Error('There is nothing to rip yet.');
      if (!f.edges.length) throw new Error('Pick the corner edges to rip open.');
      const body = ctx.body;
      const tools = f.edges.map((e) => ripTool(body, e, f.gap, f.direction));
      let out = body;
      for (const t of tools) out = out.cut(t);
      ctx.body = out;
      return;
    }
    case 'flattenBends': {
      if (ctx.sm) throw new Error('This part is already sheet metal.');
      if (!ctx.body) throw new Error('Insert Bends needs a thin-walled part to start from.');
      if (!f.fixed) throw new Error('Pick the fixed face: the flat face that stays put.');
      const params = f.params ?? ctx.smParams ?? DEFAULT_SHEET;
      const st = skinToSheet(ctx.body, { fixed: f.fixed, params, radius: f.radius ?? params.radius, bends: 'all', rips: f.rips, ripKind: 'butt', gap: f.gap, thin: true, id: f.id });
      // Flatten-Bends: laid flat, until Process-Bends folds it again.
      ctx.sm = { ...st, flat: st.bends.map((b) => b.id), fixed: st.root };
      smRefresh(ctx);
      return;
    }
    case 'processBends': {
      if (!ctx.sm) throw new Error('Process-Bends follows Flatten-Bends (Insert Bends).');
      ctx.sm = { ...ctx.sm, flat: [], fixed: null };
      smRefresh(ctx);
      return;
    }
    case 'loftedBend': {
      if (ctx.sm) throw new Error('A Lofted Bend starts a new sheet metal part.');
      const params = f.params ?? ctx.smParams ?? DEFAULT_SHEET;
      if (f.profileIds.length !== 2) throw new Error('Pick two profile sketches: open outlines on two planes.');
      const [s1, s2] = f.profileIds.map((id) => sketchOf(ctx, id));
      const open = (s: typeof s1) => {
        const prof = sketchProfiles(s.sketch.points, s.sketch.entities);
        if (!prof.open.length) throw new Error('Lofted Bend needs open profiles: leave a small gap in each sketch so the part can be unrolled.');
        return prof.open[0];
      };
      const { P, Q } = facetProfiles(open(s1), s1.frame, open(s2), s2.frame, f.facetBy, f.facetValue);
      ctx.sm = loftedSheet({ P, Q, params, radius: f.radius ?? params.radius, reverse: f.reverse, id: f.id });
      smRefresh(ctx);
      return;
    }
    case 'formTool': {
      if (!ctx.sm) throw new Error('Forming tools go on a sheet metal part.');
      const { frame, sketch } = sketchOf(ctx, f.sketchId);
      const used = new Set<Id>();
      for (const e of sketch.entities) {
        if (e.type === 'line') [e.a, e.b].forEach((p) => used.add(p));
        else if (e.type === 'arc') [e.a, e.b, e.c].forEach((p) => used.add(p));
        else if (e.type === 'spline') e.pts.forEach((p) => used.add(p));
        else used.add(e.c);
      }
      const points: Vec3[] = sketch.points.filter((p) => !used.has(p.id) && !p.fixed).map((p) => to3(frame, p.x, p.y));
      if (!findPanelByFace(ctx.sm, panelFrames(ctx.sm, 'display'), frame.o, frame.n) && !points.length) throw new Error('Click on a flat face of the sheet to place the forming tool.');
      ctx.sm = addForms(ctx.sm, { kind: f.tool, size: { length: f.length, width: f.width, height: f.height, diameter: f.diameter }, rotation: f.rotation, flip: !!f.flip, frame, points, label: formToolInfo(f.tool).label, id: f.id });
      smRefresh(ctx);
      return;
    }
    default:
      return;
  }
}
