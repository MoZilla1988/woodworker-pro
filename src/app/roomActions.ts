// Room mode: what the Room tab's buttons do. A room is an assembly whose first
// component is a Walls part; furniture is dropped in as ordinary components,
// slid across the floor, and snapped to walls, corners and each other.

import { instanceLabels, instances, poseApply, poseDir, poseInverse, type Pose } from '../lib/assembly';
import { findAssembly, findDoc, newId, type AssemblyDoc, type Component, type Frame, type Id, type PartDoc, type Project } from '../lib/doc';
import { STD_FRAMES } from '../lib/frames';
import { collides } from '../lib/interference';
import { add, dot, normalize, qFromAxisAngle, qMul, qNormalize, qRotate, scale, sub, type Quat, type Vec3 } from '../lib/quat';
import {
  clashes,
  clearances,
  dragSnap,
  boxCorners,
  floorOutlines,
  movedBox,
  onFloor,
  planLines,
  rayHit,
  isRoomFeature,
  nearestWall,
  openingName,
  placeOpening,
  planBox,
  roomCentre,
  roomDefaults,
  roomModel,
  snapToCorner,
  snapToWall,
  wallAt,
  wallInTheWay,
  wallName,
  type Clash,
  type Gap,
  type Opening,
  type P2,
  type Placement,
  type PlanBox,
  type RoomInfo,
  type RoomModel,
  type RoomScene,
  type RoomWallsFeature,
  type Wall,
} from '../lib/room';
import { makeRoom, type NewRoom } from '../lib/roomdoc';
import { editSketch, exitSketch, viewBus } from './actions';
import { assemblyBox } from './assemblyActions';
import { getBuilt } from './built';
import { commit, commitDoc, commitFrom, getState, replaceDoc, setState, toast, transient, type AppState, type Sel } from './store';

// ---------------------------------------------------------------- the open room

export interface OpenRoom {
  asm: AssemblyDoc;
  info: RoomInfo;
  /** The walls component and its part. */
  comp: Component;
  part: PartDoc;
  model: RoomModel;
  /** The floor plan's plane in the Walls part. */
  frame: Frame;
  pose: Pose;
}

export function roomIn(project: Project, asmId: Id | null | undefined): OpenRoom | null {
  const asm = findAssembly(project, asmId);
  const info = asm?.room;
  if (!asm || !info) return null;
  const comp = asm.components.find((c) => c.id === info.walls);
  const part = comp ? findDoc(project, comp.ref) : null;
  if (!comp || part?.kind !== 'part') return null;
  const model = roomModel(part);
  if (!model) return null;
  const plane = model.sketch.plane;
  const frame = plane.kind === 'std' ? STD_FRAMES[plane.which] : STD_FRAMES.top;
  return { asm, info, comp, part, model, frame, pose: { pos: comp.pos, quat: comp.quat } };
}

/** The room being worked on: the open assembly, if it is a room. */
export const openRoom = (s: AppState = getState()): OpenRoom | null => roomIn(s.project, s.context?.asmId ?? s.active);

/** A point in the assembly as floor plan x, y and height off the floor. */
export function toPlan(r: OpenRoom, w: Vec3): [number, number, number] {
  const d = sub(poseApply(poseInverse(r.pose), w), r.frame.o);
  return [dot(d, r.frame.x), dot(d, r.frame.y), dot(d, r.frame.n)];
}

export function toWorld(r: OpenRoom, x: number, y: number, h = 0): Vec3 {
  const f = r.frame;
  return poseApply(r.pose, [f.o[0] + f.x[0] * x + f.y[0] * y + f.n[0] * h, f.o[1] + f.x[1] * x + f.y[1] * y + f.n[1] * h, f.o[2] + f.x[2] * x + f.y[2] * y + f.n[2] * h]);
}

/** The room's own directions in the assembly: along plan x, along plan y, and up. */
export function roomAxes(r: OpenRoom): { x: Vec3; y: Vec3; up: Vec3 } {
  return { x: poseDir(r.pose, r.frame.x), y: poseDir(r.pose, r.frame.y), up: poseDir(r.pose, r.frame.n) };
}

