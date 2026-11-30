import { describe, expect, it } from 'vitest';
import { buildCutList } from './cutlist';
import { facePointWorld, faceNormalWorld } from './faces';
import { deleteSketch, extrudeSketch, featureTree, findHost, planeTree, saveSketch } from './features';
import { ORIENTATIONS, boardBox, newProject, type Board, type FaceRef, type Project, type Sketch } from './model';
import { addPlane, allPlanes, deletePlane, findPlane, placePlanes, planeDescription, setPlaneOffset, STANDARD_IDS } from './planes';
import { pullResult, clampPull } from './pushpull';
import { reducer, type AppState } from './store';

const fmt = (mm: number) => `${mm}`;
const rect = (id: string, face: FaceRef = { axis: 2, side: 1 }): Sketch => ({
  id,
  name: 'Sketch 1',
  face,
  shape: { kind: 'rect', u: -100, v: 0, w: 600, h: 300 },
});
const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));

describe('standard planes', () => {
  it('are always there, through the origin, and not stored until used', () => {
    const p = newProject();
    expect(allPlanes(p).map((x) => x.name)).toEqual(['Front plane', 'Top plane', 'Right plane']);
    expect(p.planes).toBeUndefined();
    const front = findPlane(p, STANDARD_IDS.front)!;
    close(faceNormalWorld(front, front.face), [0, 0, 1]);
    close(facePointWorld(front, front.face, 10, 20), [10, 20, 0]);
    const top = findPlane(p, STANDARD_IDS.top)!;
    close(faceNormalWorld(top, top.face), [0, 1, 0]);
    close(facePointWorld(top, top.face, 10, 20), [10, 0, 20]);
    const right = findPlane(p, STANDARD_IDS.right)!;
    close(faceNormalWorld(right, right.face), [1, 0, 0]);
    close(facePointWorld(right, right.face, 10, 20), [0, 20, 10]);
  });

  it('keeps sketches drawn on them, measured from the origin', () => {
    const p = saveSketch(newProject(), STANDARD_IDS.front, rect('s1'));
    expect(p.planes?.length).toBe(1);
    expect(findHost(p, STANDARD_IDS.front)?.sketches?.[0].shape).toMatchObject({ u: -100, v: 0, w: 600, h: 300 });
    expect(planeTree(p, fmt)[0].features[0]).toMatchObject({ kind: 'sketch', label: 'Sketch 1', note: 'not used yet' });
    // Removing the last sketch leaves nothing stored.
    expect(deleteSketch(p, STANDARD_IDS.front, 's1').planes).toBeUndefined();
  });
});

describe('extruding a sketch on a plane', () => {
  it('makes a new part with the right size and grain, outside the cut list of planes', () => {
    const p = extrudeSketch(newProject(), STANDARD_IDS.front, rect('s1'), 19);
    expect(p.boards).toHaveLength(1);
    const part = p.boards[0];
    expect([part.length, part.width, part.thickness]).toEqual([600, 300, 19]);
    expect(boardBox(part)).toEqual({ min: [-100, 0, 0], max: [500, 300, 19] });
    expect(part.material).toBe('3/4" Plywood');
    const rows = buildCutList(p);
    expect(rows).toHaveLength(1);
    expect(featureTree(p, fmt)[0].features[0].label).toBe('Extruded 19 from Sketch 1 on Front plane');
    expect(planeTree(p, fmt)[0].features[0]).toMatchObject({ note: null });
  });

  it('goes out of the back of the plane with a negative distance', () => {
    const p = extrudeSketch(newProject(), STANDARD_IDS.top, rect('s1'), -19);
    expect(boardBox(p.boards[0])).toEqual({ min: [-100, -19, 0], max: [500, 0, 300] });
    expect(featureTree(p, fmt)[0].features[0].label).toContain('19 reversed');
  });

  it('rebuilds the part when the sketch changes, keeping its distance and direction', () => {
    let p = extrudeSketch(newProject(), STANDARD_IDS.top, rect('s1'), -19);
    const id = p.boards[0].id;
    p = saveSketch(p, STANDARD_IDS.top, { ...rect('s1'), shape: { kind: 'rect', u: 0, v: 0, w: 800, h: 300 } });
    expect(p.boards[0].id).toBe(id);
    expect(boardBox(p.boards[0])).toEqual({ min: [0, -19, 0], max: [800, 0, 300] });
  });

  it('never extrudes into a board with a negative distance', () => {
    const p: Project = { ...newProject(), boards: [{ id: 'b', name: 'B', material: 'Pine', length: 600, width: 300, thickness: 19, position: [0, 0, 0], orientation: ORIENTATIONS.flat }] };
    expect(extrudeSketch(p, 'b', rect('s1'), -10)).toBe(p);
  });

  it('push/pull on a plane extrudes both ways instead of cutting', () => {
    expect(pullResult(-30, 0, true)).toEqual({ kind: 'extrude', distance: -30 });
    expect(pullResult(-30, 19)).toEqual({ kind: 'cut', depth: null });
    expect(clampPull(-500, 0, 'extrude', true)).toBe(-500);
  });
});

