// Weldments, the SolidWorks way: structural members are a profile (square
// tube, angle, a 2x4, a moulding ...) run along sketch lines, with mitred or
// butt corners, then trimmed, capped and gusseted. This file is the pure part:
// the profile library, where each member starts and stops, and the cut list.
// The solids are made in weldbuild.ts. All lengths are mm.

import type { FaceSig, Id } from './doc';
import { add, cross, dot, len, normalize, scale, sub, type Vec3 } from './quat';
import { reverseLoop } from './sketch/offset';
import { loopPoints, polygonArea, type Loop, type P2, type Region, type Seg } from './sketch/profiles';

// ---------------------------------------------------------------- features

interface WeldFeatBase {
  id: Id;
  name: string;
  suppressed?: boolean;
  hidden?: boolean;
}

export type ProfileStandard = 'ansi' | 'iso' | 'wood';

/** A structural member's cross-section: which library shape, and its sizes (editable, mm). */
export interface WeldProfile {
  std: ProfileStandard;
  type: string;
  /** The library size it started from, or 'Custom'. */
  size: string;
  dims: Record<string, number>;
}

/** Where the sketch line pierces the profile: the middle, or one of the corners and sides of its bounding box. */
export type Anchor = 'c' | 'tl' | 't' | 'tr' | 'l' | 'r' | 'bl' | 'b' | 'br';
export type CornerType = 'miter' | 'butt1' | 'butt2';

/** Weldment: marks the part as a weldment and switches on its cut list. First in the tree. */
export interface WeldmentFeature extends WeldFeatBase {
  type: 'weldment';
}

/** Structural Member: a profile along every line of the chosen sketches. */
export interface StructuralMemberFeature extends WeldFeatBase {
  type: 'structuralMember';
  profile: WeldProfile;
  /** The sketches whose lines are the path segments. */
  sketchIds: Id[];
  /** Path segments left out ("sketchId/entityId"). */
  exclude?: string[];
  corner: CornerType;
  /** Gap between members at the corners (room for the weld bead). */
  gap: number;
  /** Turn the profile about the line, degrees. */
  angle: number;
  /** Mirror the profile left to right. */
  mirror?: boolean;
  anchor: Anchor;
}

export type TrimType = 'trim' | 'miter' | 'butt1' | 'butt2';

/** Trim/Extend: cut members back to (or stretch them out to) another member or a flat face. */
export interface TrimExtendFeature extends WeldFeatBase {
  type: 'trimExtend';
  corner: TrimType;
  /** Members to trim (their keys). */
  bodies: string[];
  boundary: { t: 'body'; key: string } | { t: 'face'; sig: FaceSig } | null;
  gap: number;
}

/** End Cap: a plate closing the open end of a member. */
export interface EndCapFeature extends WeldFeatBase {
  type: 'endCap';
  ends: { key: string; end: 0 | 1 }[];
  thickness: number;
  /** Outward adds to the length; inward shortens the member so the length stays; internal sits inside the tube. */
  direction: 'outward' | 'inward' | 'internal';
  /** How far the plate's edge sits in from the outside of the member (internal: how far down the tube). */
  inset: number;
}

/** Gusset: a triangular or polygonal plate in the corner between two flat faces. */
export interface GussetFeature extends WeldFeatBase {
  type: 'gusset';
  faces: FaceSig[];
  profile: 'triangular' | 'polygonal';
  d1: number;
  d2: number;
  /** Polygonal: the height of the square lip at each tip. */
  d3: number;
  /** Cut off the inside corner, for the weld bead. */
  chamfer: number;
  thickness: number;
  /** Which side of the location the thickness goes to. */
  side: 'mid' | 'inner' | 'outer';
  /** Slide along the corner from the middle. */
  offset: number;
}

export type WeldFeature = WeldmentFeature | StructuralMemberFeature | TrimExtendFeature | EndCapFeature | GussetFeature;
export const WELD_TYPES = ['weldment', 'structuralMember', 'trimExtend', 'endCap', 'gusset'] as const;
export const isWeldFeature = (f: { type: string }): f is WeldFeature => (WELD_TYPES as readonly string[]).includes(f.type);

// ---------------------------------------------------------------- profile library

const IN = 25.4;

export interface ProfileSize {
  name: string;
  dims: Record<string, number>;
}

export interface ProfileType {
  std: ProfileStandard;
  type: string;
  /** Shown in the Type list. */
  label: string;
  /** Leads the cut list description, SolidWorks style ("TUBE, SQUARE"). */
  desc: string;
  /** The editable sizes, with their labels. */
  fields: [string, string][];
  /** Where the sketch line goes through unless told otherwise. */
  anchor: Anchor;
  sizes: ProfileSize[];
}

const inch = (name: string, dims: Record<string, number>): ProfileSize => ({ name, dims: Object.fromEntries(Object.entries(dims).map(([k, v]) => [k, v * IN])) });
const mm = (name: string, dims: Record<string, number>): ProfileSize => ({ name, dims });

const TUBE_FIELDS: [string, string][] = [
  ['w', 'Width'],
  ['h', 'Height'],
  ['t', 'Wall thickness'],
  ['r', 'Outside corner radius'],
];
const ANGLE_FIELDS: [string, string][] = [
  ['w', 'Leg 1'],
  ['h', 'Leg 2'],
  ['t', 'Thickness'],
];
const BEAM_FIELDS: [string, string][] = [
  ['h', 'Depth'],
  ['w', 'Flange width'],
  ['tw', 'Web thickness'],
  ['tf', 'Flange thickness'],
];
const BAR_FIELDS: [string, string][] = [
  ['w', 'Width'],
  ['h', 'Thickness'],
];
const BOARD_FIELDS: [string, string][] = [
  ['w', 'Thickness'],
  ['h', 'Width'],
];

