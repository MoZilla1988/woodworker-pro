import type { Dimension } from './measure';

// The project model. Every part is a board: a rectangular block with a length
// (always along the grain), a width and a thickness. Lengths are in mm.

export type Axis = 'x' | 'y' | 'z';

/** Which world axis each board dimension runs along. Y is up. */
export interface Orientation {
  length: Axis;
  width: Axis;
  thickness: Axis;
}

export type StockKind = 'sheet' | 'solid';

export interface Material {
  name: string;
  kind: StockKind;
  color: string;
}

/** One side of one board-local axis (0 length, 1 width, 2 thickness). */
export interface FaceRef {
  axis: 0 | 1 | 2;
  side: 0 | 1;
}

/**
 * A corner of a closed outline. `bulge` shapes the segment from this point to
 * the next: 0 or missing is a straight line; otherwise it is an arc whose
 * sagitta is bulge x half the chord, bowing to the right of the direction of
 * travel (negative bows left). +-1 is a half circle.
 */
export interface ProfilePoint {
  u: number;
  v: number;
  bulge?: number;
}

/** A 2D shape on a face, in mm from the face's low corner (see faces.ts). */
export type SketchShape =
  | { kind: 'rect'; u: number; v: number; w: number; h: number; r?: number }
  | { kind: 'circle'; u: number; v: number; d: number }
  | { kind: 'profile'; points: ProfilePoint[] };

/** A shaped board: an outline extruded through the board along one local axis. */
export interface Profile {
  axis: 0 | 1 | 2;
  points: ProfilePoint[];
}

/**
 * Copies of a sketch shape on the same face: a row along the face's u
 * direction, and rows of those along v. Steps are mm from one copy to the next.
 */
export interface Repeat {
  /** Copies along u (1 = just the shape). */
  countU: number;
  stepU: number;
  /** Rows along v (1 = one row). */
  countV: number;
  stepV: number;
}

/**
 * A sketch: a shape drawn on one face of a board, kept with the board so it
 * shows in the feature tree and can be reopened and edited. A cut or an
 * extrude is made from a sketch and rebuilds when the sketch changes.
 */
export interface Sketch {
  id: string;
  /** "Sketch 1", "Sketch 2", ... numbered across the whole project. */
  name: string;
  face: FaceRef;
  /** Null while nothing has been drawn yet. */
  shape: SketchShape | null;
  /** Copies of the shape in a row or grid. */
  repeat?: Repeat;
}

/** Material removed from a board: a sketch cut into a face. */
export interface Cut {
  id: string;
  /** The sketch this cut was made from; face, shape and repeat are copied from it. */
  sketchId?: string;
  face: FaceRef;
  shape: SketchShape;
  /** Depth into the face in mm, or null for all the way through. */
  depth: number | null;
  /** Copies of the shape, all cut the same way. */
  repeat?: Repeat;
}

/**
 * How a board was made by extruding a sketch out of another board's face, so
 * the sketch and distance can be edited later. Boards made together from
 * copies share a `group`; `index` is the copy this board came from.
 */
export interface ExtrudeSource {
  boardId: string;
  /** The sketch on that board this was extruded from; face, shape and repeat are copied from it. */
  sketchId?: string;
  face: FaceRef;
  shape: SketchShape;
  distance: number;
  repeat?: Repeat;
  group: string;
  index: number;
}

/**
 * Anything placed in the model as an axis-aligned block: a board, or a wall.
 * Local axes 0, 1, 2 are length, width and thickness (see faces.ts).
 */
export interface Solid {
  id: string;
  name: string;
  length: number;
  width: number;
  thickness: number;
  /** Minimum corner of the block's box in world space, mm. */
  position: [number, number, number];
  orientation: Orientation;
}

export interface Board extends Solid {
  material: string; // Material name
  /** The assembly this part belongs to, if any. */
  assemblyId?: string;
  /** Sketches drawn on this board's faces, oldest first. */
  sketches?: Sketch[];
  /** Holes, pockets and cutouts. Missing in files saved before Phase 1. */
  cuts?: Cut[];
  /** Outline for a shaped (non-rectangular) board; its box is the rough stock. */
  profile?: Profile;
  /** Set when the board was extruded from a sketch on another board. */
  source?: ExtrudeSource;
}