/** The local box around a component (a part's solid, or everything in a sub-assembly). */
function localBox(project: Project, c: Component): { min: Vec3; max: Vec3 } | null {
  const doc = findDoc(project, c.ref);
  if (doc?.kind === 'part') return getBuilt(doc, c.config)?.bbox ?? null;
  if (doc?.kind === 'assembly') return assemblyBox(project, doc);
  return null;
}

/** The box around a component on the floor plan, squared up with the component's own sides. */
export function pieceBox(r: OpenRoom, project: Project, c: Component, name: string, at: Pose = { pos: c.pos, quat: c.quat }): PlanBox | null {
  const b = localBox(project, c);
  if (!b) return null;
  const pts: [number, number, number][] = [];
  for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) pts.push(toPlan(r, poseApply(at, [x, y, z])));
  const ax = roomAxes(r);
  let e1: P2 = [1, 0];
  for (const axis of [[1, 0, 0], [0, 0, 1], [0, 1, 0]] as Vec3[]) {
    const d = poseDir(at, axis);
    const v: P2 = [dot(d, ax.x), dot(d, ax.y)];
    if (Math.hypot(v[0], v[1]) > 0.5) {
      e1 = v;
      break;
    }
  }
  const box = planBox(c.id, name, pts, e1);
  // The back of a piece is the side away from its Front view (the part's -Z), as long as it is not lying on it.
  const bd = poseDir(at, [0, 0, -1]);
  const back: P2 = [dot(bd, ax.x), dot(bd, ax.y)];
  const len = Math.hypot(back[0], back[1]);
  return len > 0.5 ? { ...box, back: [back[0] / len, back[1] / len] } : box;
}

/** Every piece in the room (not the walls, nothing hidden or suppressed), as boxes on the floor plan. */
export function pieceBoxes(r: OpenRoom, project: Project): PlanBox[] {
  const labels = instanceLabels(project, r.asm);
  return r.asm.components.flatMap((c) => {
    if (c.id === r.comp.id || c.hidden || c.suppressed) return [];
    const b = pieceBox(r, project, c, labels.get(c.id) ?? 'piece');
    return b ? [b] : [];
  });
}

/** The piece that is selected (a component, or a face of one), if any. */
export function selectedPiece(r: OpenRoom, sel: Sel[] = getState().sel): Component | null {
  for (const x of sel) {
    if (x.k !== 'comp' && x.k !== 'geo') continue;
    const c = r.asm.components.find((k) => k.id === x.path[0]);
    if (c && c.id !== r.comp.id) return c;
  }
  return null;
}

// ---------------------------------------------------------------- a new room

export function createRoom(o: NewRoom): void {
  const s = getState();
  const made = makeRoom(s.project, o);
  commit(made.project, { open: [...s.open, made.asm.id], active: made.asm.id, sel: [], cmd: null, sketch: null, context: null, dialog: null, leftTab: 'tree', tab: 'Room', walk: false });
  toast('Your room is ready. Insert Components to bring in a cabinet, then drag it: it slides on the floor and snaps to the walls.');
}

// ---------------------------------------------------------------- walls, doors and windows

const wallsFeature = (r: OpenRoom): RoomWallsFeature => r.model.feature;

function putWalls(r: OpenRoom, f: RoomWallsFeature): Project {
  const s = getState();
  return replaceDoc(s.project, { ...r.part, features: r.part.features.map((x) => (x.id === f.id ? f : x)) });
}

/** Edit Floor Plan: open the plan sketch in place, with the furniture still showing. */
export function editFloorPlan(): void {
  const s = getState();
  const r = openRoom();
  if (!r) return;
  if (s.sketch) {
    exitSketch(true);
    return;
  }
  setState({ walk: false, context: { asmId: r.asm.id, path: [r.comp.id], partId: r.part.id }, sel: [], cmd: null });
  editSketch(r.model.sketch.id);
  viewBus.emit({ t: 'orient', which: 'top' });
  toast('Drag the corners, double-click a size to change it, or draw more lines for an L-shaped room. Each line is the inside face of a wall. Exit Sketch when done.');
}