/** The profiles that come with the app. Steel sizes are nominal catalogue sizes; every size can be edited. */
export const PROFILE_LIBRARY: ProfileType[] = [
  // ---- ANSI inch
  {
    std: 'ansi',
    type: 'squareTube',
    label: 'Square tube',
    desc: 'TUBE, SQUARE',
    fields: TUBE_FIELDS,
    anchor: 'c',
    sizes: [
      inch('1 x 1 x 0.125', { w: 1, h: 1, t: 0.125, r: 0.1875 }),
      inch('1.5 x 1.5 x 0.125', { w: 1.5, h: 1.5, t: 0.125, r: 0.1875 }),
      inch('2 x 2 x 0.125', { w: 2, h: 2, t: 0.125, r: 0.1875 }),
      inch('2 x 2 x 0.25', { w: 2, h: 2, t: 0.25, r: 0.375 }),
      inch('3 x 3 x 0.25', { w: 3, h: 3, t: 0.25, r: 0.375 }),
      inch('4 x 4 x 0.25', { w: 4, h: 4, t: 0.25, r: 0.375 }),
    ],
  },
  {
    std: 'ansi',
    type: 'rectTube',
    label: 'Rectangular tube',
    desc: 'TUBE, RECTANGULAR',
    fields: TUBE_FIELDS,
    anchor: 'c',
    sizes: [
      inch('2 x 1 x 0.125', { w: 2, h: 1, t: 0.125, r: 0.1875 }),
      inch('3 x 2 x 0.1875', { w: 3, h: 2, t: 0.1875, r: 0.28 }),
      inch('4 x 2 x 0.25', { w: 4, h: 2, t: 0.25, r: 0.375 }),
      inch('6 x 3 x 0.25', { w: 6, h: 3, t: 0.25, r: 0.375 }),
    ],
  },
  {
    std: 'ansi',
    type: 'pipe',
    label: 'Pipe',
    desc: 'PIPE, SCH 40,',
    fields: [
      ['d', 'Outside diameter'],
      ['t', 'Wall thickness'],
    ],
    anchor: 'c',
    sizes: [inch('0.5', { d: 0.84, t: 0.109 }), inch('0.75', { d: 1.05, t: 0.113 }), inch('1', { d: 1.315, t: 0.133 }), inch('1.5', { d: 1.9, t: 0.145 }), inch('2', { d: 2.375, t: 0.154 })],
  },
  {
    std: 'ansi',
    type: 'angle',
    label: 'Angle iron',
    desc: 'ANGLE',
    fields: ANGLE_FIELDS,
    anchor: 'c',
    sizes: [inch('1 x 1 x 0.125', { w: 1, h: 1, t: 0.125 }), inch('1.5 x 1.5 x 0.1875', { w: 1.5, h: 1.5, t: 0.1875 }), inch('2 x 2 x 0.25', { w: 2, h: 2, t: 0.25 }), inch('3 x 3 x 0.25', { w: 3, h: 3, t: 0.25 })],
  },
  {
    std: 'ansi',
    type: 'channel',
    label: 'C channel',
    desc: 'C CHANNEL',
    fields: BEAM_FIELDS,
    anchor: 'c',
    sizes: [inch('3 x 4.1', { h: 3, w: 1.41, tw: 0.17, tf: 0.273 }), inch('4 x 5.4', { h: 4, w: 1.584, tw: 0.184, tf: 0.296 }), inch('6 x 8.2', { h: 6, w: 1.92, tw: 0.2, tf: 0.343 })],
  },
  {
    std: 'ansi',
    type: 'ibeam',
    label: 'S section (I beam)',
    desc: 'S SECTION',
    fields: BEAM_FIELDS,
    anchor: 'c',
    sizes: [inch('3 x 5.7', { h: 3, w: 2.33, tw: 0.17, tf: 0.26 }), inch('4 x 7.7', { h: 4, w: 2.663, tw: 0.193, tf: 0.293 }), inch('6 x 12.5', { h: 6, w: 3.332, tw: 0.232, tf: 0.359 })],
  },
  {
    std: 'ansi',
    type: 'flatBar',
    label: 'Flat bar',
    desc: 'FLAT BAR',
    fields: BAR_FIELDS,
    anchor: 'c',
    sizes: [inch('1 x 0.125', { w: 1, h: 0.125 }), inch('1.5 x 0.25', { w: 1.5, h: 0.25 }), inch('2 x 0.25', { w: 2, h: 0.25 }), inch('3 x 0.375', { w: 3, h: 0.375 })],
  },
  {
    std: 'ansi',
    type: 'roundBar',
    label: 'Round bar',
    desc: 'ROUND BAR',
    fields: [['d', 'Diameter']],
    anchor: 'c',
    sizes: [inch('0.5', { d: 0.5 }), inch('0.75', { d: 0.75 }), inch('1', { d: 1 })],
  },
  // ---- ISO metric
  {
    std: 'iso',
    type: 'squareTube',
    label: 'Square tube',
    desc: 'TUBE, SQUARE',
    fields: TUBE_FIELDS,
    anchor: 'c',
    sizes: [
      mm('20 x 20 x 2', { w: 20, h: 20, t: 2, r: 3 }),
      mm('30 x 30 x 2.6', { w: 30, h: 30, t: 2.6, r: 3.9 }),
      mm('40 x 40 x 4', { w: 40, h: 40, t: 4, r: 6 }),
      mm('50 x 50 x 5', { w: 50, h: 50, t: 5, r: 7.5 }),
      mm('80 x 80 x 5', { w: 80, h: 80, t: 5, r: 7.5 }),
    ],
  },
  {
    std: 'iso',
    type: 'rectTube',
    label: 'Rectangular tube',
    desc: 'TUBE, RECTANGULAR',
    fields: TUBE_FIELDS,
    anchor: 'c',
    sizes: [mm('50 x 30 x 2.6', { w: 50, h: 30, t: 2.6, r: 3.9 }), mm('60 x 40 x 3.2', { w: 60, h: 40, t: 3.2, r: 4.8 }), mm('80 x 40 x 4', { w: 80, h: 40, t: 4, r: 6 }), mm('120 x 80 x 8', { w: 120, h: 80, t: 8, r: 12 })],
  },
  {
    std: 'iso',
    type: 'pipe',
    label: 'Pipe',
    desc: 'PIPE',
    fields: [
      ['d', 'Outside diameter'],
      ['t', 'Wall thickness'],
    ],
    anchor: 'c',
    sizes: [mm('21.3 x 2.3', { d: 21.3, t: 2.3 }), mm('26.9 x 2.3', { d: 26.9, t: 2.3 }), mm('33.7 x 4', { d: 33.7, t: 4 }), mm('48.3 x 3.2', { d: 48.3, t: 3.2 })],
  },
  {
    std: 'iso',
    type: 'angle',
    label: 'Angle iron',
    desc: 'ANGLE',
    fields: ANGLE_FIELDS,
    anchor: 'c',
    sizes: [mm('20 x 20 x 3', { w: 20, h: 20, t: 3 }), mm('35 x 35 x 5', { w: 35, h: 35, t: 5 }), mm('50 x 50 x 5', { w: 50, h: 50, t: 5 }), mm('75 x 75 x 8', { w: 75, h: 75, t: 8 })],
  },
  {
    std: 'iso',
    type: 'channel',
    label: 'C channel',
    desc: 'C CHANNEL',
    fields: BEAM_FIELDS,
    anchor: 'c',
    sizes: [mm('80 x 8', { h: 80, w: 45, tw: 6, tf: 8 }), mm('100 x 8.5', { h: 100, w: 50, tw: 6, tf: 8.5 }), mm('120 x 9', { h: 120, w: 55, tw: 7, tf: 9 })],
  },
  {
    std: 'iso',
    type: 'ibeam',
    label: 'I beam',
    desc: 'SB BEAM',
    fields: BEAM_FIELDS,
    anchor: 'c',
    sizes: [mm('80 x 6', { h: 80, w: 42, tw: 3.9, tf: 5.9 }), mm('100 x 8', { h: 100, w: 50, tw: 4.5, tf: 6.8 }), mm('120 x 12', { h: 120, w: 58, tw: 5.1, tf: 7.7 })],
  },
  {
    std: 'iso',
    type: 'flatBar',
    label: 'Flat bar',
    desc: 'FLAT BAR',
    fields: BAR_FIELDS,
    anchor: 'c',
    sizes: [mm('20 x 3', { w: 20, h: 3 }), mm('30 x 5', { w: 30, h: 5 }), mm('40 x 5', { w: 40, h: 5 }), mm('50 x 6', { w: 50, h: 6 })],
  },
  {
    std: 'iso',
    type: 'roundBar',
    label: 'Round bar',
    desc: 'ROUND BAR',
    fields: [['d', 'Diameter']],
    anchor: 'c',
    sizes: [mm('10', { d: 10 }), mm('16', { d: 16 }), mm('20', { d: 20 })],
  },
  // ---- wood
  {
    std: 'wood',
    type: 'lumber',
    label: 'Dimensional lumber',
    desc: 'LUMBER',
    fields: BOARD_FIELDS,
    anchor: 'c',
    sizes: [
      inch('1x2', { w: 0.75, h: 1.5 }),
      inch('1x3', { w: 0.75, h: 2.5 }),
      inch('1x4', { w: 0.75, h: 3.5 }),
      inch('1x6', { w: 0.75, h: 5.5 }),
      inch('2x2', { w: 1.5, h: 1.5 }),
      inch('2x3', { w: 1.5, h: 2.5 }),
      inch('2x4', { w: 1.5, h: 3.5 }),
      inch('2x6', { w: 1.5, h: 5.5 }),
      inch('2x8', { w: 1.5, h: 7.25 }),
      inch('4x4', { w: 3.5, h: 3.5 }),
    ],
  },
  {
    std: 'wood',
    type: 'faceFrame',
    label: 'Face frame stock',
    desc: 'FACE FRAME',
    fields: BOARD_FIELDS,
    anchor: 'c',
    sizes: [
      inch('3/4 x 1-1/2', { w: 0.75, h: 1.5 }),
      inch('3/4 x 1-3/4', { w: 0.75, h: 1.75 }),
      inch('3/4 x 2', { w: 0.75, h: 2 }),
      inch('3/4 x 2-1/4', { w: 0.75, h: 2.25 }),
      inch('3/4 x 3', { w: 0.75, h: 3 }),
      mm('19 x 38', { w: 19, h: 38 }),
      mm('19 x 45', { w: 19, h: 45 }),
      mm('19 x 50', { w: 19, h: 50 }),
    ],
  },
  {
    std: 'wood',
    type: 'quarterRound',
    label: 'Moulding: quarter round',
    desc: 'QUARTER ROUND',
    fields: [['r', 'Radius']],
    anchor: 'bl',
    sizes: [inch('1/2', { r: 0.5 }), inch('3/4', { r: 0.75 }), mm('12', { r: 12 }), mm('19', { r: 19 })],
  },
  {
    std: 'wood',
    type: 'cove',
    label: 'Moulding: cove',
    desc: 'COVE',
    fields: [['s', 'Size']],
    anchor: 'bl',
    sizes: [inch('1/2', { s: 0.5 }), inch('3/4', { s: 0.75 }), mm('19', { s: 19 })],
  },
  {
    std: 'wood',
    type: 'halfRound',
    label: 'Moulding: half round',
    desc: 'HALF ROUND',
    fields: [
      ['w', 'Width'],
      ['h', 'Height'],
    ],
    anchor: 'b',
    sizes: [inch('1/4 x 1/2', { w: 0.5, h: 0.25 }), inch('1/2 x 1', { w: 1, h: 0.5 }), mm('10 x 20', { w: 20, h: 10 })],
  },
  {
    std: 'wood',
    type: 'chamferStrip',
    label: 'Moulding: chamfer strip',
    desc: 'CHAMFER STRIP',
    fields: [['s', 'Size']],
    anchor: 'bl',
    sizes: [inch('1/2', { s: 0.5 }), inch('3/4', { s: 0.75 }), mm('19', { s: 19 })],
  },
  {
    std: 'wood',
    type: 'baseboard',
    label: 'Moulding: baseboard',
    desc: 'BASEBOARD',
    fields: BOARD_FIELDS,
    anchor: 'bl',
    sizes: [inch('9/16 x 3-1/4', { w: 0.5625, h: 3.25 }), inch('9/16 x 5-1/4', { w: 0.5625, h: 5.25 }), mm('15 x 90', { w: 15, h: 90 })],
  },
  {
    std: 'wood',
    type: 'casing',
    label: 'Moulding: casing',
    desc: 'CASING',
    fields: BOARD_FIELDS,
    anchor: 'bl',
    sizes: [inch('11/16 x 2-1/4', { w: 0.6875, h: 2.25 }), inch('11/16 x 3-1/4', { w: 0.6875, h: 3.25 }), mm('18 x 70', { w: 18, h: 70 })],
  },
  {
    std: 'wood',
    type: 'crown',
    label: 'Moulding: crown',
    desc: 'CROWN',
    fields: [
      ['w', 'Projection (out from the wall)'],
      ['h', 'Drop (down the wall)'],
      ['t', 'Thickness'],
    ],
    anchor: 'tl',
    sizes: [inch('2-1/4', { w: 1.5, h: 1.75, t: 0.5625 }), inch('3-5/8', { w: 2.25, h: 2.875, t: 0.5625 }), inch('4-5/8', { w: 3, h: 3.5, t: 0.625 }), mm('70', { w: 45, h: 54, t: 15 })],
  },
];

