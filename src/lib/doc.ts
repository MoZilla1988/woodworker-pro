// The project model, laid out like SolidWorks documents: parts, assemblies
// and drawings. A part is an ordered list of features (sketches, extrudes,
// fillets ...) exactly as they show in the feature tree. All lengths are mm.

import type { Quat, Vec3 } from './quat';
import { setDimension } from './sketch/solver';
import { solveEquations, type Equation } from './equations';
import type { Joint, JointKind, JointSolid } from './joinery';
import { MORE_NAMES, type MoreFeature } from './more';
import type { WeldFeature } from './weldment';
import type { RoomInfo, RoomWallsFeature } from './room';

export type Id = string;

// ---------------------------------------------------------------- materials

export type StockKind = 'sheet' | 'solid';

export interface Material {
  name: string;
  kind: StockKind;
  color: string;
  /** Density in kg/m³, for the weight in Mass Properties (optional). */
  density?: number;
}

/** Typical densities (kg/m³) for the built-in materials, used when a material has none set. */
export const TYPICAL_DENSITY: Record<string, number> = {
  '3/4" Plywood': 600,
  '1/2" Plywood': 600,
  '1/4" Plywood': 600,
  '18mm Baltic Birch': 680,
  'White Oak': 770,
  Walnut: 640,
  'Hard Maple': 705,
  Cherry: 560,
  Pine: 500,
  Steel: 7850,
  'Alloy Steel': 7700,
  Brass: 8500,
  'Stainless Steel': 8000,
  Aluminum: 2700,
};

export const densityOf = (m: Material): number | undefined => m.density ?? TYPICAL_DENSITY[m.name];

export const DEFAULT_MATERIALS: Material[] = [
  { name: '3/4" Plywood', kind: 'sheet', color: '#e3c99a' },
  { name: '1/2" Plywood', kind: 'sheet', color: '#e8d3aa' },
  { name: '1/4" Plywood', kind: 'sheet', color: '#eddcb9' },
  { name: '18mm Baltic Birch', kind: 'sheet', color: '#f0dfbf' },
  { name: 'White Oak', kind: 'solid', color: '#c9a66b' },
  { name: 'Walnut', kind: 'solid', color: '#7a5434' },
  { name: 'Hard Maple', kind: 'solid', color: '#ecd9b0' },
  { name: 'Cherry', kind: 'solid', color: '#b36f45' },
  { name: 'Pine', kind: 'solid', color: '#e9cf8f' },
  { name: 'Steel', kind: 'solid', color: '#b9bec4' },
  { name: 'Alloy Steel', kind: 'solid', color: '#a9afb6' },
  { name: 'Brass', kind: 'solid', color: '#c9a94f' },
  { name: 'Aluminum', kind: 'sheet', color: '#d4d8dd' },
  { name: 'Stainless Steel', kind: 'sheet', color: '#c6cacf' },
];

// ---------------------------------------------------------------- geometry references

/**
 * A remembered face, edge or corner of a part. Shapes are rebuilt from the
 * feature list every time something changes, so a reference stores what the
 * thing looked like when it was picked and is matched again to the closest
 * face, edge or corner after each rebuild.
 */
export interface FaceSig {
  kind: 'plane' | 'cylinder' | 'other';
  /** A point in the middle of the face. */
  p: Vec3;
  /** Outward normal (planes), or the axis direction (cylinders). */
  n: Vec3;
  /** Cylinder radius. */
  r?: number;
  /** The feature that made the face. When that feature is deleted or suppressed the face is gone, not "the nearest one left". */
  by?: Id;
}

export interface EdgeSig {
  kind: 'line' | 'circle' | 'other';
  a: Vec3;
  b: Vec3;
  /** Middle of the edge. */
  m: Vec3;
  /** The feature that made the edge (see FaceSig.by). */
  by?: Id;
}

export type GeoRef =
  | { t: 'face'; sig: FaceSig }
  | { t: 'edge'; sig: EdgeSig }
  | { t: 'vertex'; p: Vec3 }
  | { t: 'plane'; plane: PlaneRef }
  | { t: 'origin' };

/** Where a sketch lives. */
export type PlaneRef =
  | { kind: 'std'; which: 'front' | 'top' | 'right' }
  | { kind: 'plane'; featureId: Id }
  | { kind: 'face'; sig: FaceSig };

/** A flat frame in part space: sketch (x, y) maps to o + x*x + y*y. */
export interface Frame {
  o: Vec3;
  x: Vec3;
  y: Vec3;
  n: Vec3;
}

// ---------------------------------------------------------------- sketches

export interface SkPoint {
  id: Id;
  x: number;
  y: number;
  /** Held in place: the origin, or a point taken from a model edge. */
  fixed?: boolean;
}

interface EntBase {
  id: Id;
  /** Construction geometry (centerlines): helps sketching, never makes a solid. */
  construction?: boolean;
  /**
   * Taken from the model with Convert Entities, or picked as a reference for
   * a dimension: follows that edge whenever the part rebuilds.
   */
  ext?: EdgeSig;
  /** A reference edge only (shown faint, never part of the profile). */
  refOnly?: boolean;
}

export type SkEntity =
  | (EntBase & { type: 'line'; a: Id; b: Id })
  | (EntBase & { type: 'circle'; c: Id; r: number })
  /** Arc from a to b, counter-clockwise about c. */
  | (EntBase & { type: 'arc'; c: Id; a: Id; b: Id })
  | (EntBase & { type: 'ellipse'; c: Id; rx: number; ry: number; rot: number })
  | (EntBase & { type: 'spline'; pts: Id[]; closed?: boolean });

export type RelationType =
  | 'horizontal'
  | 'vertical'
  | 'coincident'
  | 'parallel'
  | 'perpendicular'
  | 'equal'
  | 'tangent'
  | 'concentric'
  | 'midpoint'
  | 'collinear'
  | 'symmetric'
  | 'fix';

/**
 * A sketch relation. `items` are entity or point ids; what they must be
 * depends on the type (see sketch/solver.ts).
 */
export interface SkRelation {
  id: Id;
  type: RelationType;
  items: Id[];
}

export type DimType = 'distance' | 'hdistance' | 'vdistance' | 'radius' | 'diameter' | 'angle';