export function startWalls(): void {
  const r = openRoom();
  if (!r) return;
  setState({ cmd: { t: 'roomWalls', before: getState().project }, leftTab: 'pm', sel: [] });
}

export function setWalls(patch: Partial<RoomWallsFeature>): void {
  const r = openRoom();
  if (!r) return;
  transient(putWalls(r, { ...wallsFeature(r), ...patch }), true);
}

/** The green check of the Walls, Door and Window PropertyManagers. */
export function okRoomEdit(): void {
  const c = getState().cmd;
  if (c?.t !== 'roomWalls' && c?.t !== 'opening') return;
  commitFrom(c.before);
  setState({ cmd: null, leftTab: 'tree' });
}

export function cancelRoomEdit(): void {
  const c = getState().cmd;
  if (c?.t !== 'roomWalls' && c?.t !== 'opening') return;
  transient(c.before, true);
  setState({ cmd: null, leftTab: 'tree' });
}

/** Is this wall one the cutaway is hiding right now? */
function hiddenWall(r: OpenRoom, w: Wall): boolean {
  if (!camera || getState().walk || r.info.cutaway === false) return false;
  const f = qRotate(camera.capture().quat, [0, 0, -1]);
  const ax = roomAxes(r);
  return wallInTheWay(w, [dot(f, ax.x), dot(f, ax.y)]);
}

/** Where a new opening can go: the first wall with room for it, in the middle. */
function freeSpot(r: OpenRoom, width: number): { wall: Wall; at: number } | null {
  const taken = (w: Wall) => r.model.openings.filter((o) => o.wall === w.id);
  // Not on a wall the cutaway is hiding, if there is another: you would not see it land.
  const unseen = (w: Wall): number => (hiddenWall(r, w) ? 1 : 0);
  const walls = [...r.model.walls].sort((a, b) => unseen(a) - unseen(b) || taken(a).length - taken(b).length || b.length - a.length);
  const w = walls.find((x) => x.length >= width) ?? walls[0];
  return w ? { wall: w, at: placeOpening(w, w.length / 2, width) } : null;
}

export function startOpening(kind: Opening['kind']): void {
  const s = getState();
  const r = openRoom();
  if (!r) return;
  if (!r.model.walls.length) {
    toast('Draw the floor plan first: Edit Floor Plan, then draw the walls as lines.');
    return;
  }
  const d = roomDefaults(s.unit)[kind];
  const spot = freeSpot(r, d.width)!;
  const o: Opening = { id: newId('o'), kind, name: openingName(r.model.openings, kind), wall: spot.wall.id, at: spot.at, width: Math.min(d.width, spot.wall.length), height: Math.min(d.height, Math.max(100, r.model.height - d.sill)), sill: d.sill, ...(kind === 'door' ? { hinge: 'left' as const, swing: 'in' as const } : {}) };
  const before = s.project;
  transient(putWalls(r, { ...wallsFeature(r), openings: [...r.model.openings, o] }), true);
  setState({ cmd: { t: 'opening', id: o.id, isNew: true, before }, leftTab: 'pm', sel: [] });
}

export function editOpening(id: Id): void {
  const r = openRoom();
  if (!r?.model.openings.some((o) => o.id === id)) return;
  setState({ cmd: { t: 'opening', id, isNew: false, before: getState().project }, leftTab: 'pm', sel: [] });
}

export function setOpening(patch: Partial<Opening>): void {
  const c = getState().cmd;
  const r = openRoom();
  if (!r || c?.t !== 'opening') return;
  transient(putWalls(r, { ...wallsFeature(r), openings: r.model.openings.map((o) => (o.id === c.id ? { ...o, ...patch } : o)) }), true);
}

export function deleteOpening(id: Id): void {
  const r = openRoom();
  if (!r) return;
  const c = getState().cmd;
  if (c?.t === 'opening' && c.id === id) {
    // Deleting the one being edited: one undo step from how things were before it was opened.
    transient(putWalls(r, { ...wallsFeature(r), openings: r.model.openings.filter((o) => o.id !== id) }), true);
    commitFrom(c.before);
    setState({ cmd: null, leftTab: 'tree' });
    return;
  }
  commit(putWalls(r, { ...wallsFeature(r), openings: r.model.openings.filter((o) => o.id !== id) }), { sel: [] });
}