export const STANDARD_LABEL: Record<ProfileStandard, string> = { ansi: 'ANSI inch', iso: 'ISO', wood: 'Wood' };

export const profileTypes = (std: ProfileStandard): ProfileType[] => PROFILE_LIBRARY.filter((t) => t.std === std);
export const profileType = (p: Pick<WeldProfile, 'std' | 'type'>): ProfileType | undefined => PROFILE_LIBRARY.find((t) => t.std === p.std && t.type === p.type) ?? PROFILE_LIBRARY.find((t) => t.type === p.type);

/** A library profile, ready to put in a feature. */
export function libraryProfile(std: ProfileStandard, type?: string, size?: string): WeldProfile {
  const t = PROFILE_LIBRARY.find((x) => x.std === std && x.type === type) ?? profileTypes(std)[0];
  const s = t.sizes.find((x) => x.name === size) ?? t.sizes[0];
  return { std: t.std, type: t.type, size: s.name, dims: { ...s.dims } };
}

/** "TUBE, SQUARE 2 x 2 x 0.25" for a library size; the sizes spelled out for a custom one. */
export function profileDescription(p: WeldProfile, fmt: (mm: number) => string = (v) => String(Math.round(v * 100) / 100)): string {
  const t = profileType(p);
  if (!t) return p.type;
  const lib = t.sizes.find((s) => s.name === p.size);
  const same = lib && Object.keys(lib.dims).every((k) => Math.abs(lib.dims[k] - (p.dims[k] ?? NaN)) < 1e-6);
  if (same) return `${t.desc} ${p.size}`;
  const shown = t.fields.filter(([k]) => k !== 'r').map(([k]) => fmt(p.dims[k] ?? 0));
  return `${t.desc} ${shown.join(' x ')}`;
}

