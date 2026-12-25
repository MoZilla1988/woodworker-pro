// Room mode on screen: which faces of a Walls part are floor, wall or trim,
// and the cutaway that hides the walls standing between the camera and the room.

import type { BuiltPart } from '../lib/build';
import type { Frame, PartDoc } from '../lib/doc';
import { STD_FRAMES } from '../lib/frames';
import type { Appearance } from '../lib/appearance';
import type { Vec3 } from '../lib/quat';
import { floorOutlines, onFloor, planLines, roomModel, wallAt, wallInTheWay, type P2, type RoomModel, type Wall } from '../lib/room';

export interface RoomFaces {
  model: RoomModel;
  frame: Frame;
  /** For each face of the built part: the wall it belongs to (-1 for the floor) and what it is. */
  wall: Int32Array;
  kind: ('floor' | 'wall' | 'trim')[];
  floors: P2[][];
  pad: number;
}

/** What `pick` and the drawing code need to leave hidden walls out. */
export interface Skip {
  key: string;
  faces: Set<number>;
  /** Is this point (part space) on a hidden wall only: not also on a wall that shows, or the floor? */
  point: (p: Vec3) => boolean;
}

const cache = new WeakMap<BuiltPart, RoomFaces | null>();
const skips = new WeakMap<BuiltPart, Map<string, Skip>>();

const plan = (f: Frame, p: Vec3): [number, number, number] => {
  const d: Vec3 = [p[0] - f.o[0], p[1] - f.o[1], p[2] - f.o[2]];
  return [d[0] * f.x[0] + d[1] * f.x[1] + d[2] * f.x[2], d[0] * f.y[0] + d[1] * f.y[1] + d[2] * f.y[2], d[0] * f.n[0] + d[1] * f.n[1] + d[2] * f.n[2]];
};

/** Sort the faces of a built Walls part into floor, walls and trim. Null if the part is not a room. */
export function roomFaces(part: PartDoc, built: BuiltPart): RoomFaces | null {
  const hit = cache.get(built);
  if (hit !== undefined) return hit;
  const model = part.room ? roomModel(part) : null;
  if (!model) {
    cache.set(built, null);
    return null;
  }
  const pl = model.sketch.plane;
  const frame = pl.kind === 'std' ? STD_FRAMES[pl.which] : STD_FRAMES.top;
  const pad = (model.baseboard?.thickness ?? 0) + 1;
  const n = built.faces.length;
  const wall = new Int32Array(n).fill(-1);
  const kind: RoomFaces['kind'] = new Array(n).fill('floor');
  const bodies = built.bodies?.length ? built.bodies : [{ firstFace: 0, faces: n }];
  for (const b of bodies) {
    // The top face of a body says what it is: a wall's top is at the wall height, in the wall's outline.
    let top: [number, number, number] | null = null;
    for (let i = b.firstFace; i < b.firstFace + b.faces; i++) {
      const f = built.faces[i];
      if (!f || f.sig.kind !== 'plane') continue;
      const up = f.sig.n[0] * frame.n[0] + f.sig.n[1] * frame.n[1] + f.sig.n[2] * frame.n[2];
      if (up < 0.99) continue;
      const q = plan(frame, f.sig.p);
      if (!top || q[2] > top[2]) top = q;
    }
    if (!top || top[2] < 0.5) continue;
    const w = wallAt(model.walls, [top[0], top[1]], pad);
    if (!w) continue;
    const isTrim = !!model.baseboard && top[2] < model.height - 0.5 && Math.abs(top[2] - model.baseboard.height) < 0.5;
    for (let i = b.firstFace; i < b.firstFace + b.faces; i++) {
      wall[i] = model.walls.indexOf(w);
      kind[i] = isTrim ? 'trim' : 'wall';
    }
  }
  const out: RoomFaces = { model, frame, wall, kind, floors: floorOutlines(planLines(model.sketch)), pad };
  cache.set(built, out);
  return out;
}

const FLOOR_LOOK: Appearance = { id: 'oak', color: '#c8a877', scale: 1.4 };
const TRIM_LOOK: Appearance = { id: 'painted', color: '#ffffff' };
const looks = new WeakMap<BuiltPart, Map<number, Appearance>>();

/** How a room looks before anyone paints it: a wood floor and white trim (the walls take the part's appearance). */
export function roomLooks(part: PartDoc, built: BuiltPart): Map<number, Appearance> | undefined {
  const hit = looks.get(built);
  if (hit) return hit;
  const rf = roomFaces(part, built);
  if (!rf) return undefined;
  const out = new Map<number, Appearance>();
  rf.kind.forEach((k, i) => {
    if (k === 'floor') out.set(i, FLOOR_LOOK);
    else if (k === 'trim') out.set(i, TRIM_LOOK);
  });
  looks.set(built, out);
  return out;
}

/**
 * The cutaway for a view direction (`view`: the way the camera looks, in the part's space):
 * the walls between the camera and the room are left out. Null when nothing is hidden.
 */
export function roomSkip(part: PartDoc, built: BuiltPart, view: Vec3): Skip | null {
  const rf = roomFaces(part, built);
  if (!rf) return null;
  const v: P2 = [view[0] * rf.frame.x[0] + view[1] * rf.frame.x[1] + view[2] * rf.frame.x[2], view[0] * rf.frame.y[0] + view[1] * rf.frame.y[1] + view[2] * rf.frame.y[2]];
  const hidden: Wall[] = rf.model.walls.filter((w) => wallInTheWay(w, v));
  if (!hidden.length) return null;
  const key = hidden.map((w) => w.index).join(',');
  let per = skips.get(built);
  if (!per) skips.set(built, (per = new Map()));
  let skip = per.get(key);
  if (skip) return skip;
  const hiddenIdx = new Set(hidden.map((w) => rf.model.walls.indexOf(w)));
  const shown = rf.model.walls.filter((w) => !hidden.includes(w));
  const faces = new Set<number>();
  rf.wall.forEach((w, i) => {
    if (hiddenIdx.has(w)) faces.add(i);
  });
  skip = {
    key,
    faces,
    point: (p) => {
      const q = plan(rf.frame, p);
      const at: P2 = [q[0], q[1]];
      if (!wallAt(hidden, at, rf.pad)) return false;
      if (wallAt(shown, at, rf.pad > 1 ? rf.pad : 0.05)) return false;
      return !(q[2] <= 0.05 && onFloor(rf.floors, at));
    },
  };
  per.set(key, skip);
  return skip;
}

/** The outlines of the hidden walls on the floor (part space), so it still shows where they stand. */
export function hiddenWallOutlines(part: PartDoc, built: BuiltPart, skip: Skip | null): Vec3[][] {
  const rf = roomFaces(part, built);
  if (!rf || !skip) return [];
  const idx = new Set(skip.key.split(',').map(Number));
  const f = rf.frame;
  const at = (p: P2): Vec3 => [f.o[0] + f.x[0] * p[0] + f.y[0] * p[1], f.o[1] + f.x[1] * p[0] + f.y[1] * p[1], f.o[2] + f.x[2] * p[0] + f.y[2] * p[1]];
  return rf.model.walls.filter((w) => idx.has(w.index)).map((w) => [...w.quad, w.quad[0]].map(at));
}