/** A click in the view while a door or window is open: move it to that spot on that wall. */
export function openingPick(sel: Sel): void {
  const c = getState().cmd;
  const r = openRoom();
  if (!r || c?.t !== 'opening' || sel.k !== 'geo' || !sel.at) return;
  const o = r.model.openings.find((x) => x.id === c.id);
  if (!o) return;
  const [x, y] = toPlan(r, sel.at);
  const pad = (r.model.baseboard?.thickness ?? 0) + 2;
  const near = nearestWall(r.model.walls, [x, y]);
  const w = wallAt(r.model.walls, [x, y], pad) ?? (near && near.dist < 150 ? near.wall : null);
  if (!w) {
    toast('Click on a wall to put it there.');
    return;
  }
  const along = (x - w.s[0]) * w.u[0] + (y - w.s[1]) * w.u[1];
  const width = Math.min(o.width, w.length);
  setOpening({ wall: w.id, width, at: placeOpening(w, along, width) });
}

// ---------------------------------------------------------------- placing furniture

/** Where a newly inserted piece lands in a room: in the middle of the floor, standing on it. */
export function roomInsertPose(project: Project, asm: AssemblyDoc, c: Component): Vec3 | null {
  const r = roomIn(project, asm.id);
  if (!r) return null;
  const b = pieceBox(r, project, c, '');
  if (!b) return null;
  const centre = roomCentre(r.model.walls);
  const ax = roomAxes(r);
  // The middle of the floor if it is free, otherwise the nearest free spot around it.
  const others = pieceBoxes(r, project).filter((x) => x.id !== c.id);
  const check = { walls: r.model.walls, height: r.model.height, baseboard: r.model.baseboard, openings: r.model.openings };
  const floors = floorOutlines(planLines(r.model.sketch));
  const down = -b.y0;
  let best: P2 = [centre[0] - b.c[0], centre[1] - b.c[1]];
  const step = 150;
  search: for (let ring = 0; ring <= 24; ring++)
    for (let i = -ring; i <= ring; i++)
      for (let j = -ring; j <= ring; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== ring) continue;
        const move: P2 = [centre[0] - b.c[0] + i * step, centre[1] - b.c[1] + j * step];
        const at = movedBox(b, { turn: 0, move, lift: down });
        if (floors.length && !boxCorners(at).every((q) => onFloor(floors, q))) continue;
        if (clashes(at, check, others).some((x) => x.hard)) continue;
        best = move;
        break search;
      }
  return add(add(add(c.pos, scale(ax.x, best[0])), scale(ax.y, best[1])), scale(ax.up, down));
}

/** A component's place after a move worked out on the floor plan. */
function placed(r: OpenRoom, c: Component, b: PlanBox, p: Pick<Placement, 'turn' | 'move' | 'lift'>): { pos: Vec3; quat: Quat } {
  const ax = roomAxes(r);
  const centre = toWorld(r, b.c[0], b.c[1], 0);
  const q = qFromAxisAngle(normalize(ax.up), (p.turn * 180) / Math.PI);
  let pos = add(centre, qRotate(q, sub(c.pos, centre)));
  pos = add(add(add(pos, scale(ax.x, p.move[0])), scale(ax.y, p.move[1])), scale(ax.up, p.lift));
  return { pos, quat: qNormalize(qMul(q, c.quat)) };
}

function movePiece(r: OpenRoom, c: Component, b: PlanBox, p: Pick<Placement, 'turn' | 'move' | 'lift'>): void {
  const at = placed(r, c, b, p);
  commitDoc({ ...r.asm, components: r.asm.components.map((x) => (x.id === c.id ? { ...x, ...at } : x)) });
}

