// Writes laid-out drawing sheets as a vector PDF or a DXF file.

import type { Group, Prim } from './drawing';

const MM = 72 / 25.4;
const n = (v: number): string => (Math.round(v * 1000) / 1000).toString();

/** Rough Helvetica character widths, as a fraction of the font size. */
export function textWidth(text: string, size: number): number {
  let w = 0;
  for (const ch of text) {
    if (ch === ' ') w += 0.28;
    else if ('ijl.,:;|!\'"'.includes(ch)) w += 0.25;
    else if ('ftrI()-/'.includes(ch)) w += 0.33;
    else if (ch >= '0' && ch <= '9') w += 0.556;
    else if (ch === 'm' || ch === 'w' || ch === 'M' || ch === 'W') w += 0.85;
    else if (ch >= 'A' && ch <= 'Z') w += 0.68;
    else w += 0.53;
  }
  return w * size;
}

const WIN_ANSI: Record<string, number> = { Ø: 0o330, '°': 0o260, '…': 0o205, '×': 0o327, '±': 0o261, '⌀': 0o330, '½': 0o275, '¼': 0o274, '¾': 0o276, '›': 0o233, '–': 0o226, '—': 0o227 };

function pdfString(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (ch === '(' || ch === ')' || ch === '\\') out += `\\${ch}`;
    else if (code >= 32 && code < 127) out += ch;
    else if (WIN_ANSI[ch] !== undefined) out += `\\${WIN_ANSI[ch].toString(8).padStart(3, '0')}`;
    else out += '?';
  }
  return `(${out})`;
}

function primToPdf(p: Prim): string {
  switch (p.t) {
    case 'line': {
      if (p.pts.length < 4) return '';
      let s = `${n(p.w * MM)} w [${(p.dash ?? []).map((d) => n(d * MM)).join(' ')}] 0 d\n${n(p.pts[0] * MM)} ${n(p.pts[1] * MM)} m\n`;
      for (let i = 2; i < p.pts.length; i += 2) s += `${n(p.pts[i] * MM)} ${n(p.pts[i + 1] * MM)} l\n`;
      return `${s}S\n`;
    }
    case 'fill': {
      let s = `${n(p.pts[0] * MM)} ${n(p.pts[1] * MM)} m\n`;
      for (let i = 2; i < p.pts.length; i += 2) s += `${n(p.pts[i] * MM)} ${n(p.pts[i + 1] * MM)} l\n`;
      return `${s}f\n`;
    }
    case 'circle': {
      const k = 0.5523 * p.r * MM;
      const x = p.cx * MM;
      const y = p.cy * MM;
      const r = p.r * MM;
      const path = `${n(x + r)} ${n(y)} m\n${n(x + r)} ${n(y + k)} ${n(x + k)} ${n(y + r)} ${n(x)} ${n(y + r)} c\n${n(x - k)} ${n(y + r)} ${n(x - r)} ${n(y + k)} ${n(x - r)} ${n(y)} c\n${n(x - r)} ${n(y - k)} ${n(x - k)} ${n(y - r)} ${n(x)} ${n(y - r)} c\n${n(x + k)} ${n(y - r)} ${n(x + r)} ${n(y - k)} ${n(x + r)} ${n(y)} c\n`;
      if (p.r < 1) return `${path}f\n`;
      return `${n(p.w * MM)} w [${(p.dash ?? []).map((d) => n(d * MM)).join(' ')}] 0 d\n${path}S\n`;
    }
    default: {
      const size = p.size * MM;
      const w = textWidth(p.text, p.size) * MM;
      const shift = p.anchor === 'middle' ? -w / 2 : p.anchor === 'end' ? -w : 0;
      const a = ((p.rot ?? 0) * Math.PI) / 180;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const x = p.x * MM + shift * c;
      const y = p.y * MM + shift * s;
      return `BT /${p.bold ? 'F2' : 'F1'} ${n(size)} Tf ${n(c)} ${n(s)} ${n(-s)} ${n(c)} ${n(x)} ${n(y)} Tm ${pdfString(p.text)} Tj ET\n`;
    }
  }
}

export interface PdfPage {
  /** Page size in mm. */
  size: [number, number];
  groups: Group[];
}

/** A PDF with one page per sheet, all vector line work. */
export function toPdf(pages: PdfPage[]): string {
  const objs: string[] = [];
  const add = (body: string): number => {
    objs.push(body);
    return objs.length;
  };
  const catalog = add('');
  const pagesId = add('');
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  for (const page of pages) {
    const content = `0 G 0 g 1 J 1 j\n${page.groups.flatMap((g) => g.prims.map(primToPdf)).join('')}`;
    const stream = add(`<< /Length ${content.length} >>\nstream\n${content}endstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${n(page.size[0] * MM)} ${n(page.size[1] * MM)}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${stream} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${o.toString().padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
}

/** A DXF (R12, millimetres) of the same line work: lines, circles and text. */
export function toDxf(groups: Group[], layerOf: (g: Group) => string = () => '0'): string {
  const out: string[] = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  const line = (layer: string, x1: number, y1: number, x2: number, y2: number) => out.push('0', 'LINE', '8', layer, '10', n(x1), '20', n(y1), '30', '0', '11', n(x2), '21', n(y2), '31', '0');
  for (const g of groups) {
    const layer = layerOf(g);
    for (const p of g.prims) {
      if (p.t === 'line') for (let i = 0; i + 3 < p.pts.length; i += 2) line(p.dash ? `${layer}_HIDDEN` : layer, p.pts[i], p.pts[i + 1], p.pts[i + 2], p.pts[i + 3]);
      else if (p.t === 'fill') for (let i = 0; i < p.pts.length; i += 2) line(layer, p.pts[i], p.pts[i + 1], p.pts[(i + 2) % p.pts.length], p.pts[(i + 3) % p.pts.length]);
      else if (p.t === 'circle') out.push('0', 'CIRCLE', '8', layer, '10', n(p.cx), '20', n(p.cy), '30', '0', '40', n(p.r));
      else {
        const w = textWidth(p.text, p.size);
        const shift = p.anchor === 'middle' ? -w / 2 : p.anchor === 'end' ? -w : 0;
        const a = ((p.rot ?? 0) * Math.PI) / 180;
        out.push('0', 'TEXT', '8', `${layer}_TEXT`, '10', n(p.x + shift * Math.cos(a)), '20', n(p.y + shift * Math.sin(a)), '30', '0', '40', n(p.size * 0.72), '1', p.text.replace(/Ø/g, '%%c').replace(/°/g, '%%d'), '50', n(p.rot ?? 0));
      }
    }
  }
  out.push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\n');
}

/** A 1:1 DXF outline from plain polylines (model mm): one part laid flat, for a CNC or laser. */
export function outlineDxf(lines: number[][], circles: { c: [number, number]; r: number; full: boolean }[]): string {
  const prims: Prim[] = [];
  const isOnFullCircle = (l: number[]) => circles.some((c) => c.full && l.length > 4 && Math.abs(Math.hypot(l[0] - c.c[0], l[1] - c.c[1]) - c.r) < 1e-3 && Math.abs(Math.hypot(l[l.length - 2] - c.c[0], l[l.length - 1] - c.c[1]) - c.r) < 1e-3);
  for (const l of lines) if (!isOnFullCircle(l)) prims.push({ t: 'line', pts: l, w: 0.1 });
  for (const c of circles) if (c.full) prims.push({ t: 'circle', cx: c.c[0], cy: c.c[1], r: c.r, w: 0.1 });
  return toDxf([{ prims }], () => 'CUT');
}
