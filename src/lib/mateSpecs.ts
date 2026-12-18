// The list of mate types, the SolidWorks way: Standard, Advanced and Mechanical,
// what each one asks you to pick, and how the picks map onto a Mate.

import type { Mate, MateEnd, MateType } from './doc';

export type MateGroup = 'standard' | 'advanced' | 'mechanical';
type EndKey = 'a' | 'b' | 'a2' | 'b2';

export interface MateSpec {
  label: string;
  /** Start of the default name in the tree: Width1, LimitDistance1 ... */
  name: string;
  group: MateGroup;
  /** One entry per selection, in the order they are picked. */
  picks: { key: EndKey; label: string }[];
  /** Fewest picks that make a mate (Width works with a single round tab). */
  min: number;
  hint: string;
}

const two = (a = 'First selection', b = 'Second selection'): MateSpec['picks'] => [
  { key: 'a', label: a },
  { key: 'b', label: b },
];
const std = (label: string, hint = 'Click a face, edge or corner on two different components'): MateSpec => ({ label, name: label, group: 'standard', picks: two(), min: 2, hint });

export const MATE_SPECS: Record<MateType, MateSpec> = {
  coincident: std('Coincident'),
  parallel: std('Parallel'),
  perpendicular: std('Perpendicular'),
  tangent: std('Tangent'),
  concentric: std('Concentric'),
  lock: std('Lock', 'Click two components: they stay exactly as they are to each other'),
  distance: std('Distance'),
  angle: std('Angle'),
  profileCenter: {
    label: 'Profile Center',
    name: 'ProfileCenter',
    group: 'advanced',
    picks: two('First face', 'Second face'),
    min: 2,
    hint: 'Click a flat face on each of two components: the faces touch and their middles line up',
  },
  symmetric: {
    label: 'Symmetric',
    name: 'Symmetric',
    group: 'advanced',
    picks: [
      { key: 'a2', label: 'Symmetry plane' },
      { key: 'a', label: 'First entity' },
      { key: 'b', label: 'Second entity' },
    ],
    min: 3,
    hint: 'Click the symmetry plane (a plane or flat face), then one thing on each of two components',
  },
  width: {
    label: 'Width',
    name: 'Width',
    group: 'advanced',
    picks: [
      { key: 'a', label: 'Width selection 1' },
      { key: 'a2', label: 'Width selection 2' },
      { key: 'b', label: 'Tab selection 1' },
      { key: 'b2', label: 'Tab selection 2' },
    ],
    min: 3,
    hint: 'Click the two outside faces of the part that goes in the middle and a face on each side of the opening, in any order. To center one part on another (a sink on a countertop), click the two ends of each; clicking a face twice takes its far side too',
  },
  linearCoupler: {
    label: 'Linear/Linear Coupler',
    name: 'LinearCoupler',
    group: 'advanced',
    picks: two('First straight edge', 'Second straight edge'),
    min: 2,
    hint: 'Click a straight edge on each component: when one slides, the other slides in step',
  },
  limitDistance: { label: 'Limit Distance', name: 'LimitDistance', group: 'advanced', picks: two(), min: 2, hint: 'Click two faces, edges or corners: the gap may be anything between the minimum and the maximum' },
  limitAngle: { label: 'Limit Angle', name: 'LimitAngle', group: 'advanced', picks: two(), min: 2, hint: 'Click two faces or edges: the angle may be anything between the minimum and the maximum' },
  slot: {
    label: 'Slot',
    name: 'Slot',
    group: 'mechanical',
    picks: [
      { key: 'a', label: 'Pin (round face or edge)' },
      { key: 'b', label: 'Slot end 1 (rounded end)' },
      { key: 'b2', label: 'Slot end 2 (rounded end)' },
    ],
    min: 3,
    hint: 'Click the pin, then the two rounded ends of the slot',
  },
  hinge: {
    label: 'Hinge',
    name: 'Hinge',
    group: 'mechanical',
    picks: [
      { key: 'a', label: 'Concentric selection 1' },
      { key: 'b', label: 'Concentric selection 2' },
      { key: 'a2', label: 'Coincident selection 1' },
      { key: 'b2', label: 'Coincident selection 2' },
    ],
    min: 4,
    hint: 'Click the two round faces that share the pin, then the two flat faces that touch',
  },
  gear: { label: 'Gear', name: 'GearMate', group: 'mechanical', picks: two('First round face', 'Second round face'), min: 2, hint: 'Click a round face on each component: when one turns, the other turns by the ratio' },
  rackPinion: {
    label: 'Rack Pinion',
    name: 'RackPinionMate',
    group: 'mechanical',
    picks: two('Rack (straight edge)', 'Pinion (round face)'),
    min: 2,
    hint: 'Click a straight edge on the rack, then a round face on the pinion',
  },
  screw: { label: 'Screw', name: 'Screw', group: 'mechanical', picks: two('First round face', 'Second round face'), min: 2, hint: 'Click a round face on each component: turning one moves it along the other' },
};