function pieceToPlace(): { r: OpenRoom; c: Component; b: PlanBox } | null {
  const s = getState();
  const r = openRoom();
  if (!r) return null;
  const c = selectedPiece(r);
  if (!c) {
    toast('Click a piece of furniture in the room first.');
    return null;
  }
  if (c.fixed) {
    toast('This piece is fixed. Right-click it in the tree and choose Float to move it.');
    return null;
  }
  const b = pieceBox(r, s.project, c, instanceLabels(s.project, r.asm).get(c.id) ?? 'piece');
  return b ? { r, c, b } : null;
}

export const startPlace = (): void => {
  const c = getState().cmd;
  setState({ cmd: c?.t === 'place' ? c : { t: 'place', gap: 0, trim: true }, leftTab: 'pm' });
};

/** Snap the selected piece: back against the nearest wall, into the nearest corner, or down onto the floor. */
export function snapPiece(how: 'wall' | 'corner' | 'floor'): void {
  const t = pieceToPlace();
  if (!t) return;
  const { r, c, b } = t;
  const cmd = getState().cmd;
  const opts = { gap: cmd?.t === 'place' ? cmd.gap : 0, floor: true, baseboard: cmd?.t === 'place' && !cmd.trim ? null : r.model.baseboard };
  if (how === 'floor') {
    movePiece(r, c, b, { turn: 0, move: [0, 0], lift: -b.y0 });
    toast(`${b.name} stands on the floor.`);
    return;
  }
  // A piece hung on the wall keeps its height.
  const keepHeight = b.y0 > 300;
  const p = (how === 'wall' ? snapToWall : snapToCorner)(b, r.model.walls, { ...opts, floor: !keepHeight });
  if (!p) {
    toast('The room has no walls yet. Edit Floor Plan and draw some.');
    return;
  }
  movePiece(r, c, b, p);
  toast(`${b.name} is against ${p.against.join(' and ')}${keepHeight ? '' : ', on the floor'}.`);
}

/** Turn the selected piece a quarter turn about its own middle, staying where it stands. */
export function turnPiece(degrees = 90): void {
  const t = pieceToPlace();
  if (!t) return;
  movePiece(t.r, t.c, t.b, { turn: (degrees * Math.PI) / 180, move: [0, 0], lift: 0 });
}

/** Set how high the bottom of the selected piece is off the floor (wall cabinets, shelves). */
export function liftPiece(height: number): void {
  const t = pieceToPlace();
  if (!t) return;
  movePiece(t.r, t.c, t.b, { turn: 0, move: [0, 0], lift: height - t.b.y0 });
}

export interface DragStart {
  pos: Vec3;
  quat: Quat;
  /** The point on the piece that was grabbed. */
  grab: Vec3;
  /** The pointer's ray when the drag began. */
  o: Vec3;
  d: Vec3;
}

/**
 * Where a dragged piece goes in a room. It slides across the floor under the pointer (it does
 * not lift), or straight up and down with `vertical`. Unless `free`, it snaps to walls, the
 * baseboard, the floor and the sides of other pieces within `tol` mm.
 */
