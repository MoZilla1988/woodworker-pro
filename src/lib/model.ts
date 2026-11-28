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

export interface Board {
  id: string;
  name: string;
  material: string; // Material name
  length: number;
  width: number;
  thickness: number;
  /** Minimum corner of the board's box in world space, mm. */
  position: [number, number, number];
  orientation: Orientation;
}

export interface Project {
  version: 1;
  name: string;
  materials: Material[];
  boards: Board[];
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
export function worldSize(b: Board): [number, number, number] {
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

export function boardBox(b: Board): Box {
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