/** A Smart Dimension. Driving dimensions set sizes; driven ones only report. */
export interface SkDim {
  id: Id;
  /** "D1", "D2" ... used as D1@Sketch1 in the design table. */
  name: string;
  type: DimType;
  /** One line (its length), two points, a point and a line, two lines, or a circle/arc. */
  items: Id[];
  value: number;
  driven?: boolean;
  /** Where the number sits, in sketch coordinates. */
  pos?: [number, number];
}

// ---------------------------------------------------------------- features

interface FeatBase {
  id: Id;
  name: string;
  suppressed?: boolean;
  hidden?: boolean;
}

export interface SketchFeature extends FeatBase {
  type: 'sketch';
  plane: PlaneRef;
  points: SkPoint[];
  entities: SkEntity[];
  relations: SkRelation[];
  dims: SkDim[];
}

export type EndCondition = 'blind' | 'midplane' | 'throughAll';

export interface ExtrudeFeature extends FeatBase {
  type: 'extrude';
  op: 'boss' | 'cut';
  sketchId: Id;
  end: EndCondition;
  depth: number;
  /** Go the other way from the sketch plane. */
  flip?: boolean;
  /** A second direction, blind, the other way. */
  depth2?: number;
  /** Thin feature: walls this thick along an open or closed outline (sheet metal style). */
  thin?: number;
  /** Draft angle in degrees (0 = straight walls). */
  draft?: number;
  /** Sheet metal: the cut goes exactly through the sheet (depth = sheet thickness). */
  linkThickness?: boolean;
  /**
   * Merge result (bosses only). On, the usual way: the new material joins any body it touches.
   * Off: it stays a separate solid body, which is how one part holds several boards (a multibody part).
   */
  merge?: boolean;
}

export interface RevolveFeature extends FeatBase {
  type: 'revolve';
  op: 'boss' | 'cut';
  sketchId: Id;
  /** The centerline (or line) in the sketch to turn about. */
  axisId: Id;
  angle: number;
}

export interface SweepFeature extends FeatBase {
  type: 'sweep';
  op: 'boss' | 'cut';
  profileId: Id;
  pathId: Id;
}

export interface LoftFeature extends FeatBase {
  type: 'loft';
  op: 'boss' | 'cut';
  profileIds: Id[];
}

export interface ShellFeature extends FeatBase {
  type: 'shell';
  thickness: number;
  /** Faces to remove (open sides). */
  faces: FaceSig[];
}

export interface FilletFeature extends FeatBase {
  type: 'fillet';
  radius: number;
  edges: EdgeSig[];
}

export interface ChamferFeature extends FeatBase {
  type: 'chamfer';
  distance: number;
  /** Angle-Distance chamfer: the angle in degrees (missing or 45 = an even bevel). */
  angle?: number;
  /** Angle-Distance: measure the distance on the other face. */
  flip?: boolean;
  edges: EdgeSig[];
}

export interface MirrorFeature extends FeatBase {
  type: 'mirror';
  plane: PlaneRef;
  /** Features to mirror; empty mirrors the whole body. */
  featureIds: Id[];
}

export interface LinearPatternFeature extends FeatBase {
  type: 'linearPattern';
  featureIds: Id[];
  /** Direction: a straight edge, or one of the part axes. */
  dir: EdgeSig | 'x' | 'y' | 'z';
  reverse?: boolean;
  spacing: number;
  count: number;
}

export interface CircularPatternFeature extends FeatBase {
  type: 'circularPattern';
  featureIds: Id[];
  /** Axis: a round face or circular edge, or one of the part axes. */
  axis: FaceSig | EdgeSig | 'x' | 'y' | 'z';
  count: number;
  /** Total angle the copies are spread over, degrees. */
  angle: number;
}

export interface PlaneFeature extends FeatBase {
  type: 'plane';
  base: PlaneRef;
  offset: number;
}

/** Reference Geometry: Coordinate System, for reporting mass properties and measurements from a chosen corner. */
export interface CoordSysFeature extends FeatBase {
  type: 'coordSys';
  /** A corner of the part; null = the part origin. */
  origin: Vec3 | null;
  /** Edges giving the X and Y directions; null = the part's own. */
  x: EdgeSig | null;
  y: EdgeSig | null;
}

export type HoleKind = 'simple' | 'counterbore' | 'countersink';

/** Hole Wizard: holes at every sketch point of a sketch on a face. */
export interface HoleFeature extends FeatBase {
  type: 'hole';
  sketchId: Id;
  kind: HoleKind;
  diameter: number;
  /** Null drills through everything. */
  depth: number | null;
  headDiameter?: number;
  headDepth?: number;
}

/** A solid brought in from a STEP file. */
export interface ImportFeature extends FeatBase {
  type: 'import';
  /** The solid, in the kernel's own text form. */
  brep: string;
}

// ---------------------------------------------------------------- sheet metal

/** How the flat length of a bend is worked out (Sheet-Metal PropertyManager, Bend Allowance). */
export type AllowanceType = 'kfactor' | 'allowance' | 'deduction';
export type ReliefType = 'rectangular' | 'tear' | 'obround';
/** Flange Position: where the bend sits relative to the picked edge. */
export type FlangePosition = 'materialInside' | 'materialOutside' | 'bendOutside' | 'virtualSharp';
/** Flange Length: measured from the outer virtual sharp, the inner virtual sharp or the bend tangent. */
export type LengthRef = 'outer' | 'inner' | 'tangent';

export interface SheetMetalParams {
  thickness: number;
  /** Default inside bend radius. */
  radius: number;
  allowance: AllowanceType;
  /** K-Factor: where the neutral axis sits in the thickness (0 = inside, 1 = outside). */
  k: number;
  /** Bend allowance or bend deduction (mm) when that type is used. */
  allowanceValue?: number;
  relief: ReliefType;
  /** Relief ratio: relief width and depth past the bend, as a fraction of the thickness. */
  reliefRatio: number;
  /** Gauge table and gauge, when the thickness came from one. */
  gaugeTable?: string;
  gauge?: string;
}

/** Sheet-Metal: the default thickness, bend radius and bend allowance for the whole part. */
export interface SheetMetalFeature extends FeatBase {
  type: 'sheetMetal';
  params: SheetMetalParams;
}