// ---------------------------------------------------------------- profile shapes

let segN = 0;
const sid = () => `w${(segN = (segN + 1) % 1e9)}`;
const line = (a: P2, b: P2): Seg => ({ type: 'line', a, b, id: sid() });
/** Arc about c from angle a0 to a1 (radians; a1 < a0 runs clockwise). */
const arc = (c: P2, r: number, a0: number, a1: number): Seg => {
  const at = (t: number): P2 => [c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)];
  return { type: 'arc', a: at(a0), b: at(a1), mid: at((a0 + a1) / 2), c, r, id: sid() };
};
const poly = (pts: P2[]): Loop => ({ closed: true, segs: pts.map((p, i) => line(p, pts[(i + 1) % pts.length])) });
const circle = (r: number): Loop => ({ closed: true, segs: [{ type: 'circle', c: [0, 0], r, id: sid() }] });

/** A rectangle about the origin, counter-clockwise, with rounded corners when r > 0. */
function roundRect(w: number, h: number, r: number): Loop {
  const x = w / 2;
  const y = h / 2;
  const rr = Math.max(0, Math.min(r, x - 1e-6, y - 1e-6));
  if (rr < 1e-6)
    return poly([
      [-x, -y],
      [x, -y],
      [x, y],
      [-x, y],
    ]);
  const H = Math.PI / 2;
  return {
    closed: true,
    segs: [
      line([-x + rr, -y], [x - rr, -y]),
      arc([x - rr, -y + rr], rr, -H, 0),
      line([x, -y + rr], [x, y - rr]),
      arc([x - rr, y - rr], rr, 0, H),
      line([x - rr, y], [-x + rr, y]),
      arc([-x + rr, y - rr], rr, H, 2 * H),
      line([-x, y - rr], [-x, -y + rr]),
      arc([-x + rr, -y + rr], rr, 2 * H, 3 * H),
    ],
  };
}

function rawRegion(p: WeldProfile): Region {
  const d = (k: string, def = 1): number => {
    const v = p.dims[k];
    return Number.isFinite(v) && v > 0 ? v : def;
  };
  const solid = (outer: Loop): Region => ({ outer, holes: [] });
  switch (p.type) {
    case 'squareTube':
    case 'rectTube': {
      const w = d('w');
      const h = d('h');
      const t = Math.min(d('t'), Math.min(w, h) / 2 - 0.01);
      const r = p.dims.r ?? 0;
      return { outer: roundRect(w, h, r), holes: [roundRect(w - 2 * t, h - 2 * t, Math.max(0, r - t))] };
    }
    case 'pipe': {
      const r = d('d') / 2;
      const t = Math.min(d('t'), r - 0.01);
      return { outer: circle(r), holes: [circle(r - t)] };
    }
    case 'roundBar':
      return solid(circle(d('d') / 2));
    case 'angle': {
      const w = d('w');
      const h = d('h');
      const t = Math.min(d('t'), w - 0.01, h - 0.01);
      return solid(
        poly([
          [0, 0],
          [w, 0],
          [w, t],
          [t, t],
          [t, h],
          [0, h],
        ]),
      );
    }
    case 'channel': {
      const h = d('h');
      const w = d('w');
      const tw = Math.min(d('tw'), w - 0.01);
      const tf = Math.min(d('tf'), h / 2 - 0.01);
      return solid(
        poly([
          [0, 0],
          [w, 0],
          [w, tf],
          [tw, tf],
          [tw, h - tf],
          [w, h - tf],
          [w, h],
          [0, h],
        ]),
      );
    }
    case 'ibeam': {
      const h = d('h');
      const w = d('w');
      const tw = Math.min(d('tw'), w - 0.01);
      const tf = Math.min(d('tf'), h / 2 - 0.01);
      const a = (w - tw) / 2;
      return solid(
        poly([
          [0, 0],
          [w, 0],
          [w, tf],
          [w - a, tf],
          [w - a, h - tf],
          [w, h - tf],
          [w, h],
          [0, h],
          [0, h - tf],
          [a, h - tf],
          [a, tf],
          [0, tf],
        ]),
      );
    }
    case 'quarterRound': {
      const r = d('r');
      return solid({ closed: true, segs: [line([0, 0], [r, 0]), arc([0, 0], r, 0, Math.PI / 2), line([0, r], [0, 0])] });
    }
    case 'cove': {
      const s = d('s');
      const lip = s * 0.15;
      const r = s - lip;
      return solid({ closed: true, segs: [line([0, 0], [s, 0]), line([s, 0], [s, lip]), arc([s, s], r, -Math.PI / 2, -Math.PI), line([lip, s], [0, s]), line([0, s], [0, 0])] });
    }
    case 'halfRound': {
      const w = d('w');
      const h = Math.min(d('h'), w / 2);
      const r = (h * h + (w / 2) * (w / 2)) / (2 * h);
      const c: P2 = [0, h - r];
      const a0 = Math.atan2(-c[1], w / 2);
      return solid({ closed: true, segs: [line([-w / 2, 0], [w / 2, 0]), arc(c, r, a0, Math.PI - a0)] });
    }
    case 'chamferStrip': {
      const s = d('s');
      return solid(
        poly([
          [0, 0],
          [s, 0],
          [0, s],
        ]),
      );
    }
    case 'baseboard': {
      const t = d('w');
      const h = d('h');
      return solid(
        poly([
          [0, 0],
          [t, 0],
          [t, h - t * 0.6],
          [t * 0.4, h],
          [0, h],
        ]),
      );
    }
    case 'casing': {
      const t = d('w');
      const w = d('h');
      return solid(
        poly([
          [0, 0],
          [w, 0],
          [w, t * 0.45],
          [w - t * 0.55, t],
          [t * 0.4, t],
          [0, t * 0.6],
        ]),
      );
    }
    case 'crown': {
      const w = d('w');
      const h = d('h');
      const t = Math.min(d('t'), w * 0.45, h * 0.45);
      // Sprung against the wall (x = 0) and the ceiling (y = 0), hanging down.
      return solid(
        poly([
          [0, -h],
          [t, -h],
          [w, -t],
          [w, 0],
          [w - t, 0],
          [0, -h + t],
        ]),
      );
    }
    case 'faceFrame':
      // The wide face lies in the sketch plane, the way a face frame is drawn.
      return solid(roundRect(d('h'), d('w'), 0));
    default: {
      // Boards: lumber and flat bar.
      return solid(roundRect(d('w'), d('h'), 0));
    }
  }
}

