import type { Dimension } from './measure';
import { qRotate, type Quat } from './quat';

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
 * Anything placed in the model as a block: a board, or a wall. Local axes
 * 0, 1, 2 are length, width and thickness (see faces.ts). `position` and
 * `orientation` place the block square to the world; `rotation`, when set,
 * then turns it about its own centre to any angle.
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
  /**
   * A free turn about the block's centre, as a quaternion [x, y, z, w],
   * applied after `orientation`. Missing means not turned. Sizes never
   * change with it, so the cut list is the same however a part is turned.
   */
  rotation?: Quat;
}

export interface Board extends Solid {
  material: string; // Material name
  /** The assembly this part belongs to, if any. */
  assemblyId?: string;
  /**
   * Fixed in its assembly, like "(f)" in SolidWorks: mates never move it on
   * its own and it cannot be dragged or turned; the other parts are mated to
   * it. The first part put in an assembly is fixed. Moving the whole assembly
   * still carries it along.
   */
  fixed?: boolean;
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
 * One straight edge of a block: it runs along local `axis`, where the faces
 * on `sides` of the other two local axes (in increasing order) meet.
 */
export interface EdgeRef {
  axis: 0 | 1 | 2;
  sides: [0 | 1, 0 | 1];
}

/** One corner of a block: which side of each local axis (length, width, thickness). */
export type CornerRef = [0 | 1, 0 | 1, 0 | 1];

/** What one end of a mate grabs: a face, an edge or a corner of a board or wall. */
export interface MateEnd {
  id: string;
  face?: FaceRef;
  edge?: EdgeRef;
  corner?: CornerRef;
}

/**
 * A mate holds something on one part against something on another part or a
 * wall, like a SolidWorks mate:
 * - "touch" (face to face): the faces look at each other and touch, `offset`
 *   mm apart.
 * - "flush": the faces look the same way and line up, `offset` mm along the
 *   target face's normal.
 * - "edge": the two edges line up in one straight line (the part can still
 *   slide along it).
 * - "corner": the two corners meet at one point.
 * Faces and edges that are not already lined up turn the part so they are.
 * The mated part moves; the target stays. When the target is outside the
 * assembly the whole assembly moves (and turns) with the part, so a mate to a
 * wall carries the whole vanity to the wall.
 */
export interface Mate {
  id: string;
  kind: 'touch' | 'flush' | 'edge' | 'corner';
  /** The part that moves (always in the assembly). */
  part: MateEnd;
  /** What it is held against: a board, or a wall. */
  target: MateEnd;
  offset: number;
  /**
   * Edge mates only: whether the two edges run the same way (true) or
   * opposite ways (false). Flipping it turns the part end for end.
   */
  aligned?: boolean;
}

/**
 * A named group of parts that move together and are held together by mates.
 * An assembly can sit inside a bigger one as a sub-assembly (`parentId`),
 * like a drawer inside a vanity: it moves as one unit in its parent, and the
 * parent's mates move it whole.
 */
export interface Assembly {
  id: string;
  name: string;
  mates: Mate[];
  /** The assembly this one sits inside, if it is a sub-assembly. */
  parentId?: string;
  /** Fixed in its parent assembly, like a fixed part: the parent's mates never move it. */
  fixed?: boolean;
}

/**
 * How a reference plane is placed, like SolidWorks' planes:
 * - "standard": one of the three planes through the origin.
 * - "offset": parallel to another plane, `offset` mm along its normal.
 * - "face": on a face of a part, `offset` mm out from it. It follows the part.
 */
export type PlaneRef =
  | { kind: 'standard'; which: 'front' | 'top' | 'right' }
  | { kind: 'offset'; planeId: string; offset: number }
  | { kind: 'face'; boardId: string; face: FaceRef; offset: number };

/**
 * A flat reference plane to sketch on in free space. It is a block with no
 * thickness, so sketches on a plane work exactly like sketches on a board
 * face: (0, 0) is its low corner. The standard planes have no size at all, so
 * their (0, 0) is the origin; a plane made on a face is the size of the face. Planes are never parts: they are not in the
 * cut list. `material` is what parts extruded from its sketches are made of.
 */
export interface Plane extends Board {
  kind: 'plane';
  ref: PlaneRef;
  /** The side sketches go on; extrudes come out of it along its normal. */
  face: FaceRef;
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
  /**
   * Reference planes. The Front, Top and Right planes are always there (see
   * planes.ts); they are only stored once something is sketched on them.
   */
  planes?: Plane[];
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

/**
 * The box square to the world that holds a board or wall, turned or not.
 * For a part that is not turned this is exactly its block.
 */
export function boardBox(b: Solid): Box {
  const s = worldSize(b);
  if (!b.rotation) {
    return {
      min: [...b.position] as [number, number, number],
      max: [b.position[0] + s[0], b.position[1] + s[1], b.position[2] + s[2]],
    };
  }
  // Half of the turned box's reach along each world axis.
  const half: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const axis: [number, number, number] = [0, 0, 0];
    axis[i] = s[i] / 2;
    const r = qRotate(b.rotation, axis);
    for (let j = 0; j < 3; j++) half[j] += Math.abs(r[j]);
  }
  const tidy = (v: number) => Math.round(v * 1e6) / 1e6;
  const c = [0, 1, 2].map((i) => b.position[i] + s[i] / 2);
  return {
    min: [0, 1, 2].map((i) => tidy(c[i] - half[i])) as [number, number, number],
    max: [0, 1, 2].map((i) => tidy(c[i] + half[i])) as [number, number, number],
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
