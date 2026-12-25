// Makes the documents of a new room: a Walls part (a floor plan sketch and a
// Walls feature) and the room assembly that holds it, fixed, as its first
// component.

import { featureName, newAssembly, newId, newPart, uniqueName, type AssemblyDoc, type PartDoc, type Project, type SketchFeature } from './doc';
import type { RoomWallsFeature } from './room';
import { addDim, addRectangle, emptySketch, ORIGIN } from './sketch/edit';
import { setDimension } from './sketch/solver';

export interface NewRoom {
  width: number;
  depth: number;
  height: number;
  thickness: number;
  eye: number;
  baseboard?: { height: number; thickness: number } | null;
}

/** A rectangular floor plan on the Top plane, one corner on the origin, with its two sizes dimensioned. */
export function rectFloorPlan(id: string, name: string, width: number, depth: number): SketchFeature {
  let sk = emptySketch(id, name, { kind: 'std', which: 'top' });
  let ids: string[];
  [sk, ids] = addRectangle(sk, { x: 0, y: 0, id: ORIGIN }, { x: width, y: depth });
  for (const [line, value] of [
    [ids[0], width],
    [ids[1], depth],
  ] as const) {
    let d: string;
    [sk, d] = addDim(sk, 'distance', [line]);
    const r = setDimension(sk, d, value);
    sk = { ...sk, points: r.points, entities: r.entities, dims: sk.dims.map((x) => (x.id === d ? { ...x, value } : x)) };
  }
  return sk;
}

export function makeRoom(project: Project, o: NewRoom): { project: Project; asm: AssemblyDoc; part: PartDoc } {
  const names = project.docs.map((d) => d.name);
  const roomName = uniqueName('Room', names);
  let part: PartDoc = { ...newPart(project, `${roomName} Walls`), room: true, material: 'Drywall' };
  const sk = rectFloorPlan(newId('f'), 'Floor Plan', o.width, o.depth);
  part = { ...part, features: [sk] };
  const walls: RoomWallsFeature = {
    type: 'roomWalls',
    id: newId('f'),
    name: featureName(part, 'roomWalls'),
    sketchId: sk.id,
    height: o.height,
    thickness: o.thickness,
    floor: true,
    baseboard: o.baseboard ?? null,
    openings: [],
  };
  part = { ...part, features: [sk, walls] };
  const comp = { id: newId('c'), ref: part.id, pos: [0, 0, 0] as [number, number, number], quat: [0, 0, 0, 1] as [number, number, number, number], fixed: true };
  const asm: AssemblyDoc = { ...newAssembly(project, roomName), components: [comp], room: { walls: comp.id, eye: o.eye, scenes: [] } };
  // Painted drywall, off-white, unless the walls already have a look.
  const appearances = { ...(project.appearances ?? {}), parts: { ...(project.appearances?.parts ?? {}), [part.id]: { id: 'drywall', color: '#f1efe8' } } };
  return { project: { ...project, docs: [...project.docs, part, asm], appearances }, asm, part };
}