/** Base-Flange/Tab: a sketch made into sheet. A closed outline gives a flat plate (or a Tab on an existing face); an open outline of lines gives a bent channel. */
export interface BaseFlangeFeature extends FeatBase {
  type: 'baseFlange';
  sketchId: Id;
  /** Open outlines: how far the outline is pulled (Direction 1). */
  depth: number;
  end: 'blind' | 'midplane';
  /** Direction 1 the other way. */
  flip?: boolean;
  /** Thickness on the other side of the sketch. */
  reverse?: boolean;
  /** Sheet metal parameters being set while the PropertyManager is open (saved into the Sheet-Metal feature on OK). */
  params?: SheetMetalParams;
}

export interface EdgeFlangeFeature extends FeatBase {
  type: 'edgeFlange';
  edges: EdgeSig[];
  angle: number;
  length: number;
  lengthRef: LengthRef;
  position: FlangePosition;
  /** Flip the flange to the other side of the sheet. */
  reverse?: boolean;
  /** Use a bend radius other than the default. */
  radius?: number;
  /** Gap where two flanges of this feature meet at a corner. */
  gap: number;
  /** Custom width: pull the flange in from the start and end of the edge. */
  offsetStart?: number;
  offsetEnd?: number;
}

/** Miter Flange: an open profile sketched at the end of an edge, run along one or more edges with mitred corners. */
export interface MiterFlangeFeature extends FeatBase {
  type: 'miterFlange';
  sketchId: Id;
  edges: EdgeSig[];
  position: FlangePosition;
  gap: number;
  offsetStart?: number;
  offsetEnd?: number;
  radius?: number;
}

export type HemKind = 'closed' | 'open' | 'tearDrop' | 'rolled';

export interface HemFeature extends FeatBase {
  type: 'hem';
  edges: EdgeSig[];
  kind: HemKind;
  length: number;
  /** Open hem: gap between the two layers. */
  gap: number;
  /** Tear drop and rolled hems. */
  angle: number;
  radius: number;
  position: 'materialInside' | 'bendOutside';
  reverse?: boolean;
}

/** Bend Position for sketched bends and jogs. */
export type BendPosition = 'centerline' | 'materialInside' | 'materialOutside' | 'bendOutside';

export interface SketchedBendFeature extends FeatBase {
  type: 'sketchedBend';
  sketchId: Id;
  /** The face that stays put. */
  fixed: FaceSig | null;
  position: BendPosition;
  angle: number;
  radius?: number;
  reverse?: boolean;
}

export interface JogFeature extends FeatBase {
  type: 'jog';
  sketchId: Id;
  fixed: FaceSig | null;
  offset: number;
  /** Dimension position of the offset. */
  dimPos: 'outside' | 'inside' | 'overall';
  /** Fix projected length: the jogged side keeps its length as seen from above. */
  fixProjected: boolean;
  position: BendPosition;
  angle: number;
  radius?: number;
  reverse?: boolean;
}

/** Unfold and Fold: flatten some bends to work across them (cuts), then bend them back. */
export interface UnfoldFeature extends FeatBase {
  type: 'unfold' | 'fold';
  /** Unfold only: the face that stays put. */
  fixed: FaceSig | null;
  /** Bend ids, or 'all' (Collect All Bends). */
  bends: string[] | 'all';
}

/** Flat-Pattern: always last in the tree. Suppressed = folded; unsuppressed (Flatten) = laid flat. */
export interface FlatPatternFeature extends FeatBase {
  type: 'flatPattern';
  fixed: FaceSig | null;
}

/** Break-Corner/Corner-Trim: round or bevel the corners of the sheet (edges through the thickness). */
export interface BreakCornerFeature extends FeatBase {
  type: 'breakCorner';
  edges: EdgeSig[];
  kind: 'chamfer' | 'fillet';
  size: number;
}

/** Closed Corner: stretch flanges to close the gap where they meet. */
export interface ClosedCornerFeature extends FeatBase {
  type: 'closedCorner';
  faces: FaceSig[];
  kind: 'butt' | 'overlap' | 'underlap';
  gap: number;
}

/**
 * One part's half of a woodworking joint made in an assembly (a tenon, a
 * mortise, a dado ...). Its shape is worked out from the assembly and kept
 * here so the part, its drawings and the cut list all show it.
 */
export interface JointFeature extends FeatBase {
  type: 'joint';
  /** The joint in the assembly this belongs to, and which end of it. */
  jointId: Id;
  asmId: Id;
  side: 'a' | 'b';
  kind: JointKind;
  solids: JointSolid[];
}

/** Convert to Sheet Metal: the faces of a solid become flanges, bent at the picked edges and ripped at the other corners. */
export interface ConvertSheetFeature extends FeatBase {
  type: 'convertSheet';
  fixed: FaceSig | null;
  bends: EdgeSig[];
  /** Reverse thickness: the metal goes outside the solid's faces instead of inside. */
  reverse?: boolean;
  /** How the ripped corners meet (Corner Defaults). */
  ripKind: 'butt' | 'overlap' | 'underlap';
  gap: number;
  radius?: number;
  /** Set while the PropertyManager is open; saved into the Sheet-Metal feature on OK. */
  params?: SheetMetalParams;
}

/** Rip: open a gap along corner edges of a thin-walled part so it can be laid flat. */
export interface RipFeature extends FeatBase {
  type: 'rip';
  edges: EdgeSig[];
  gap: number;
  /** Both walls cut back (a mitred gap), or only one of them. */
  direction: 'both' | 'first' | 'second';
}

/** Insert Bends, first half (Flatten-Bends): a thin-walled part becomes sheet metal with a bend at every sharp corner, laid flat. */
export interface FlattenBendsFeature extends FeatBase {
  type: 'flattenBends';
  fixed: FaceSig | null;
  /** Edges to rip. */
  rips: EdgeSig[];
  gap: number;
  radius?: number;
  params?: SheetMetalParams;
}

/** Insert Bends, second half (Process-Bends): the flattened part bent back up. */
export interface ProcessBendsFeature extends FeatBase {
  type: 'processBends';
}