export function roomDrag(compId: Id, start: DragStart, ray: { o: Vec3; d: Vec3 }, screen: Vec3, vertical: boolean, free: boolean, tol: number): Vec3 | null {
  const s = getState();
  const r = openRoom();
  const c = r?.asm.components.find((x) => x.id === compId);
  if (!r || !c || c.id === r.comp.id) return null;
  const ax = roomAxes(r);
  const up = normalize(ax.up);
  let delta: Vec3;
  if (vertical) {
    // The spot on the upright line through the grab point that is nearest the pointer's ray.
    const along = (o: Vec3, d: Vec3): number | null => {
      const b = dot(up, d);
      const den = 1 - b * b;
      if (den < 1e-4) return null;
      const w = sub(start.grab, o);
      return (b * dot(w, d) - dot(w, up)) / den;
    };
    const t0 = along(start.o, start.d);
    const t1 = along(ray.o, ray.d);
    if (t0 === null || t1 === null) return null;
    delta = scale(up, t1 - t0);
  } else {
    const onFloor = (o: Vec3, d: Vec3): Vec3 | null => {
      const den = dot(d, up);
      if (Math.abs(den) < 0.15) return null;
      const t = dot(sub(start.grab, o), up) / den;
      return t > 0 ? add(o, scale(d, t)) : null;
    };
    const p0 = onFloor(start.o, start.d);
    const p1 = onFloor(ray.o, ray.d);
    // Looking along the floor (a front view): slide sideways with the pointer, never up or down.
    delta = p0 && p1 ? sub(p1, p0) : sub(screen, scale(up, dot(screen, up)));
  }
  let pos = add(start.pos, delta);
  if (free) return pos;
  const labels = instanceLabels(s.project, r.asm);
  const box = pieceBox(r, s.project, c, labels.get(c.id) ?? 'piece', { pos, quat: start.quat });
  if (!box) return pos;
  const others = pieceBoxes(r, s.project).filter((b) => b.id !== c.id);
  if (vertical) {
    // Land on the floor, on top of a piece below, or under the ceiling.
    const stops = [-box.y0, r.model.height - box.y1];
    for (const q of others) if (Math.abs(q.c[0] - box.c[0]) < q.h1 + q.h2 + box.h1 + box.h2) stops.push(q.y1 - box.y0);
    const best = stops.filter((d) => Math.abs(d) <= tol).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
    if (best !== undefined) pos = add(pos, scale(up, best));
    return pos;
  }
  const snap = dragSnap(box, r.model.walls, others, tol, { baseboard: r.model.baseboard });
  return add(add(pos, scale(ax.x, snap.move[0])), scale(ax.y, snap.move[1]));
}

// ---------------------------------------------------------------- clearance checks

export interface RoomReport {
  boxes: PlanBox[];
  /** The gaps around the selected piece. */
  piece: PlanBox | null;
  gaps: Gap[];
  /** Everything in the room that runs into something or is in the way. */
  clashes: Clash[];
}

const reports = new WeakMap<Project, Map<string, RoomReport>>();

/** Do the solids of two components (not just their boxes) really overlap? */
function reallyCollide(project: Project, asm: AssemblyDoc, a: Id, b: Id): boolean {
  const all = instances(project, asm).flatMap((i) => {
    const built = getBuilt(i.part, i.configId);
    return built?.shape && !i.hidden ? [{ id: i.path.join('/'), built, pose: i.pose, top: i.path[0] }] : [];
  });
  try {
    return collides(
      all.filter((x) => x.top === a),
      all.filter((x) => x.top === b),
    );
  } catch {
    return true;
  }
}

/** The clearance report for the open room: gaps around the selected piece, and every clash. */
export function roomReport(s: AppState = getState()): RoomReport | null {
  const r = openRoom(s);
  if (!r) return null;
  const sel = selectedPiece(r, s.sel);
  const key = `${r.asm.id}:${sel?.id ?? ''}`;
  let per = reports.get(s.project);
  if (!per) reports.set(s.project, (per = new Map()));
  const hit = per.get(key);
  if (hit) return hit;
  const boxes = pieceBoxes(r, s.project);
  const room = { walls: r.model.walls, height: r.model.height, baseboard: r.model.baseboard, openings: r.model.openings };
  const piece = boxes.find((b) => b.id === sel?.id) ?? null;
  const found: Clash[] = [];
  const pairs = new Set<string>();
  for (const b of boxes)
    for (const c of clashes(b, room, boxes)) {
      if (c.kind === 'piece') {
        // Each pair once, and only when the solids themselves overlap (an L-shaped counter's box overstates it).
        const pair = [c.id, c.other!].sort().join('|');
        if (pairs.has(pair)) continue;
        pairs.add(pair);
        if (s.kernel === 'ready' && !reallyCollide(s.project, r.asm, c.id, c.other!)) continue;
      } else if ((c.kind === 'wall' || c.kind === 'trim') && s.kernel === 'ready' && !reallyCollide(s.project, r.asm, c.id, r.comp.id)) continue;
      found.push(c);
    }
  const report: RoomReport = { boxes, piece, gaps: piece ? clearances(piece, room, boxes) : [], clashes: found };
  per.set(key, report);
  return report;
}