/**
 * A wall or floor the furniture sits against. Walls are not parts: they are
 * never in the cut list, but boards snap to them and assemblies attach to them
 * with mates. A wall is a block like a board: a back wall runs its length
 * along x and its width up y, with its thickness along z.
 */
export interface Wall extends Solid {
  kind: 'wall';
}

/** One face of a board, or of a wall. */
export interface FaceOn {
  id: string;
  face: FaceRef;
}

/**
 * A mate holds a face of one part at a set distance from a face of something
 * else: another part, or a wall. Both faces must look along the same world
 * axis. When they look at each other the parts touch ("face to face"); when
 * they look the same way the faces line up ("flush"). `offset` is the gap in
 * mm, measured outward from the target face (face to face) or along the target
 * face's normal (flush). The mated part moves; the target stays. When the
 * target is outside the assembly the whole assembly moves with the part, so a
 * mate to a wall carries the whole vanity to the wall.
 */
export interface Mate {
  id: string;
  kind: 'touch' | 'flush';
  /** The part that moves (always in the assembly). */
  part: FaceOn;
  /** What it is held against: a board, or a wall. */
  target: FaceOn;
  offset: number;
}

/** A named group of parts that move together and are held together by mates. */
export interface Assembly {
  id: string;
  name: string;
  mates: Mate[];
}

export interface Project {
  version: 1;
  name: string;
  materials: Material[];
  boards: Board[];
  /** Measurements kept on screen with the tape measure. */
  dimensions?: Dimension[];
  /** Walls and floors the furniture sits against. */
  walls?: Wall[];
  /** Named groups of parts; parts point at theirs with `assemblyId`. */
  assemblies?: Assembly[];
}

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
];

export const ORIENTATIONS: Record<string, Orientation> = {
  flat: { length: 'x', width: 'z', thickness: 'y' }, // like a shelf or top
  side: { length: 'y', width: 'z', thickness: 'x' }, // like a cabinet side
  back: { length: 'x', width: 'y', thickness: 'z' }, // like a back or apron
  leg: { length: 'y', width: 'x', thickness: 'z' }, // standing upright, face forward
};

export function newProject(): Project {
  return { version: 1, name: 'Untitled project', materials: DEFAULT_MATERIALS, boards: [] };
}

let counter = 0;
export function newId(): string {
  counter += 1;
  return `b${Date.now().toString(36)}${counter.toString(36)}`;
}

/** Size of a board along world x, y, z. */
export function worldSize(b: Solid): [number, number, number] {
  const size = { x: 0, y: 0, z: 0 };
  size[b.orientation.length] = b.length;
  size[b.orientation.width] = b.width;
  size[b.orientation.thickness] = b.thickness;
  return [size.x, size.y, size.z];
}

export interface Box {
  min: [number, number, number];
  max: [number, number, number];
}

export function boardBox(b: Solid): Box {
  const s = worldSize(b);
  return {
    min: [...b.position] as [number, number, number],
    max: [b.position[0] + s[0], b.position[1] + s[1], b.position[2] + s[2]],
  };
}

/** Rotate a board 90 degrees about the vertical axis, keeping its footprint corner. */
export function turnedOrientation(o: Orientation): Orientation {
  const swap = (a: Axis): Axis => (a === 'x' ? 'z' : a === 'z' ? 'x' : 'y');
  return { length: swap(o.length), width: swap(o.width), thickness: swap(o.thickness) };
}

export function materialFor(project: Project, name: string): Material {
  return (
    project.materials.find((m) => m.name === name) ?? { name, kind: 'solid', color: '#d8c3a0' }
  );
}

/** Basic check that loaded JSON looks like a project. */
export function isProject(value: unknown): value is Project {
  const p = value as Project;
  return (
    !!p &&
    p.version === 1 &&
    Array.isArray(p.boards) &&
    Array.isArray(p.materials) &&
    p.boards.every(
      (b) =>
        typeof b.id === 'string' &&
        typeof b.length === 'number' &&
        typeof b.width === 'number' &&
        typeof b.thickness === 'number' &&
        Array.isArray(b.position) &&
        b.position.length === 3 &&
        !!b.orientation,
    )
  );
}