/** Lofted Bend (Bent): two open profiles joined by flat facets with bends between. */
export interface LoftedBendFeature extends FeatBase {
  type: 'loftedBend';
  profileIds: Id[];
  /** Thickness on the other side of the profiles. */
  reverse?: boolean;
  /** Faceting Options: how arcs are split into bends. */
  facetBy: 'count' | 'chord' | 'length' | 'angle';
  facetValue: number;
  radius?: number;
  params?: SheetMetalParams;
}

export type FormToolKind = 'louver' | 'lance' | 'dimple' | 'counterSink' | 'extrudedFlange' | 'rib';

/** A forming tool (louver, lance, dimple ...) pressed into the sheet at every point of a sketch on a face. */
export interface FormToolFeature extends FeatBase {
  type: 'formTool';
  sketchId: Id;
  tool: FormToolKind;
  length: number;
  width: number;
  height: number;
  diameter: number;
  /** Rotation Angle, degrees. */
  rotation: number;
  /** Flip Tool: push toward the face it was placed on. */
  flip?: boolean;
}

export type SheetMetalFeatureType =
  | 'sheetMetal'
  | 'baseFlange'
  | 'edgeFlange'
  | 'miterFlange'
  | 'hem'
  | 'sketchedBend'
  | 'jog'
  | 'unfold'
  | 'fold'
  | 'flatPattern'
  | 'breakCorner'
  | 'closedCorner'
  | 'convertSheet'
  | 'rip'
  | 'flattenBends'
  | 'processBends'
  | 'loftedBend'
  | 'formTool';

export type Feature =
  | SketchFeature
  | SheetMetalFeature
  | BaseFlangeFeature
  | EdgeFlangeFeature
  | MiterFlangeFeature
  | HemFeature
  | SketchedBendFeature
  | JogFeature
  | UnfoldFeature
  | FlatPatternFeature
  | BreakCornerFeature
  | ClosedCornerFeature
  | ConvertSheetFeature
  | RipFeature
  | FlattenBendsFeature
  | ProcessBendsFeature
  | LoftedBendFeature
  | FormToolFeature
  | ExtrudeFeature
  | RevolveFeature
  | SweepFeature
  | LoftFeature
  | ShellFeature
  | FilletFeature
  | ChamferFeature
  | MirrorFeature
  | LinearPatternFeature
  | CircularPatternFeature
  | PlaneFeature
  | CoordSysFeature
  | HoleFeature
  | ImportFeature
  | JointFeature
  | MoreFeature
  | WeldFeature
  | RoomWallsFeature;

export type FeatureType = Feature['type'];

/**
 * A configuration: a variation of a part in the same document, like "short"
 * and "long" mouldings. It overrides dimension values ("D1@Sketch1") and
 * which features are suppressed. The first configuration is "Default".
 */
export interface Config {
  id: Id;
  name: string;
  dims: Record<string, number>;
  suppressed: Record<Id, boolean>;
}

export interface PartDoc {
  kind: 'part';
  id: Id;
  name: string;
  material: string;
  features: Feature[];
  /** Rollback bar: only the first `rollback` features are built. Missing = all. */
  rollback?: number;
  configs: Config[];
  activeConfig: Id;
  /** Which way the grain runs for the cut list; auto = the longest side. */
  grain?: 'auto' | 'x' | 'y' | 'z';
  /** Bought-in hardware (hinges, screws): listed in the BOM, never in the cut list. */
  hardware?: boolean;
  /** The walls and floor of a room (Room mode): part of the building, so never in a BOM, cut list or sheet layout. */
  room?: boolean;
  description?: string;
  /** Tools > Equations: global variables ("Width" = 600) and dimension equations ("D1@Sketch1" = "Width" / 2). */
  globals?: Equation[];
  equations?: Equation[];
  /** The units the equations were typed in. */
  eqUnit?: 'mm' | 'in';
}

// ---------------------------------------------------------------- assemblies

export interface Component {
  id: Id;
  /** The part or sub-assembly document this is an instance of. */
  ref: Id;
  /** Which configuration of it to show. */
  config?: Id;
  pos: Vec3;
  quat: Quat;
  /** (f): mates never move it and it cannot be dragged. The first component is fixed. */
  fixed?: boolean;
  hidden?: boolean;
  suppressed?: boolean;
}

export type MateType =
  // Standard Mates
  | 'coincident'
  | 'concentric'
  | 'distance'
  | 'parallel'
  | 'perpendicular'
  | 'tangent'
  | 'angle'
  | 'lock'
  // Advanced Mates
  | 'profileCenter'
  | 'symmetric'
  | 'width'
  | 'linearCoupler'
  | 'limitDistance'
  | 'limitAngle'
  // Mechanical Mates
  | 'slot'
  | 'hinge'
  | 'gear'
  | 'rackPinion'
  | 'screw';

/** Width and Slot mates: where the tab (or pin) sits between the two sides. */
export type MateConstraint = 'centered' | 'free' | 'dimension' | 'percent';

/** One side of a mate: something on a component (or deeper, inside a sub-assembly). */
export interface MateEnd {
  /** Component ids from this assembly down to the part. */
  path: Id[];
  ref: GeoRef;
}

export interface Mate {
  id: Id;
  name: string;
  type: MateType;
  a: MateEnd;
  b: MateEnd;
  /**
   * Extra selections of the mates that need more than two:
   * Width: a, a2 = the two width faces; b, b2 = the tab's faces (b2 missing for a round tab).
   * Symmetric: a, b = the two things kept symmetric; a2 = the symmetry plane.
   * Hinge: a, b = the round faces (concentric); a2, b2 = the flat faces (coincident).
   * Slot: a = the pin; b, b2 = the slot's two rounded ends.
   */
  a2?: MateEnd;
  b2?: MateEnd;
  /**
   * Distance in mm, or angle in degrees. Also: Width/Slot Dimension (mm) or Percent, Profile Center offset (mm),
   * Screw distance per revolution (mm), Rack Pinion pitch diameter (mm).
   */
  value?: number;
  /** Limit Distance (mm) and Limit Angle (degrees): the range allowed. */
  min?: number;
  max?: number;
  /** Width and Slot: how the tab or pin sits between the two sides. Missing = centered (width) or free (slot). */
  constraint?: MateConstraint;
  /** Gear (teeth or diameters) and Linear Coupler (travel): side a to side b. */
  ratio?: [number, number];
  /** Gear, Rack Pinion, Screw, Linear Coupler: the second component moves the other way round. */
  reverse?: boolean;
  /** Where the two components were when the mate was made (Lock keeps them like this; the motion mates count turns from here). */
  ref?: { a: { pos: Vec3; quat: Quat }; b: { pos: Vec3; quat: Quat } };
  /** Aligned (faces look the same way) instead of anti-aligned (faces look at each other). */
  aligned?: boolean;
  suppressed?: boolean;
}