export const startClearance = (): void => setState({ cmd: { t: 'clearance' }, leftTab: 'pm' });

// ---------------------------------------------------------------- walking around and scenes

/** The camera, as the 3D view last reported it (set by the Viewport). */
export interface RoomCamera {
  capture(): Omit<RoomScene, 'id' | 'name'>;
  show(scene: Omit<RoomScene, 'id' | 'name'>): void;
}
let camera: RoomCamera | null = null;
export const setRoomCamera = (c: RoomCamera | null): void => {
  camera = c;
};

export function toggleWalk(): void {
  const s = getState();
  if (!openRoom()) return;
  if (s.sketch) exitSketch(true);
  setState({ walk: !s.walk, context: null });
  if (!s.walk) toast('Walking: drag to look around, scroll or use the arrow keys (or W A S D) to move, double-click a spot to walk there.');
}

export function setEye(height: number): void {
  const r = openRoom();
  if (!r || !(height > 0)) return;
  commitDoc({ ...r.asm, room: { ...r.info, eye: height } });
}

export function toggleCutaway(): void {
  const r = openRoom();
  if (!r) return;
  commitDoc({ ...r.asm, room: { ...r.info, cutaway: r.info.cutaway === false } });
}

const putScenes = (r: OpenRoom, scenes: RoomScene[]): void => commitDoc({ ...r.asm, room: { ...r.info, scenes } });

export const startScenes = (): void => setState({ cmd: { t: 'scenes' }, leftTab: 'pm' });

/** Save the view as it is now. */
export function addScene(): void {
  const r = openRoom();
  if (!r || !camera) return;
  let name = '';
  for (let n = 1; ; n++) {
    name = `Scene ${n}`;
    if (!r.info.scenes.some((x) => x.name === name)) break;
  }
  putScenes(r, [...r.info.scenes, { id: newId('v'), name, ...camera.capture() }]);
  toast(`${name} saved. Click it any time to come back to this view.`);
}

export function showScene(id: Id): void {
  const r = openRoom();
  const sc = r?.info.scenes.find((x) => x.id === id);
  if (!sc || !camera) return;
  if (getState().sketch) exitSketch(true);
  setState({ walk: sc.walk, context: null });
  camera.show(sc);
}

export function updateScene(id: Id): void {
  const r = openRoom();
  if (!r || !camera) return;
  const shot = camera.capture();
  putScenes(r, r.info.scenes.map((x) => (x.id === id ? { ...x, ...shot } : x)));
  toast('Scene updated to this view.');
}

export function renameScene(id: Id, name: string): void {
  const r = openRoom();
  const clean = name.trim();
  if (!r || !clean) return;
  putScenes(r, r.info.scenes.map((x) => (x.id === id ? { ...x, name: clean } : x)));
}

export function deleteScene(id: Id): void {
  const r = openRoom();
  if (!r) return;
  putScenes(r, r.info.scenes.filter((x) => x.id !== id));
}

/**
 * Where to stand when walking starts: at eye height, backed up from the middle of the room
 * against the way you will be looking (a direction in the assembly), so most of the room is in front of you.
 */
export function walkStart(r: OpenRoom, forward?: Vec3 | null): Vec3 {
  const c = roomCentre(r.model.walls);
  if (!forward) return toWorld(r, c[0], c[1], r.info.eye);
  const ax = roomAxes(r);
  const back: P2 = [-dot(forward, ax.x), -dot(forward, ax.y)];
  const len = Math.hypot(back[0], back[1]) || 1;
  const d: P2 = [back[0] / len, back[1] / len];
  let reach = Infinity;
  for (const w of r.model.walls)
    for (let i = 0; i < w.quad.length; i++) {
      const t = rayHit(c, d, w.quad[i], w.quad[(i + 1) % w.quad.length]);
      if (t !== null && t < reach) reach = t;
    }
  const k = Number.isFinite(reach) ? Math.max(0, reach - 450) : 0;
  return toWorld(r, c[0] + d[0] * k, c[1] + d[1] * k, r.info.eye);
}

export { isRoomFeature, wallName };