const moveSeg = (s: Seg, dx: number, dy: number): Seg => {
  const m = (q: P2): P2 => [q[0] + dx, q[1] + dy];
  switch (s.type) {
    case 'line':
      return { ...s, a: m(s.a), b: m(s.b) };
    case 'arc':
      return { ...s, a: m(s.a), b: m(s.b), mid: m(s.mid), c: m(s.c) };
    case 'circle':
    case 'ellipse':
      return { ...s, c: m(s.c) };
    case 'spline':
      return { ...s, pts: s.pts.map(m) };
  }
};
const moveLoop = (l: Loop, dx: number, dy: number): Loop => ({ closed: l.closed, segs: l.segs.map((s) => moveSeg(s, dx, dy)) });

/** Mirror left to right (and turn the loop round so it still runs the same way). */
const flipLoop = (l: Loop): Loop => {
  const m = (q: P2): P2 => [-q[0], q[1]];
  const segs = l.segs.map((s): Seg => {
    switch (s.type) {
      case 'line':
        return { ...s, a: m(s.a), b: m(s.b) };
      case 'arc':
        return { ...s, a: m(s.a), b: m(s.b), mid: m(s.mid), c: m(s.c) };
      case 'circle':
        return { ...s, c: m(s.c) };
      case 'ellipse':
        return { ...s, c: m(s.c), rot: Math.PI - s.rot };
      case 'spline':
        return { ...s, pts: s.pts.map(m) };
    }
  });
  return reverseLoop({ closed: l.closed, segs });
};

export interface ProfileShape {
  region: Region;
  /** Points round the outside, for working out where cuts land. */
  outline: P2[];
  /** Bounding box of the outside, [minX, minY, maxX, maxY]. */
  box: [number, number, number, number];
}