export interface ExplodeStep {
  id: Id;
  name: string;
  components: Id[];
  /** How far the components move, in assembly space. */
  move: Vec3;
}

export interface AssemblyDoc {
  kind: 'assembly';
  id: Id;
  name: string;
  components: Component[];
  mates: Mate[];
  explode: ExplodeStep[];
  /** Woodworking joints between components (dado, mortise and tenon, dowels ...). */
  joints?: Joint[];
  /** Showing the exploded view right now. */
  exploded?: boolean;
  description?: string;
  /** Room mode: this assembly is a room. Its walls are one of its components; furniture is fitted into it. */
  room?: RoomInfo;
}

// ---------------------------------------------------------------- drawings

export type SheetSize = 'A4' | 'A3' | 'A2' | 'A1' | 'A0' | 'A' | 'B' | 'C' | 'D' | 'E';

/** Landscape sheet sizes in mm. */
export const SHEET_SIZES: Record<SheetSize, [number, number]> = {
  A4: [297, 210],
  A3: [420, 297],
  A2: [594, 420],
  A1: [841, 594],
  A0: [1189, 841],
  A: [279.4, 215.9],
  B: [431.8, 279.4],
  C: [558.8, 431.8],
  D: [863.6, 558.8],
  E: [1117.6, 863.6],
};

/** 'flat' is a sheet metal part's flat pattern, seen from above (SolidWorks' "(A) Flat pattern"). */
export type ViewOrient = 'front' | 'back' | 'top' | 'bottom' | 'left' | 'right' | 'iso' | 'dimetric' | 'trimetric' | 'flat';
export type DisplayStyle = 'hlv' | 'hlr' | 'shaded' | 'wireframe';

export interface DrawingDim {
  id: Id;
  kind: 'linear' | 'radius' | 'diameter' | 'angle' | 'ordinate';
  /** Points in view model units (mm, before the view scale), view coordinates. */
  a: [number, number];
  b: [number, number];
  /** horizontal, vertical or aligned measurement. */
  dir: 'h' | 'v' | 'a';
  /** Offset of the dimension line from the points, sheet mm. */
  off: number;
  /** Reference dimension: shown in parentheses. */
  ref?: boolean;
  /** Text typed over the measured value (hole callouts). */
  text?: string;
  /** For model dimensions brought in with Insert Model Items: "D1@Sketch1@partId". */
  model?: string;
}

export interface DrawingView {
  id: Id;
  name: string;
  /** Part or assembly document shown. */
  model: Id;
  config?: Id;
  orient: ViewOrient;
  /** Projected and section views look along their own direction instead of a named one. */
  cam?: { x: Vec3; y: Vec3; dir: Vec3 };
  /** Centre of the view on the sheet, mm from the bottom-left corner. */
  x: number;
  y: number;
  /** Own scale (number like 0.5 for 1:2); missing = the sheet's scale. */
  scale?: number;
  display: DisplayStyle;
  /** The view this one was made from, and how. */
  parent?: Id;
  derived?: 'projected' | 'section' | 'detail' | 'auxiliary';
  /** Projected views: which way from the parent. */
  projDir?: 'left' | 'right' | 'up' | 'down';
  /** Section views: the cutting line in the parent view (model mm), cut is seen from its left. */
  section?: { a: [number, number]; b: [number, number]; label: string };
  /** Detail views: circle in the parent view (model mm). */
  detail?: { c: [number, number]; r: number; label: string };
  /** Show the assembly exploded. */
  exploded?: boolean;
  /** Alternate position: extra copies of components moved, drawn in phantom lines. */
  dims: DrawingDim[];
  /** Model dimensions hidden by the user. */
  hiddenDims?: string[];
  showModelDims?: boolean;
  centerMarks?: boolean;
  /** Crop to a rectangle in view coordinates (model mm). */
  crop?: { x: number; y: number; w: number; h: number };
}

export type Annotation =
  | { id: Id; kind: 'note'; x: number; y: number; text: string; leader?: [number, number]; size?: number }
  | { id: Id; kind: 'balloon'; x: number; y: number; leader: [number, number]; items: string[]; viewId?: Id }
  | { id: Id; kind: 'finish'; x: number; y: number; text: string }
  | { id: Id; kind: 'datum'; x: number; y: number; text: string }
  | { id: Id; kind: 'gtol'; x: number; y: number; symbol: string; tol: string; datum: string }
  | { id: Id; kind: 'weld'; x: number; y: number; text: string; leader?: [number, number] }
  | { id: Id; kind: 'centerline'; a: [number, number]; b: [number, number] };

export interface BomTable {
  id: Id;
  /** The assembly listed. */
  model: Id;
  /** Top-right corner on the sheet. */
  x: number;
  y: number;
  /** 'parts' lists every part (flattened); 'top' lists top-level components. */
  mode: 'top' | 'parts';
  /** Extra woodworking columns: finished sizes and material. */
  cutList?: boolean;
}

export interface Sheet {
  id: Id;
  name: string;
  size: SheetSize;
  /** Sheet scale as a number: 0.5 means 1:2. */
  scale: number;
  projection: 'third' | 'first';
  views: DrawingView[];
  annotations: Annotation[];
  tables: BomTable[];
}

export interface DrawingDoc {
  kind: 'drawing';
  id: Id;
  name: string;
  sheets: Sheet[];
  activeSheet: Id;
  /** Title block text. */
  title: { company: string; drawnBy: string; description: string; number: string; revision: string };
  standard: 'ISO' | 'ANSI';
}

// ---------------------------------------------------------------- project

export type Doc = PartDoc | AssemblyDoc | DrawingDoc;

