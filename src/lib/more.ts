// More part features, named and laid out the way SolidWorks has them:
// Draft, Rib and Dome on the Features tab, and the Surfaces tab (Extruded,
// Revolved and Planar Surface, Offset, Trim, Knit and Thicken).

import type { FaceSig, Id, PlaneRef } from './doc';
import type { Vec3 } from './quat';

interface Base {
  id: Id;
  name: string;
  suppressed?: boolean;
  hidden?: boolean;
}

/** Draft (Neutral Plane): lean the picked faces by an angle, pivoting where they meet the neutral plane. */
export interface DraftFeature extends Base {
  type: 'draft';
  /** The neutral plane: a flat face or a plane. Its normal is the direction of pull. */
  neutral: PlaneRef | null;
  faces: FaceSig[];
  /** Degrees. */
  angle: number;
  /** Reverse Direction: lean the other way. */
  reverse?: boolean;
}

/** Rib: a thin wall grown from an open sketch line until it meets the part. */
export interface RibFeature extends Base {
  type: 'rib';
  sketchId: Id;
  thickness: number;
  /** Which side of the sketch the thickness goes: both (the usual), or one side. */
  side: 'both' | 'first' | 'second';
  /** Extrusion direction: Parallel to Sketch (fills in the sketch plane) or Normal to Sketch. */
  dir: 'parallel' | 'normal';
  /** Flip Material Side: grow the other way. */
  flip?: boolean;
}

/** Dome: a rounded cap raised from (or sunk into) a round flat face. */
export interface DomeFeature extends Base {
  type: 'dome';
  face: FaceSig | null;
  distance: number;
  /** Reverse Direction: a hollow instead of a bump. */
  reverse?: boolean;
}

/** Extruded Surface: a sketch (open or closed) pulled into a sheet with no thickness. */
export interface SurfaceExtrudeFeature extends Base {
  type: 'surfaceExtrude';
  sketchId: Id;
  end: 'blind' | 'midplane';
  depth: number;
  flip?: boolean;
}

/** Revolved Surface: a sketch spun about a centerline into a surface. */
export interface SurfaceRevolveFeature extends Base {
  type: 'surfaceRevolve';
  sketchId: Id;
  axisId: Id;
  angle: number;
}

/** Planar Surface: a flat surface filling a closed sketch. */
export interface SurfacePlanarFeature extends Base {
  type: 'surfacePlanar';
  sketchId: Id;
}

/** Offset Surface: a copy of faces a set distance away (0 copies them in place). */
export interface SurfaceOffsetFeature extends Base {
  type: 'surfaceOffset';
  faces: FaceSig[];
  distance: number;
  flip?: boolean;
}

/** Trim Surface: cut a surface with a sketch or a plane and keep one side. */
export interface SurfaceTrimFeature extends Base {
  type: 'surfaceTrim';
  /** Trim tool: a sketch (cuts straight through, normal to its plane) ... */
  toolSketchId: Id;
  /** ... or a plane or flat face. */
  toolPlane: PlaneRef | null;
  /** The surface to trim. */
  target: FaceSig | null;
  /** Where the surface was clicked: the piece nearest this point is the selection. */
  at: Vec3 | null;
  /** Keep selections (the clicked piece stays) or Remove selections (it goes). */
  mode: 'keep' | 'remove';
}

/** Knit Surface: join surfaces that touch into one; optionally make a solid when they close up. */
export interface SurfaceKnitFeature extends Base {
  type: 'surfaceKnit';
  surfaces: FaceSig[];
  /** Create solid (SolidWorks: "Create solid" / "Try to form solid"). */
  solid?: boolean;
}

/** Thicken: give a surface a thickness, making it solid. */
export interface ThickenFeature extends Base {
  type: 'thicken';
  surface: FaceSig | null;
  thickness: number;
  side: 'one' | 'other' | 'both';
}

export type MoreFeature =
  | DraftFeature
  | RibFeature
  | DomeFeature
  | SurfaceExtrudeFeature
  | SurfaceRevolveFeature
  | SurfacePlanarFeature
  | SurfaceOffsetFeature
  | SurfaceTrimFeature
  | SurfaceKnitFeature
  | ThickenFeature;

export type MoreFeatureType = MoreFeature['type'];

export const MORE_TYPES: MoreFeatureType[] = ['draft', 'rib', 'dome', 'surfaceExtrude', 'surfaceRevolve', 'surfacePlanar', 'surfaceOffset', 'surfaceTrim', 'surfaceKnit', 'thicken'];

/** Features that leave a surface body in the part (shown under their own name, can be hidden). */
export const SURFACE_TYPES: MoreFeatureType[] = ['surfaceExtrude', 'surfaceRevolve', 'surfacePlanar', 'surfaceOffset', 'surfaceTrim', 'surfaceKnit'];

export const isMoreFeature = (f: { type: string }): f is MoreFeature => (MORE_TYPES as string[]).includes(f.type);
export const isSurfaceFeature = (f: { type: string }): boolean => (SURFACE_TYPES as string[]).includes(f.type);

/** SolidWorks' default names in the tree. */
export const MORE_NAMES: Record<MoreFeatureType, string> = {
  draft: 'Draft',
  rib: 'Rib',
  dome: 'Dome',
  surfaceExtrude: 'Surface-Extrude',
  surfaceRevolve: 'Surface-Revolve',
  surfacePlanar: 'Surface-Plane',
  surfaceOffset: 'Surface-Offset',
  surfaceTrim: 'Surface-Trim',
  surfaceKnit: 'Surface-Knit',
  thicken: 'Thicken',
};
