// All lengths are stored in millimetres. These helpers parse what a woodworker
// types and format lengths for display in either inches (fractions) or mm.

export type UnitSystem = 'in' | 'mm';

export const MM_PER_INCH = 25.4;

/**
 * Parse a length typed by the user. Returns millimetres, or null if the text
 * is not a valid length.
 *
 * Accepted forms:
 *   metric:  "19mm", "1.9 cm", "0.6m"
 *   inches:  "3/4", "23 1/2", "23-1/2", "23.5", "3/4\"", "2in"
 *   feet:    "2'", "1' 6\"", "1'-6 3/8\""
 * A plain number with no unit uses `defaultUnit`.
 */
export function parseLength(text: string, defaultUnit: UnitSystem): number | null {
  const s = text.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s) return null;
  // A leading minus is allowed for positions, e.g. a wall standing behind the model.
  if (s.startsWith('-')) {
    const rest = s.slice(1).trim();
    if (rest.startsWith('-')) return null;
    const mm = parseLength(rest, defaultUnit);
    return mm === null ? null : -mm;
  }

  const metric = s.match(/^(\d+(?:\.\d+)?|\.\d+)\s*(mm|cm|m)$/);
  if (metric) {
    const n = parseFloat(metric[1]);
    const factor = metric[2] === 'mm' ? 1 : metric[2] === 'cm' ? 10 : 1000;
    return n * factor;
  }

  const hasInchMark = /("|in|inch|inches|')$/.test(s) || s.includes("'");
  let rest = s.replace(/(inches|inch|in|")$/, '').trim();

  let feet = 0;
  const feetMatch = rest.match(/^(\d+(?:\.\d+)?)\s*'\s*-?\s*(.*)$/);
  if (feetMatch) {
    feet = parseFloat(feetMatch[1]);
    rest = feetMatch[2].trim();
  }

  const inches = rest === '' ? 0 : parseInches(rest);
  if (inches === null) return null;
  const totalInches = feet * 12 + inches;

  if (!hasInchMark && defaultUnit === 'mm') {
    // A plain number while working in mm means millimetres.
    // Fractions only make sense as inches, so treat them as inches.
    return rest.includes('/') ? totalInches * MM_PER_INCH : totalInches;
  }
  return totalInches * MM_PER_INCH;
}

/** "23", "23.5", "3/4", "23 1/2", "23-1/2" -> number, else null. */
function parseInches(s: string): number | null {
  let m = s.match(/^(\d+(?:\.\d+)?|\.\d+)$/);
  if (m) return parseFloat(m[1]);
  m = s.match(/^(\d+)\/(\d+)$/);
  if (m) return fraction(m[1], m[2]);
  m = s.match(/^(\d+)[ -](\d+)\/(\d+)$/);
  if (m) {
    const f = fraction(m[2], m[3]);
    return f === null ? null : parseInt(m[1], 10) + f;
  }
  return null;
}

function fraction(num: string, den: string): number | null {
  const d = parseInt(den, 10);
  if (d === 0) return null;
  return parseInt(num, 10) / d;
}

/** A shown inch size further than this from the real one is marked as rounded (0.001" is about 1/40 mm). */
const ROUNDED_OVER = 0.001;

/**
 * Format millimetres for display.
 * Inches show as a reduced fraction, to the nearest 1/`denominator`: 23 1/2". A size that is a clean 64th
 * shows as that 64th, and a size that is not a clean fraction at all is marked "~" (18 mm reads ~23/32"),
 * so a rounded size never passes for the real one on a cut list or a drawing.
 * Millimetres show to 0.01 mm.
 */
export function formatLength(mm: number, unit: UnitSystem, denominator = 32): string {
  if (unit === 'mm') {
    const r = Math.round(mm * 100) / 100;
    return `${String(Object.is(r, -0) ? 0 : r)} mm`;
  }
  const inches = mm / MM_PER_INCH;
  const off = (den: number) => Math.abs(Math.abs(inches) - Math.round(Math.abs(inches) * den) / den);
  let rounded = off(denominator) > ROUNDED_OVER;
  if (rounded && denominator < 64 && off(64) <= ROUNDED_OVER) {
    denominator = 64;
    rounded = false;
  }
  const negative = inches < 0;
  let ticks = Math.round(Math.abs(inches) * denominator);
  const whole = Math.floor(ticks / denominator);
  ticks -= whole * denominator;
  let num = ticks;
  let den = denominator;
  while (num > 0 && num % 2 === 0 && den % 2 === 0) {
    num /= 2;
    den /= 2;
  }
  const sign = `${rounded ? '~' : ''}${negative && (whole > 0 || num > 0) ? '-' : ''}`;
  if (num === 0) return `${sign}${whole}"`;
  if (whole === 0) return `${sign}${num}/${den}"`;
  return `${sign}${whole} ${num}/${den}"`;
}

/** Plain value for an editable text box (no unit mark for the active unit): always the real size, never a rounded one. */
export function formatForInput(mm: number, unit: UnitSystem): string {
  return formatExact(mm, unit);
}

/**
 * The exact value for a size box, so the box never shows a rounded size that
 * is not the real one: 19.05 stays 19.05 in mm, and a length that is not a
 * clean 1/64" shows as decimal inches instead of the nearest fraction.
 */
export function formatExact(mm: number, unit: UnitSystem): string {
  if (unit === 'mm') return String(Math.round(mm * 1000) / 1000);
  const inches = mm / MM_PER_INCH;
  const ticks = Math.abs(inches) * 64;
  if (Math.abs(ticks - Math.round(ticks)) < 64 * 5e-5) return formatLength(mm, unit, 64).replace(/"$/, '');
  return String(Math.round(inches * 10000) / 10000);
}