export const MATE_GROUPS: { id: MateGroup; title: string; types: MateType[] }[] = [
  { id: 'standard', title: 'Standard Mates', types: ['coincident', 'parallel', 'perpendicular', 'tangent', 'concentric', 'lock', 'distance', 'angle'] },
  { id: 'advanced', title: 'Advanced Mates', types: ['profileCenter', 'symmetric', 'width', 'linearCoupler', 'limitDistance', 'limitAngle'] },
  { id: 'mechanical', title: 'Mechanical Mates', types: ['slot', 'hinge', 'gear', 'rackPinion', 'screw'] },
];

/** Mates that need the type chosen before picking, because they take more than two selections. */
export const isMultiPick = (t: MateType | null): boolean => !!t && MATE_SPECS[t].picks.length > 2;

/** Mates that remember where the two components were when the mate was made. */
export const needsRef = (t: MateType): boolean => t === 'lock' || t === 'gear' || t === 'rackPinion' || t === 'screw' || t === 'linearCoupler';

/** Why the next pick is not allowed, or null when it is fine. `picks` are the ones made so far. */
export function checkPick(type: MateType | null, picks: MateEnd[], next: MateEnd): string | null {
  const t = type ?? 'coincident';
  const spec = MATE_SPECS[t];
  const i = picks.length;
  if (i >= spec.picks.length) return 'This mate has all its selections. Press the green check, or Cancel to start again.';
  const on = (k: number) => picks[k]?.path[0];
  const c = next.path[0];
  const different = 'Pick something on a different component.';
  switch (t) {
    case 'width':
      if (i >= 2 && (c === on(0) || c === on(1))) return 'The tab must be a different component from the two width faces.';
      if (i === 3 && c !== on(2)) return 'Both tab faces must be on the same component.';
      return null;
    case 'symmetric':
      return i === 2 && c === on(1) ? different : null;
    case 'hinge':
      if (i === 1 && c === on(0)) return different;
      if (i === 2 && c !== on(0)) return 'Pick a flat face on the first component.';
      if (i === 3 && c !== on(1)) return 'Pick a flat face on the second component.';
      return null;
    case 'slot':
      if (i === 1 && c === on(0)) return 'Pick the slot on a different component from the pin.';
      if (i === 2 && c !== on(1)) return 'Both slot ends must be on the same component.';
      return null;
    default:
      return i === 1 && c === on(0) ? 'Pick something on a different component for the second selection.' : null;
  }
}

/** The mate's selections from the picks made so far, or null while there are too few. */
export function endsFromPicks(type: MateType, picks: MateEnd[]): Pick<Mate, 'a' | 'b' | 'a2' | 'b2'> | null {
  const spec = MATE_SPECS[type];
  if (picks.length < spec.min) return null;
  const out: Partial<Record<EndKey, MateEnd>> = {};
  spec.picks.forEach((p, i) => {
    if (picks[i]) out[p.key] = picks[i];
  });
  return out.a && out.b ? (out as Pick<Mate, 'a' | 'b' | 'a2' | 'b2'>) : null;
}

/** A mate's selections in the order they were picked. */
export function picksOf(m: Mate): MateEnd[] {
  return MATE_SPECS[m.type].picks.flatMap((p) => (m[p.key] ? [m[p.key]!] : []));
}

/** Every component a mate touches. */
export const mateComponents = (m: Mate): string[] => [...new Set(picksOf(m).map((e) => e.path[0]))];