/** The cross-section, placed so the sketch line goes through the anchor point (0, 0). */
export function profileShape(p: WeldProfile, anchor: Anchor = 'c', mirror = false): ProfileShape {
  let raw = rawRegion(p);
  if (mirror) raw = { outer: flipLoop(raw.outer), holes: raw.holes.map(flipLoop) };
  const pts = loopPoints(raw.outer);
  const xs = pts.map((q) => q[0]);
  const ys = pts.map((q) => q[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const ax = anchor.includes('l') ? x0 : anchor.includes('r') ? x1 : (x0 + x1) / 2;
  const ay = anchor.includes('b') ? y0 : anchor.includes('t') ? y1 : (y0 + y1) / 2;
  const region: Region = { outer: moveLoop(raw.outer, -ax, -ay), holes: raw.holes.map((h) => moveLoop(h, -ax, -ay)) };
  let outline = pts.map((q): P2 => [q[0] - ax, q[1] - ay]);
  // Counter-clockwise, so "inward" is always to the left.
  if (polygonArea(outline) < 0) outline = outline.reverse();
  return { region, outline, box: [x0 - ax, y0 - ay, x1 - ax, y1 - ay] };
}

// ---------------------------------------------------------------- members along the path

/** One sketch line a member follows, in part space. `n` is the sketch plane's normal. */
export interface PathSeg {
  key: string;
  a: Vec3;
  b: Vec3;
  n: Vec3;
}

/** A flat cut: everything on the side `n` points to is removed. */
export interface CutPlane {
  p: Vec3;
  n: Vec3;
}

export interface MemberGeom {
  key: string;
  /** The line the member follows, from a to b. */
  a: Vec3;
  b: Vec3;
  u: Vec3;
  /** The profile's own x and y directions (x × y = u). */
  x: Vec3;
  y: Vec3;
  /** Cuts at the start (a) and the end (b). None = a square end right at the point. */
  ends: [CutPlane[], CutPlane[]];
}

export interface MemberOptions {
  outline: P2[];
  corner: CornerType;
  gap: number;
  /** Degrees about the line. */
  angle: number;
}

const TOL = 0.01;
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => add(a, scale(sub(b, a), t));

/** The outline points as offsets from the member's line. */
export const offsets = (m: Pick<MemberGeom, 'x' | 'y'>, outline: P2[]): Vec3[] => outline.map((q) => add(scale(m.x, q[0]), scale(m.y, q[1])));

function memberFrame(a: Vec3, b: Vec3, n: Vec3, o: Pick<MemberOptions, 'angle'>): Pick<MemberGeom, 'u' | 'x' | 'y'> {
  const u = normalize(sub(b, a));
  let x0 = cross(n, u);
  if (len(x0) < 1e-6) x0 = cross(Math.abs(u[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], u);
  x0 = normalize(x0);
  const y0 = normalize(cross(u, x0));
  const t = (o.angle * Math.PI) / 180;
  const x = add(scale(x0, Math.cos(t)), scale(y0, Math.sin(t)));
  const y = add(scale(x0, -Math.sin(t)), scale(y0, Math.cos(t)));
  return { u, x, y };
}

/** The cut where member R stops against the side of member T (R runs in direction `dR` away from the joint at `node`, which is on T's line). */
export function buttPlane(node: Vec3, dR: Vec3, T: Pick<MemberGeom, 'u' | 'x' | 'y'>, outlineT: P2[], gap: number): CutPlane {
  const m0 = sub(dR, scale(T.u, dot(dR, T.u)));
  if (len(m0) < 1e-6) return { p: add(node, scale(dR, gap / 2)), n: scale(dR, -1) };
  const m = normalize(m0);
  const s = Math.max(...offsets(T, outlineT).map((q) => dot(q, m)));
  return { p: add(node, scale(m, s + gap)), n: scale(m, -1) };
}

/** The two cuts of a mitre between members running away from `node` in directions d1 and d2. */
export function miterPlanes(node: Vec3, d1: Vec3, d2: Vec3, gap: number): [CutPlane, CutPlane] {
  const n1 = normalize(sub(d2, d1));
  const n2 = scale(n1, -1);
  return [
    { p: sub(node, scale(n1, gap / 2)), n: n1 },
    { p: sub(node, scale(n2, gap / 2)), n: n2 },
  ];
}

/**
 * Lay members along the path segments. Segments that share an end point meet
 * in a corner (mitred, or butted with one running through); a segment that
 * ends part-way along another stops against its side.
 */
export function layoutMembers(segs: PathSeg[], o: MemberOptions): MemberGeom[] {
  const live = segs.filter((s) => len(sub(s.b, s.a)) > TOL);
  const nodes: Vec3[] = [];
  const nodeOf = (p: Vec3): number => {
    const i = nodes.findIndex((q) => len(sub(q, p)) < TOL);
    if (i >= 0) return i;
    nodes.push(p);
    return nodes.length - 1;
  };
  const ends = live.map((s) => [nodeOf(s.a), nodeOf(s.b)] as [number, number]);
  const at: number[][] = nodes.map(() => []);
  ends.forEach(([a, b], i) => {
    at[a].push(i);
    at[b].push(i);
  });
  const deg = (n: number) => at[n].length;
  const otherEnd = (s: number, n: number) => (ends[s][0] === n ? ends[s][1] : ends[s][0]);

  // Walk each chain end to end so the members all face the same way round.
  const flip: boolean[] = live.map(() => false);
  const chainIdx: number[] = live.map(() => 0);
  const seen: boolean[] = live.map(() => false);
  for (let i = 0; i < live.length; i++) {
    if (seen[i]) continue;
    let start = i;
    let node = ends[i][0];
    for (let guard = 0; guard <= live.length && deg(node) === 2; guard++) {
      const prev = at[node].find((s) => s !== start);
      if (prev === undefined || prev === i || seen[prev]) break;
      start = prev;
      node = otherEnd(prev, node);
    }
    const chain: number[] = [];
    let s = start;
    let n = node;
    for (;;) {
      seen[s] = true;
      flip[s] = ends[s][0] !== n;
      chain.push(s);
      const next = otherEnd(s, n);
      if (deg(next) !== 2) break;
      const ns = at[next].find((q) => q !== s);
      if (ns === undefined || seen[ns]) break;
      s = ns;
      n = next;
    }
    const lastNode = otherEnd(chain[chain.length - 1], flip[chain[chain.length - 1]] ? ends[chain[chain.length - 1]][1] : ends[chain[chain.length - 1]][0]);
    const closed = chain.length > 2 && lastNode === node;
    if (closed) {
      // Closed outline: go round clockwise (seen from the sketch side) so the profile's +x points outward.
      const nrm = live[chain[0]].n;
      const pts = chain.map((c) => nodes[flip[c] ? ends[c][1] : ends[c][0]]);
      let area: Vec3 = [0, 0, 0];
      for (let k = 0; k < pts.length; k++) area = add(area, cross(pts[k], pts[(k + 1) % pts.length]));
      if (dot(area, nrm) > 0) {
        chain.reverse();
        for (const c of chain) flip[c] = !flip[c];
      }
    }
    chain.forEach((c, k) => (chainIdx[c] = k));
  }

  const members: MemberGeom[] = live.map((s, i) => {
    const a = nodes[flip[i] ? ends[i][1] : ends[i][0]];
    const b = nodes[flip[i] ? ends[i][0] : ends[i][1]];
    return { key: s.key, a, b, ...memberFrame(a, b, s.n, o), ends: [[], []] };
  });

  interface End {
    m: number;
    end: 0 | 1;
    /** Direction into the member, away from the joint. */
    d: Vec3;
  }
  const endAt = (m: number, node: number): End => {
    const end: 0 | 1 = len(sub(members[m].a, nodes[node])) < TOL ? 0 : 1;
    return { m, end, d: end === 0 ? members[m].u : scale(members[m].u, -1) };
  };
  const put = (e: End, ...planes: CutPlane[]) => members[e.m].ends[e.end].push(...planes);
  const buttOn = (r: End, t: number, node: Vec3) => put(r, buttPlane(node, r.d, members[t], o.outline, o.gap));
  const corner = (e1: End, e2: End, node: Vec3) => {
    const collinear = len(cross(e1.d, e2.d)) < 1e-6;
    if (o.corner === 'miter' || collinear) {
      const [p1, p2] = miterPlanes(node, e1.d, e2.d, o.gap);
      put(e1, p1);
      put(e2, p2);
      return;
    }
    // Butt: every other member runs through at both its ends (so stiles run through and rails fit between).
    const even = (e: End) => chainIdx[e.m] % 2 === 0;
    let through = o.corner === 'butt1' ? (even(e1) ? e1 : e2) : even(e1) ? e2 : e1;
    if (even(e1) === even(e2)) through = o.corner === 'butt1' ? e1 : e2;
    const trimmed = through === e1 ? e2 : e1;
    buttOn(trimmed, through.m, node);
    // The through member runs on to cover the full width of the other.
    const ext = Math.max(...offsets(members[trimmed.m], o.outline).map((q) => -dot(q, through.d)));
    put(through, { p: sub(node, scale(through.d, ext)), n: scale(through.d, -1) });
  };

  nodes.forEach((node, ni) => {
    const E = at[ni].map((m) => endAt(m, ni)).sort((p, q) => chainIdx[p.m] - chainIdx[q.m] || p.m - q.m);
    // A member passing straight through this point (the point is part-way along it): everything here stops against its side.
    const through = members.findIndex((m, mi) => {
      if (at[ni].includes(mi)) return false;
      const L = len(sub(m.b, m.a));
      const t = dot(sub(node, m.a), m.u);
      return t > TOL && t < L - TOL && len(sub(node, lerp(m.a, m.b, t / L))) < TOL;
    });
    if (through >= 0) {
      for (const e of E) buttOn(e, through, node);
      return;
    }
    if (E.length < 2) return;
    if (E.length === 2) {
      corner(E[0], E[1], node);
      return;
    }
    // Three or more: a pair in line runs through (or the first two make the corner), the rest stop against them.
    let pair: [End, End] | null = null;
    for (let i = 0; i < E.length && !pair; i++) for (let j = i + 1; j < E.length && !pair; j++) if (len(add(E[i].d, E[j].d)) < 1e-6) pair = [E[i], E[j]];
    const main: [End, End] = pair ?? [E[0], E[1]];
    corner(main[0], main[1], node);
    for (const e of E) {
      if (e === main[0] || e === main[1]) continue;
      buttOn(e, main[0].m, node);
      if (!pair) buttOn(e, main[1].m, node);
    }
  });
  return members;
}

export interface MemberSize {
  /** Overall length of the piece: what to cut the stock to. */
  length: number;
  /** End cut angles, degrees off square (0 = square, 45 = a mitre for a right-angle corner). */
  angle1: number;
  angle2: number;
  /** How far along the line the stock has to reach to cover every cut. */
  t0: number;
  t1: number;
}

/** Where a member's cuts leave it: its overall length and end angles. */
export function memberSize(m: MemberGeom, outline: P2[]): MemberSize {
  const L = len(sub(m.b, m.a));
  const offs = offsets(m, outline);
  let lo = Infinity;
  let hi = -Infinity;
  let t0 = Infinity;
  let t1 = -Infinity;
  const planes = [...m.ends[0], ...m.ends[1]];
  for (const q of offs) {
    let qlo = m.ends[0].length ? -Infinity : 0;
    let qhi = m.ends[1].length ? Infinity : L;
    for (const pl of planes) {
      const den = dot(m.u, pl.n);
      if (Math.abs(den) < 1e-9) continue;
      const t = dot(sub(pl.p, add(m.a, q)), pl.n) / den;
      if (den < 0) qlo = Math.max(qlo, t);
      else qhi = Math.min(qhi, t);
      t0 = Math.min(t0, t);
      t1 = Math.max(t1, t);
    }
    if (!Number.isFinite(qlo)) qlo = 0;
    if (!Number.isFinite(qhi)) qhi = L;
    lo = Math.min(lo, qlo);
    hi = Math.max(hi, qhi);
  }
  const ang = (list: CutPlane[]): number => (list.length ? Math.round((Math.acos(Math.min(1, Math.abs(dot(list[0].n, m.u)))) * 180) / Math.PI * 100) / 100 : 0);
  return { length: Math.max(0, hi - lo), angle1: ang(m.ends[0]), angle2: ang(m.ends[1]), t0: Math.min(0, lo, m.ends[0].length ? t0 : 0), t1: Math.max(L, hi, m.ends[1].length ? t1 : L) };
}

// ---------------------------------------------------------------- trim / extend

/** The point on m's line nearest to T's line (and the matching point on T's). Null when they are parallel. */
export function axisMeet(m: Pick<MemberGeom, 'a' | 'u'>, T: Pick<MemberGeom, 'a' | 'u'>): { onM: Vec3; onT: Vec3 } | null {
  const w = sub(m.a, T.a);
  const b = dot(m.u, T.u);
  const d = dot(m.u, w);
  const e = dot(T.u, w);
  const den = 1 - b * b;
  if (den < 1e-9) return null;
  const s = (b * e - d) / den;
  const t = (e - b * d) / den;
  return { onM: add(m.a, scale(m.u, s)), onT: add(T.a, scale(T.u, t)) };
}

/** Which end of a member is nearer to a point. */
export const nearEnd = (m: Pick<MemberGeom, 'a' | 'b'>, p: Vec3): 0 | 1 => (len(sub(m.a, p)) <= len(sub(m.b, p)) ? 0 : 1);

/** Give one end of a member a new cut, moving its end point there. */
function withEnd(m: MemberGeom, end: 0 | 1, node: Vec3, planes: CutPlane[]): MemberGeom {
  const ends: [CutPlane[], CutPlane[]] = end === 0 ? [planes, m.ends[1]] : [m.ends[0], planes];
  return end === 0 ? { ...m, a: node, ends } : { ...m, b: node, ends };
}

/** End Trim: stop (or stretch) R at the side of T. */
export function trimToMember(R: MemberGeom, T: MemberGeom, outlineT: P2[], gap: number): MemberGeom {
  const x = axisMeet(R, T);
  if (!x) throw new Error('These two members run the same way, so one cannot be trimmed to the other.');
  const end = nearEnd(R, x.onM);
  const d = end === 0 ? R.u : scale(R.u, -1);
  return withEnd(R, end, x.onM, [buttPlane(x.onT, d, T, outlineT, gap)]);
}

/** End Miter between two members from different Structural Member features. */
export function miterMembers(A: MemberGeom, B: MemberGeom, gap: number): [MemberGeom, MemberGeom] {
  const x = axisMeet(A, B);
  if (!x) throw new Error('These two members run the same way, so they cannot be mitred.');
  const ea = nearEnd(A, x.onM);
  const eb = nearEnd(B, x.onT);
  const da = ea === 0 ? A.u : scale(A.u, -1);
  const db = eb === 0 ? B.u : scale(B.u, -1);
  const node = scale(add(x.onM, x.onT), 0.5);
  const [pa, pb] = miterPlanes(node, da, db, gap);
  return [withEnd(A, ea, x.onM, [pa]), withEnd(B, eb, x.onT, [pb])];
}

/** Stop (or stretch) a member at a flat face or plane. */
export function trimToPlane(R: MemberGeom, p: Vec3, n0: Vec3, gap: number): MemberGeom {
  const den = dot(R.u, n0);
  if (Math.abs(den) < 1e-6) throw new Error('The member runs along that face, so it cannot be trimmed to it.');
  const t = dot(sub(p, R.a), n0) / den;
  const X = add(R.a, scale(R.u, t));
  const end = nearEnd(R, X);
  const d = end === 0 ? R.u : scale(R.u, -1);
  const n = dot(d, n0) < 0 ? n0 : scale(n0, -1);
  return withEnd(R, end, X, [{ p: sub(X, scale(n, gap)), n }]);
}

/** The cut at an end, or the square one a free end has. */
export function endPlane(m: MemberGeom, end: 0 | 1): CutPlane {
  return m.ends[end][0] ?? (end === 0 ? { p: m.a, n: scale(m.u, -1) } : { p: m.b, n: m.u });
}

/** Which member a picked point (the middle of a face or edge) belongs to. */
export function memberAt<T extends { geom: MemberGeom; outline: P2[] }>(items: T[], p: Vec3): T | null {
  let best: T | null = null;
  let bestD = Infinity;
  for (const it of items) {
    const m = it.geom;
    const size = memberSize(m, it.outline);
    const rel = sub(p, m.a);
    const t = dot(rel, m.u);
    if (t < size.t0 - 0.5 || t > size.t1 + 0.5) continue;
    const off = sub(rel, scale(m.u, t));
    const [px, py] = [dot(off, m.x), dot(off, m.y)];
    const xs = it.outline.map((q) => q[0]);
    const ys = it.outline.map((q) => q[1]);
    if (px < Math.min(...xs) - 0.5 || px > Math.max(...xs) + 0.5 || py < Math.min(...ys) - 0.5 || py > Math.max(...ys) + 0.5) continue;
    // Prefer the member whose outside the point sits on.
    const d = Math.min(...it.outline.map((q, i) => segDist([px, py], q, it.outline[(i + 1) % it.outline.length])));
    if (d < bestD) {
      bestD = d;
      best = it;
    }
  }
  return best;
}

function segDist(p: P2, a: P2, b: P2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
}

/** Which end of which member a picked flat face is. */
export function memberEndAt<T extends { geom: MemberGeom; outline: P2[] }>(items: T[], face: FaceSig): { item: T; end: 0 | 1 } | null {
  if (face.kind !== 'plane') return null;
  let best: { item: T; end: 0 | 1 } | null = null;
  let bestD = Infinity;
  for (const it of items)
    for (const end of [0, 1] as const) {
      const pl = endPlane(it.geom, end);
      if (dot(pl.n, face.n) < 0.999) continue;
      if (Math.abs(dot(sub(face.p, pl.p), pl.n)) > 0.05) continue;
      const rel = sub(face.p, it.geom.a);
      const off = sub(rel, scale(it.geom.u, dot(rel, it.geom.u)));
      const r = Math.max(...it.outline.map((q) => Math.hypot(q[0], q[1])));
      const d = len(off);
      if (d <= r + 0.5 && d < bestD) {
        bestD = d;
        best = { item: it, end };
      }
    }
  return best;
}

// ---------------------------------------------------------------- gussets

export interface GussetGeom {
  /** The inside corner the plate sits in. */
  o: Vec3;
  /** Along the first and the second face, away from the corner. */
  a1: Vec3;
  a2: Vec3;
  /** Along the corner: the plate's thickness direction. */
  n: Vec3;
  /** The plate's outline in (a1, a2) coordinates. */
  pts: P2[];
}

export function gussetGeom(f: Pick<GussetFeature, 'faces' | 'profile' | 'd1' | 'd2' | 'd3' | 'chamfer' | 'thickness' | 'side' | 'offset'>): GussetGeom {
  const [A, B] = f.faces;
  if (!A || !B || A.kind !== 'plane' || B.kind !== 'plane') throw new Error('Pick the two flat faces the gusset sits between.');
  const L0 = cross(A.n, B.n);
  if (len(L0) < 1e-3) throw new Error('The two faces are parallel. Pick two faces that meet in a corner.');
  const a1 = normalize(sub(B.n, scale(A.n, dot(B.n, A.n))));
  const a2 = normalize(sub(A.n, scale(B.n, dot(A.n, B.n))));
  const n = normalize(cross(a1, a2));
  // A point on both faces' planes, then slid to the middle of the two faces.
  const dA = dot(A.p, A.n);
  const dB = dot(B.p, B.n);
  const k = dot(A.n, B.n);
  const den = 1 - k * k;
  const p0 = add(scale(A.n, (dA - dB * k) / den), scale(B.n, (dB - dA * k) / den));
  const mid = (dot(sub(A.p, p0), n) + dot(sub(B.p, p0), n)) / 2;
  const side = f.side === 'inner' ? f.thickness / 2 : f.side === 'outer' ? -f.thickness / 2 : 0;
  const o = add(p0, scale(n, mid + f.offset + side));
  const c = Math.max(0, Math.min(f.chamfer, f.d1 - 0.01, f.d2 - 0.01));
  const corner: P2[] = c > 1e-6 ? [[c, 0], [0, c]] : [[0, 0]];
  const d3 = Math.max(0, Math.min(f.d3, f.d1 - 0.01, f.d2 - 0.01));
  const pts: P2[] =
    f.profile === 'polygonal' && d3 > 1e-6
      ? [corner[0], [f.d1, 0], [f.d1, d3], [d3, f.d2], [0, f.d2], ...(corner[1] ? [corner[1]] : [])]
      : [corner[0], [f.d1, 0], [0, f.d2], ...(corner[1] ? [corner[1]] : [])];
  return { o, a1, a2, n, pts };
}

// ---------------------------------------------------------------- cut list

/** One piece of the weldment, as the cut list sees it. */
export interface WeldPiece {
  kind: 'member' | 'plate';
  description: string;
  length: number;
  /** Members: the profile's bounding box. Plates: width and thickness. */
  width: number;
  thickness: number;
  angle1?: number;
  angle2?: number;
}

export interface WeldCutRow extends WeldPiece {
  item: number;
  qty: number;
}

/** Group identical pieces, like SolidWorks' cut list folders: same profile, same length, same end cuts. */
export function weldCutList(pieces: WeldPiece[]): WeldCutRow[] {
  const rows: WeldCutRow[] = [];
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const keyOf = (p: WeldPiece) => {
    const angles = [p.angle1 ?? 0, p.angle2 ?? 0].sort((a, b) => a - b);
    return [p.kind, p.description, r2(p.length), r2(p.width), r2(p.thickness), ...angles.map(r2)].join('|');
  };
  const byKey = new Map<string, WeldCutRow>();
  for (const p of pieces) {
    const k = keyOf(p);
    const row = byKey.get(k);
    if (row) row.qty += 1;
    else {
      const next = { ...p, item: rows.length + 1, qty: 1 };
      byKey.set(k, next);
      rows.push(next);
    }
  }
  return rows;
}

const csvCell = (s: string | number): string => {
  const t = String(s);
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

export function weldCutListCsv(rows: WeldCutRow[], fmt: (mm: number) => string, material: string): string {
  const head = ['Item', 'Qty', 'Description', 'Length', 'Angle1', 'Angle2', 'Material'];
  const lines = rows.map((r) => [r.item, r.qty, r.description, fmt(r.length), r.kind === 'member' ? `${r.angle1 ?? 0}°` : '', r.kind === 'member' ? `${r.angle2 ?? 0}°` : '', material]);
  return [head, ...lines].map((l) => l.map(csvCell).join(',')).join('\n');
}