describe('offset planes and planes on a face', () => {
  const side: Board = { id: 'side', name: 'Side', material: 'White Oak', length: 800, width: 500, thickness: 19, position: [100, 0, 0], orientation: ORIENTATIONS.side };

  it('offsets a plane along its normal and sketches on it', () => {
    const r = addPlane(newProject(), { kind: 'offset', planeId: STANDARD_IDS.top, offset: 762 });
    expect(r.plane.name).toBe('Plane 1');
    close(facePointWorld(r.plane, r.plane.face, 0, 0), [0, 762, 0]);
    const p = extrudeSketch(r.project, r.plane.id, rect('s1'), 19);
    expect(boardBox(p.boards[0]).min).toEqual([-100, 762, 0]);
    expect(planeDescription(p, r.plane, fmt, (f) => `${f.axis}`)).toBe('762 from Top plane');
    const moved = setPlaneOffset(p, r.plane.id, 100);
    close(facePointWorld(findPlane(moved, r.plane.id)!, r.plane.face, 0, 0), [0, 100, 0]);
  });

  it('puts a plane on a face of a part, the size of the face, and follows the part', () => {
    const p0: Project = { ...newProject(), boards: [side] };
    // The side's right face (thickness, +x), 50 mm out.
    const r = addPlane(p0, { kind: 'face', boardId: 'side', face: { axis: 2, side: 1 }, offset: 50 });
    expect(r.plane.material).toBe('White Oak');
    expect([r.plane.length, r.plane.width]).toEqual([800, 500]);
    close(faceNormalWorld(r.plane, r.plane.face), [1, 0, 0]);
    close(facePointWorld(r.plane, r.plane.face, 0, 0), [169, 0, 0]);
    const moved = placePlanes({ ...r.project, boards: [{ ...side, position: [200, 0, 0] }] });
    close(facePointWorld(findPlane(moved, r.plane.id)!, r.plane.face, 0, 0), [269, 0, 0]);
  });

  it('a plane on a left face points out of the part', () => {
    const p0: Project = { ...newProject(), boards: [side] };
    const r = addPlane(p0, { kind: 'face', boardId: 'side', face: { axis: 2, side: 0 }, offset: 0 });
    close(faceNormalWorld(r.plane, r.plane.face), [-1, 0, 0]);
    const p = extrudeSketch(r.project, r.plane.id, { ...rect('s1', r.plane.face), shape: { kind: 'rect', u: 0, v: 0, w: 100, h: 100 } }, 19);
    expect(boardBox(p.boards[1])).toEqual({ min: [81, 0, 0], max: [100, 100, 100] });
  });

  it('deleting a plane keeps the parts made from it and planes made from it stay put', () => {
    let { project: p, plane } = addPlane(newProject(), { kind: 'offset', planeId: STANDARD_IDS.front, offset: 100 });
    const second = addPlane(p, { kind: 'offset', planeId: plane.id, offset: 50 });
    p = extrudeSketch(second.project, plane.id, rect('s1'), 19);
    p = deletePlane(p, plane.id);
    expect(findPlane(p, plane.id)).toBeUndefined();
    expect(p.boards).toHaveLength(1);
    const left = findPlane(placePlanes(p), second.plane.id)!;
    close(facePointWorld(left, left.face, 0, 0), [0, 0, 150]);
    // Standard planes cannot be deleted.
    expect(deletePlane(p, STANDARD_IDS.front)).toBe(p);
  });

  it('works through the store with undo', () => {
    const s0: AppState = { project: newProject(), past: [], future: [], selectedId: null, unit: 'mm' };
    const s1 = reducer(s0, { type: 'addPlane', ref: { kind: 'offset', planeId: STANDARD_IDS.right, offset: 300 } });
    expect(s1.selectedId).toBe(s1.project.planes![0].id);
    const s2 = reducer(s1, { type: 'extrudeSketch', id: s1.selectedId!, sketch: rect('s1'), distance: 19 });
    expect(s2.project.boards).toHaveLength(1);
    expect(boardBox(s2.project.boards[0]).min[0]).toBe(300);
    const s3 = reducer(s2, { type: 'undo' });
    expect(s3.project.boards).toHaveLength(0);
  });
});