export interface Project {
  version: 2;
  name: string;
  materials: Material[];
  docs: Doc[];
  /** Sheet nesting choices (Tools > Sheet Layout): kerf, sheet sizes, grain. */
  nesting?: import('./nesting').NestSettings;
  /** How faces, parts, components and assemblies look on screen (Edit Appearance). */
  appearances?: import('./appearance').AppearanceTable;
}

let counter = 0;
export function newId(prefix = 'i'): Id {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

export function newProject(): Project {
  return { version: 2, name: 'Untitled project', materials: DEFAULT_MATERIALS, docs: [] };
}

export const uniqueName = (base: string, taken: string[]): string => {
  for (let n = 1; ; n++) {
    const name = `${base}${n}`;
    if (!taken.includes(name)) return name;
  }
};

export function newPart(project: Project, name?: string): PartDoc {
  const cfg = newId('c');
  return {
    kind: 'part',
    id: newId('p'),
    name: name ?? uniqueName('Part', project.docs.map((d) => d.name)),
    material: project.materials[0]?.name ?? 'Pine',
    features: [],
    configs: [{ id: cfg, name: 'Default', dims: {}, suppressed: {} }],
    activeConfig: cfg,
  };
}

export function newAssembly(project: Project, name?: string): AssemblyDoc {
  return {
    kind: 'assembly',
    id: newId('a'),
    name: name ?? uniqueName('Assem', project.docs.map((d) => d.name)),
    components: [],
    mates: [],
    explode: [],
  };
}

export function newSheet(n: number, size: SheetSize = 'A3'): Sheet {
  return { id: newId('s'), name: `Sheet${n}`, size, scale: 0.5, projection: 'third', views: [], annotations: [], tables: [] };
}

export function newDrawing(project: Project, size: SheetSize = 'A3', name?: string): DrawingDoc {
  const sheet = newSheet(1, size);
  return {
    kind: 'drawing',
    id: newId('d'),
    name: name ?? uniqueName('Draw', project.docs.map((d) => d.name)),
    sheets: [sheet],
    activeSheet: sheet.id,
    title: { company: '', drawnBy: '', description: '', number: '', revision: 'A' },
    standard: size.length === 1 ? 'ANSI' : 'ISO',
  };
}

export const findDoc = (p: Project, id: Id | null | undefined): Doc | undefined => p.docs.find((d) => d.id === id);
export const findPart = (p: Project, id: Id | null | undefined): PartDoc | undefined => {
  const d = findDoc(p, id);
  return d?.kind === 'part' ? d : undefined;
};
export const findAssembly = (p: Project, id: Id | null | undefined): AssemblyDoc | undefined => {
  const d = findDoc(p, id);
  return d?.kind === 'assembly' ? d : undefined;
};

/** SolidWorks-style default names: Sketch1, Boss-Extrude1, Cut-Extrude1, Fillet1 ... */
const FEATURE_BASE: Record<string, string> = {
  sketch: 'Sketch',
  'extrude:boss': 'Boss-Extrude',
  'extrude:cut': 'Cut-Extrude',
  'revolve:boss': 'Revolve',
  'revolve:cut': 'Cut-Revolve',
  'sweep:boss': 'Sweep',
  'sweep:cut': 'Cut-Sweep',
  'loft:boss': 'Loft',
  'loft:cut': 'Cut-Loft',
  shell: 'Shell',
  fillet: 'Fillet',
  chamfer: 'Chamfer',
  mirror: 'Mirror',
  linearPattern: 'LPattern',
  circularPattern: 'CirPattern',
  plane: 'Plane',
  hole: 'Hole',
  import: 'Imported',
  sheetMetal: 'Sheet-Metal',
  baseFlange: 'Base-Flange',
  tab: 'Tab',
  edgeFlange: 'Edge-Flange',
  miterFlange: 'Miter Flange',
  hem: 'Hem',
  sketchedBend: 'SketchedBend',
  jog: 'Jog',
  unfold: 'Unfold',
  fold: 'Fold',
  flatPattern: 'Flat-Pattern',
  breakCorner: 'Break-Corner',
  closedCorner: 'Closed Corner',
  convertSheet: 'Convert-Solid',
  rip: 'Rip',
  flattenBends: 'Flatten-Bends',
  processBends: 'Process-Bends',
  loftedBend: 'Lofted Bend',
  formTool: 'Form Tool',
  coordSys: 'Coordinate System',
  ...MORE_NAMES,
  structuralMember: 'Structural Member',
  trimExtend: 'Trim/Extend',
  endCap: 'End cap',
  gusset: 'Gusset',
  roomWalls: 'Walls',
};

export function featureName(part: PartDoc, type: FeatureType | 'tab', op?: 'boss' | 'cut', thin?: boolean): string {
  let base = FEATURE_BASE[op ? `${type}:${op}` : type] ?? 'Feature';
  if (thin && type === 'extrude') base = op === 'cut' ? 'Cut-Extrude-Thin' : 'Extrude-Thin';
  return uniqueName(
    base,
    part.features.map((f) => f.name),
  );
}

/** "D1@Sketch1" style names for every dimension that drives a part, with its value. */
export function partDimensions(part: PartDoc): { key: string; value: number; featureId: Id; angle?: boolean; count?: boolean }[] {
  const out: { key: string; value: number; featureId: Id; angle?: boolean; count?: boolean }[] = [];
  for (const f of part.features) {
    const push = (name: string, value: number, angle?: boolean) =>
      out.push({ key: `${name}@${f.name}`, value, featureId: f.id, angle, ...((f.type === 'linearPattern' && name === 'D2') || (f.type === 'circularPattern' && name === 'D1') ? { count: true } : {}) });
    switch (f.type) {
      case 'sketch':
        for (const d of f.dims) if (!d.driven) push(d.name, d.value, d.type === 'angle');
        break;
      case 'extrude':
        if (f.end !== 'throughAll') push('D1', f.depth);
        if (f.depth2) push('D2', f.depth2);
        if (f.thin) push('D5', f.thin);
        break;
      case 'revolve':
        push('D1', f.angle, true);
        break;
      case 'shell':
        push('D1', f.thickness);
        break;
      case 'fillet':
        push('D1', f.radius);
        break;
      case 'chamfer':
        push('D1', f.distance);
        break;
      case 'plane':
        push('D1', f.offset);
        break;
      case 'linearPattern':
        push('D1', f.spacing);
        push('D2', f.count);
        break;
      case 'circularPattern':
        push('D1', f.count);
        push('D2', f.angle, true);
        break;
      case 'hole':
        push('D1', f.diameter);
        if (f.depth !== null) push('D2', f.depth);
        break;
      case 'sheetMetal':
        push('Thickness', f.params.thickness);
        push('BendRadius', f.params.radius);
        break;
      case 'baseFlange':
        push('D1', f.depth);
        break;
      case 'edgeFlange':
        push('D1', f.length);
        push('D2', f.angle, true);
        break;
      case 'hem':
        push('D1', f.length);
        break;
      case 'sketchedBend':
        push('D1', f.angle, true);
        break;
      case 'jog':
        push('D1', f.offset);
        push('D2', f.angle, true);
        break;
      case 'draft':
        push('D1', f.angle, true);
        break;
      case 'rib':
      case 'thicken':
        push('D1', f.thickness);
        break;
      case 'dome':
      case 'surfaceOffset':
        push('D1', f.distance);
        break;
      case 'surfaceExtrude':
        push('D1', f.depth);
        break;
      case 'surfaceRevolve':
        push('D1', f.angle, true);
        break;
      default:
        break;
    }
  }
  return out;
}

export function activeConfig(part: PartDoc, configId?: Id): Config {
  return part.configs.find((c) => c.id === (configId ?? part.activeConfig)) ?? part.configs[0];
}

/**
 * The part as one configuration sees it: dimension overrides and suppression
 * applied to a copy of the features. This is what gets built.
 */
/** Dimension values set by the part's equations (model units). */
export function equationDims(part: PartDoc): Record<string, number> {
  if (!part.globals?.length && !part.equations?.length) return {};
  const cur = partDimensions(part).map((d) => ({ key: d.key, value: d.value, plain: d.angle || d.count }));
  return solveEquations(part.globals ?? [], part.equations ?? [], cur, part.eqUnit ?? 'mm').dims;
}

export function resolveFeatures(part: PartDoc, configId?: Id): Feature[] {
  const cfg = activeConfig(part, configId);
  const dims = { ...equationDims(part), ...(cfg?.dims ?? {}) };
  if (!cfg || (!Object.keys(dims).length && !Object.keys(cfg.suppressed).length)) return part.features;
  return part.features.map((f0) => {
    let f = f0;
    if (cfg.suppressed[f.id] !== undefined) f = { ...f, suppressed: cfg.suppressed[f.id] };
    const v = (name: string): number | undefined => dims[`${name}@${f0.name}`];
    switch (f.type) {
      case 'sketch': {
        // Walk each overridden dimension to its value so the sketch keeps its shape.
        for (const d of f.dims) {
          const val = v(d.name);
          if (val === undefined || d.driven || val === d.value) continue;
          const r = setDimension(f, d.id, val);
          f = { ...f, points: r.points, entities: r.entities, dims: f.dims.map((x) => (x.id === d.id ? { ...x, value: val } : x)) };
        }
        return f;
      }
      case 'extrude':
        return { ...f, depth: v('D1') ?? f.depth, depth2: v('D2') ?? f.depth2, thin: v('D5') ?? f.thin };
      case 'revolve':
        return { ...f, angle: v('D1') ?? f.angle };
      case 'shell':
        return { ...f, thickness: v('D1') ?? f.thickness };
      case 'fillet':
        return { ...f, radius: v('D1') ?? f.radius };
      case 'chamfer':
        return { ...f, distance: v('D1') ?? f.distance };
      case 'plane':
        return { ...f, offset: v('D1') ?? f.offset };
      case 'linearPattern':
        return { ...f, spacing: v('D1') ?? f.spacing, count: Math.round(v('D2') ?? f.count) };
      case 'circularPattern':
        return { ...f, count: Math.round(v('D1') ?? f.count), angle: v('D2') ?? f.angle };
      case 'hole':
        return { ...f, diameter: v('D1') ?? f.diameter, depth: f.depth === null ? null : (v('D2') ?? f.depth) };
      case 'sheetMetal':
        return { ...f, params: { ...f.params, thickness: v('Thickness') ?? f.params.thickness, radius: v('BendRadius') ?? f.params.radius } };
      case 'baseFlange':
        return { ...f, depth: v('D1') ?? f.depth };
      case 'edgeFlange':
        return { ...f, length: v('D1') ?? f.length, angle: v('D2') ?? f.angle };
      case 'hem':
        return { ...f, length: v('D1') ?? f.length };
      case 'sketchedBend':
        return { ...f, angle: v('D1') ?? f.angle };
      case 'jog':
        return { ...f, offset: v('D1') ?? f.offset, angle: v('D2') ?? f.angle };
      case 'draft':
      case 'surfaceRevolve':
        return { ...f, angle: v('D1') ?? f.angle };
      case 'rib':
      case 'thicken':
        return { ...f, thickness: v('D1') ?? f.thickness };
      case 'dome':
      case 'surfaceOffset':
        return { ...f, distance: v('D1') ?? f.distance };
      case 'surfaceExtrude':
        return { ...f, depth: v('D1') ?? f.depth };
      default:
        return f;
    }
  });
}

/** Set one named dimension ("D1@Sketch1"): in the active configuration if it is not Default, else on the feature itself. */
export function setPartDimension(part: PartDoc, key: string, value: number, thisConfigOnly = false): PartDoc {
  const cfg = activeConfig(part);
  if (thisConfigOnly || (cfg !== part.configs[0] && cfg.dims[key] !== undefined)) {
    return { ...part, configs: part.configs.map((c) => (c.id === cfg.id ? { ...c, dims: { ...c.dims, [key]: value } } : c)) };
  }
  const [name, featName] = key.split('@');
  return {
    ...part,
    features: part.features.map((f): Feature => {
      if (f.name !== featName) return f;
      switch (f.type) {
        case 'sketch':
          return { ...f, dims: f.dims.map((d) => (d.name === name ? { ...d, value } : d)) };
        case 'extrude':
          return name === 'D1' ? { ...f, depth: value } : name === 'D2' ? { ...f, depth2: value } : { ...f, thin: value };
        case 'revolve':
          return { ...f, angle: value };
        case 'shell':
          return { ...f, thickness: value };
        case 'fillet':
          return { ...f, radius: value };
        case 'chamfer':
          return { ...f, distance: value };
        case 'plane':
          return { ...f, offset: value };
        case 'linearPattern':
          return name === 'D1' ? { ...f, spacing: value } : { ...f, count: Math.max(1, Math.round(value)) };
        case 'circularPattern':
          return name === 'D1' ? { ...f, count: Math.max(1, Math.round(value)) } : { ...f, angle: value };
        case 'hole':
          return name === 'D1' ? { ...f, diameter: value } : { ...f, depth: value };
        case 'sheetMetal':
          return { ...f, params: name === 'Thickness' ? { ...f.params, thickness: value, gauge: undefined } : { ...f.params, radius: value } };
        case 'baseFlange':
          return { ...f, depth: value };
        case 'edgeFlange':
          return name === 'D1' ? { ...f, length: value } : { ...f, angle: value };
        case 'hem':
          return { ...f, length: value };
        case 'sketchedBend':
          return { ...f, angle: value };
        case 'jog':
          return name === 'D1' ? { ...f, offset: value } : { ...f, angle: value };
        case 'draft':
        case 'surfaceRevolve':
          return { ...f, angle: value };
        case 'rib':
        case 'thicken':
          return { ...f, thickness: value };
        case 'dome':
        case 'surfaceOffset':
          return { ...f, distance: value };
        case 'surfaceExtrude':
          return { ...f, depth: value };
        default:
          return f;
      }
    }),
  };
}

/** The sketches a feature is built from (they show nested under it in the tree). */
export function sketchesOf(f: Feature): Id[] {
  switch (f.type) {
    case 'extrude':
    case 'revolve':
    case 'hole':
    case 'baseFlange':
    case 'miterFlange':
    case 'sketchedBend':
    case 'jog':
    case 'formTool':
    case 'rib':
    case 'surfaceExtrude':
    case 'surfaceRevolve':
    case 'surfacePlanar':
    case 'roomWalls':
      return [f.sketchId];
    case 'surfaceTrim':
      return f.toolSketchId ? [f.toolSketchId] : [];
    case 'sweep':
      return [f.profileId, f.pathId];
    case 'loft':
    case 'loftedBend':
      return f.profileIds;
    default:
      return [];
  }
}

/** Why a feature cannot take this name (null = it can). Names are part of dimension names like "D1@Sketch1". */
export function featureNameProblem(part: PartDoc, id: Id, name: string): string | null {
  if (!name.trim()) return 'A feature needs a name.';
  if (/[@"]/.test(name)) return 'A feature name cannot contain @ or a double quote: they are used in dimension names such as "D1@Sketch1".';
  if (part.features.some((f) => f.id !== id && f.name === name)) return `Another feature is already called "${name}". Pick a different name.`;
  return null;
}

/** Swap the feature name inside quoted dimension names ("D1@Old") in an equation. */
const renameInExpr = (expr: string, rekey: (k: string) => string): string => expr.replace(/"([^"]*)"/g, (_m, n: string) => `"${rekey(n)}"`);

/**
 * Rename a feature and everything that points at its dimensions by name:
 * configuration values ("D1@Sketch1" in a design table), equations, and
 * model dimensions hidden in drawing views. Without this a rename silently
 * drops those.
 */
export function renameFeature(project: Project, partId: Id, featureId: Id, name: string): Project {
  const part = project.docs.find((d) => d.id === partId);
  if (part?.kind !== 'part') return project;
  const f = part.features.find((x) => x.id === featureId);
  if (!f || f.name === name || featureNameProblem(part, featureId, name)) return project;
  const tail = `@${f.name}`;
  const rekey = (k: string): string => (k.endsWith(tail) && k.length > tail.length ? `${k.slice(0, -f.name.length)}${name}` : k);
  const next: PartDoc = {
    ...part,
    features: part.features.map((x) => (x.id === featureId ? ({ ...x, name } as Feature) : x)),
    configs: part.configs.map((c) => (Object.keys(c.dims).some((k) => rekey(k) !== k) ? { ...c, dims: Object.fromEntries(Object.entries(c.dims).map(([k, v]) => [rekey(k), v])) } : c)),
    ...(part.globals ? { globals: part.globals.map((e) => ({ ...e, expr: renameInExpr(e.expr, rekey) })) } : {}),
    ...(part.equations ? { equations: part.equations.map((e) => ({ ...e, name: rekey(e.name), expr: renameInExpr(e.expr, rekey) })) } : {}),
  };
  return {
    ...project,
    docs: project.docs.map((d) => {
      if (d.id === partId) return next;
      if (d.kind !== 'drawing') return d;
      let touched = false;
      const sheets = d.sheets.map((sh) => ({
        ...sh,
        views: sh.views.map((v) => {
          if (v.model !== partId || !v.hiddenDims?.some((k) => rekey(k) !== k)) return v;
          touched = true;
          return { ...v, hiddenDims: v.hiddenDims.map(rekey) };
        }),
      }));
      return touched ? { ...d, sheets } : d;
    }),
  };
}

/**
 * Rename a global variable and every equation that uses it. Nothing is rewritten when the new
 * name is empty or already taken, so typing through another variable's name cannot merge the two.
 */
export function renameGlobal(part: PartDoc, index: number, name: string): PartDoc {
  const globals = part.globals ?? [];
  const g = globals[index];
  if (!g || g.name === name) return part;
  const clash = !name || !g.name || globals.some((x, i) => i !== index && (x.name === name || x.name === g.name));
  const rekey = (k: string): string => (!clash && k === g.name ? name : k);
  return {
    ...part,
    globals: globals.map((e, i) => (i === index ? { ...e, name, expr: renameInExpr(e.expr, rekey) } : { ...e, expr: renameInExpr(e.expr, rekey) })),
    ...(part.equations ? { equations: part.equations.map((e) => ({ ...e, expr: renameInExpr(e.expr, rekey) })) } : {}),
  };
}

export function isProject(value: unknown): value is Project {
  const p = value as Project;
  return !!p && p.version === 2 && Array.isArray(p.docs) && Array.isArray(p.materials);
}

export function materialFor(project: Project, name: string): Material {
  return project.materials.find((m) => m.name === name) ?? { name, kind: 'solid', color: '#d8c3a0' };
}
