import { Canvas, useThree, type ThreeEvent } from '@react-three/fiber';
import {
  Edges,
  GizmoHelper,
  GizmoViewport,
  Grid,
  Html,
  Line,
  OrbitControls,
  TransformControls,
} from '@react-three/drei';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { BufferAttribute, BufferGeometry, DoubleSide, type Camera, type Group, type PerspectiveCamera } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import {
  faceFromNormal,
  faceNormalWorld,
  facePointWorld,
  faceSize,
  worldToFaceUV,
  type Vec3,
} from '../lib/faces';
import { cadKernelReady, loadCadKernel, meshBoard, shapeKey, type BoardMeshData } from '../lib/geometry';
import {
  boardBox,
  materialFor,
  newId,
  worldSize,
  type Board,
  type Box,
  type FaceRef,
  type MateEnd,
  type Plane,
  type PlaneRef,
  type ProfilePoint,
  type Project,
  type SketchShape,
  type Solid,
  type Wall,
} from '../lib/model';
import { allParts, assemblyTreeIds, checkMate, joinForMate, edgeEndsWorld, endGeometry, findAssembly, isFixed, makeMate, mateOrder, pickMateEnd, unitIn } from '../lib/assembly';
import { findHost } from '../lib/features';
import { allPlanes, findPlane, isPlane } from '../lib/planes';
import { boxAround, boxCentre, solidCentre } from '../lib/pose';
import { qAngle, type Quat } from '../lib/quat';
import type { MateState } from './AssemblyPanel';
import { repeatShape, type Repeat } from '../lib/pattern';
import { arcRadius, bulgeThrough, sampleProfile, shapeToProfile, type P2 } from '../lib/profile';
import { snapPosition } from '../lib/snap';
import { SNAP_LABELS, snapScene, snapSketchPoint, type SnapKind, type SnapResult } from '../lib/sketchSnap';
import { MEASURE_LABELS, measureText, snapMeasure, type Dimension, type MeasurePoint } from '../lib/measure';
import type { MeasureState } from './MeasurePanel';
import { PushPull } from './PushPull';
import { FacePush } from './FacePush';
import { freshSketch, isSaved, usesOf } from './sketchActions';
import type { Action } from '../lib/store';
import { formatLength, type UnitSystem } from '../lib/units';

// The scene works in mm. Snap when a face comes within this distance.
const SNAP_MM = 12;

export type SketchTool = 'rect' | 'circle' | 'lines';

/** A lines-and-arcs outline being drawn, before it is closed. */
export interface LinesDraft {
  points: ProfilePoint[];
  /** Next segment is an arc (true) or a straight line. */
  arc: boolean;
  /** For an arc: its end point, once clicked; the next click sets the bend. */
  arcEnd: [number, number] | null;
}

export interface SketchState {
  /** Board and face being sketched on; null while the user is picking a face. */
  boardId: string | null;
  face: FaceRef | null;
  /**
   * Id and name of the sketch, set once a face is picked. When they match a
   * sketch saved on the board, that sketch is being edited; otherwise this is
   * a new sketch that is kept once it is cut, extruded or marked done.
   */
  sketchId?: string;
  name?: string;
  tool: SketchTool;
  shape: SketchShape | null;
  draft?: LinesDraft;
  /** Copies of the shape in a row or grid. */
  repeat?: Repeat;
  /** Push/pull amount being dragged or typed: + out of the face (extrude), - into it (cut). mm. */
  pull?: number;
}

interface Props {
  project: Project;
  selectedId: string | null;
  unit: UnitSystem;
  sketch: SketchState | null;
  setSketch: (s: SketchState | null) => void;
  measure: MeasureState | null;
  setMeasure: (m: MeasureState | null) => void;
  /** A mate being picked, or null. */
  mate: MateState | null;
  setMate: (m: MateState | null) => void;
  /** The assembly that clicked parts join (or leave), or null. */
  addingTo: string | null;
  /** The Rotate tool is on: the selected part or assembly shows rotation rings instead of arrows. */
  rotating: boolean;
  /** Degrees a ring drag jumps by, or null for free turning. */
  rotateSnap: number | null;
  /** A mate pointed at in the tree or the assembly panel, shown in the view. */
  focusMate: { assemblyId: string; mateId: string } | null;
  /** Picking what a new plane is made from (a plane or a face), or false. */
  planePick: boolean;
  onPickPlane: (ref: Exclude<PlaneRef, { kind: 'standard' }>) => void;
  dispatch: (a: Action) => void;
}

const sameEnd = (a: MateEnd | null | undefined, b: MateEnd | null | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** How close, in screen pixels, the cursor has to be for something to grab it. */
const SNAP_PX = 9;

/** Scene millimetres per screen pixel at a point, for a perspective camera. */
function mmPerPixel(camera: Camera, point: Vec3, viewHeight: number): number {
  const dist = Math.hypot(camera.position.x - point[0], camera.position.y - point[1], camera.position.z - point[2]);
  const fov = ((camera as PerspectiveCamera).fov ?? 40) * (Math.PI / 180);
  return (2 * dist * Math.tan(fov / 2)) / viewHeight;
}

export function Viewport({ project, selectedId, unit, sketch, setSketch, measure, setMeasure, mate, setMate, addingTo, rotating, rotateSnap, focusMate, planePick, onPickPlane, dispatch }: Props) {
  // The selection sits in one group around its middle, so it moves and turns as one.
  const [selGroup, setSelGroup] = useState<Group | null>(null);
  const [hover, setHover] = useState<{ boardId: string; face: FaceRef } | null>(null);
  const selected = project.boards.find((b) => b.id === selectedId) ?? null;
  const walls = project.walls ?? [];
  const selectedWall = walls.find((w) => w.id === selectedId) ?? null;
  const selectedAssembly = selectedId ? findAssembly(project, selectedId) ?? null : null;
  const selSolids: Solid[] = selected ? [selected] : selectedAssembly ? allParts(project, selectedAssembly.id) : selectedWall ? [selectedWall] : [];
  const selTree = selectedAssembly ? assemblyTreeIds(project, selectedAssembly.id) : null;
  const addTree = addingTo ? assemblyTreeIds(project, addingTo) : null;
  const selectedPlane = findPlane(project, selectedId);
  const [hoverPlane, setHoverPlane] = useState<string | null>(null);
  const selIds = new Set(selSolids.map((x) => x.id));
  const selBox = boxAround(selSolids);
  const pivot = selBox ? boxCentre(selBox) : null;
  const picking = sketch !== null && sketch.boardId === null;
  const sketchBoard = findHost(project, sketch?.boardId) ?? null;
  // Planes show while choosing where to sketch or what a new plane is made from, and when one is selected.
  const shownPlanes = picking || planePick ? allPlanes(project) : selectedPlane && !sketch ? [selectedPlane] : [];
  const view = useRef<{ camera: Camera; height: number } | null>(null);
  const solids: Solid[] = [...project.boards, ...walls];

  useEffect(() => {
    if (!picking && !planePick) {
      setHover(null);
      setHoverPlane(null);
    }
  }, [picking, planePick]);

  /** Which face of a board or wall a pointer event hit (the mesh may be turned, so go through world space). */
  const faceHit = (b: Solid, e: ThreeEvent<PointerEvent | MouseEvent>): FaceRef | null => {
    const n = e.face?.normal;
    if (!n) return null;
    const w = n.clone().transformDirection(e.object.matrixWorld);
    return faceFromNormal(b, [w.x, w.y, w.z]);
  };

  /** Where the tape measure lands for a pointer event on a board or wall. */
  const measurePoint = (b: Solid, e: ThreeEvent<PointerEvent | MouseEvent>): MeasurePoint | null => {
    const face = faceHit(b, e);
    if (!face || !view.current) return null;
    const hit: Vec3 = [e.point.x, e.point.y, e.point.z];
    return snapMeasure(solids, b, face, hit, SNAP_PX * mmPerPixel(view.current.camera, hit, view.current.height));
  };

  /** A part in no assembly; picking it for a mate puts it in the one being mated. */
  const isLoose = (id: string) => project.boards.some((b) => b.id === id && !b.assemblyId);

  /** The face, edge or corner under the pointer while picking a mate. */
  const mateEndAt = (s: Solid, e: ThreeEvent<PointerEvent | MouseEvent>): MateEnd | null => {
    const face = faceHit(s, e);
    if (!face || !view.current) return null;
    const hit: Vec3 = [e.point.x, e.point.y, e.point.z];
    return pickMateEnd(s, face, hit, 1.6 * SNAP_PX * mmPerPixel(view.current.camera, hit, view.current.height));
  };

  /** A click on a board or wall while a mate is being picked. */
  const mateClick = (s: Solid, e: ThreeEvent<MouseEvent>) => {
    if (!mate) return;
    const end = mateEndAt(s, e);
    if (!end) return;
    if (!mate.part) {
      if (!unitIn(project, mate.assemblyId, s.id) && !isLoose(s.id)) {
        setMate({ ...mate, error: 'First click a face, edge or corner on a part of this assembly, or on a part that is in no assembly yet.' });
        return;
      }
      setMate({ ...mate, part: end, error: null });
      return;
    }
    // Loose parts join the assembly as they are mated.
    const join = [mate.part.id, end.id].filter((id, i, all) => isLoose(id) && all.indexOf(id) === i);
    const joined = join.reduce((p, id) => joinForMate(p, mate.assemblyId, id), project);
    // A fixed part never moves: if it was picked first, the other part moves instead.
    const [a, b] = mateOrder(joined, mate.part, end, mate.assemblyId);
    const part = joined.boards.find((x) => x.id === a.id);
    const target = [...joined.boards, ...walls].find((x) => x.id === b.id);
    if (!part || !target) return;
    const r = makeMate(part, a, target, b);
    if ('error' in r) {
      setMate({ ...mate, error: r.error });
      return;
    }
    dispatch({ type: 'addMate', assemblyId: mate.assemblyId, mate: r.mate, join });
    // Like SolidWorks, the Mate tool stays open for the next pair; the mate toolbar shows this one.
    setMate({ assemblyId: mate.assemblyId, part: null, hover: null, error: null, last: r.mate.id });
  };

  /** Hovering while picking a mate lights up the face, edge or corner a click would pick. */
  const mateHover = (s: Solid, e: ThreeEvent<PointerEvent>) => {
    if (!mate) return;
    const end = mateEndAt(s, e);
    if (end && !sameEnd(end, mate.hover)) setMate({ ...mate, hover: end });
  };

  /** Whether the hovered pick can finish the mate; drives the highlight colour. */
  const hoverOk = (() => {
    if (!mate?.hover) return true;
    const s = solids.find((x) => x.id === mate.hover!.id);
    if (!s) return true;
    if (!mate.part) return !!unitIn(project, mate.assemblyId, s.id) || isLoose(s.id);
    const part = project.boards.find((b) => b.id === mate.part!.id);
    return !!part && checkMate(part, mate.part, s, mate.hover).ok;
    // (Which of the two moves is settled on the click; see mateOrder.)
  })();
  const focused = (() => {
    if (!focusMate) return null;
    const m = findAssembly(project, focusMate.assemblyId)?.mates.find((x) => x.id === focusMate.mateId);
    if (!m) return null;
    const a = solids.find((x) => x.id === m.part.id);
    const b = solids.find((x) => x.id === m.target.id);
    return a && b ? { a, b, m } : null;
  })();
  const samePoint = (a: MeasurePoint | null, b: MeasurePoint | null) =>
    a === b || (!!a && !!b && a.kind === b.kind && a.p.every((v, i) => Math.abs(v - b.p[i]) < 1e-6));

  // While editing a sketch, hide what was made from it so its new shape shows clearly.
  const uses = sketch ? usesOf(project, sketch) : { extruded: [] };
  const hiddenIds = new Set(uses.extruded.map((b) => b.id));
  const shown = project.boards
    .filter((b) => !hiddenIds.has(b.id))
    .map((b) => (uses.cut && b.id === sketch?.boardId ? { ...b, cuts: (b.cuts ?? []).filter((c) => c.id !== uses.cut!.id) } : b));

  const onBoardClick = (b: Board, e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (measure) {
      const pt = measurePoint(b, e);
      if (!pt) return;
      if (!measure.from) setMeasure({ ...measure, from: pt });
      else {
        dispatch({ type: 'addDimension', dimension: { id: newId(), a: measure.from.p, b: pt.p } });
        setMeasure({ ...measure, from: null });
      }
    } else if (mate) {
      mateClick(b, e);
    } else if (planePick) {
      const face = faceHit(b, e);
      if (face) onPickPlane({ kind: 'face', boardId: b.id, face, offset: 0 });
    } else if (addingTo) {
      dispatch({ type: 'setPartAssembly', boardId: b.id, assemblyId: b.assemblyId === addingTo ? null : addingTo });
    } else if (picking) {
      const face = faceHit(b, e);
      if (!face) return;
      dispatch({ type: 'select', id: b.id });
      setSketch(freshSketch(project, b.id, face, sketch!.tool));
    } else if (!sketch) {
      dispatch({ type: 'select', id: b.id });
    }
  };
  const onBoardHover = (b: Board, e: ThreeEvent<PointerEvent>) => {
    if (measure) {
      const pt = measurePoint(b, e);
      if (!samePoint(pt, measure.hover)) setMeasure({ ...measure, hover: pt });
      return;
    }
    if (mate) return mateHover(b, e);
    if ((!picking && !planePick) || !e.face) return;
    if (hoverPlane) setHoverPlane(null);
    const face = faceHit(b, e)!;
    if (hover?.boardId !== b.id || hover.face.axis !== face.axis || hover.face.side !== face.side) {
      setHover({ boardId: b.id, face });
    }
  };
  const onLeave = () => {
    if (measure?.hover) setMeasure({ ...measure, hover: null });
    if (mate?.hover) setMate({ ...mate, hover: null });
    if (picking || planePick) setHover(null);
  };
  const onPlaneClick = (pl: Plane, e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (picking) {
      dispatch({ type: 'select', id: pl.id });
      setSketch(freshSketch(project, pl.id, pl.face, sketch!.tool));
    } else if (planePick) {
      onPickPlane({ kind: 'offset', planeId: pl.id, offset: unit === 'in' ? 4 * 25.4 : 100 });
    }
  };
  const boardMesh = (b: Board, origin?: Vec3) => (
    <BoardMesh
      key={b.id}
      board={b}
      origin={origin}
      color={materialFor(project, b.material).color}
      selected={!sketch && (b.id === selectedId || (!!selTree && !!b.assemblyId && selTree.has(b.assemblyId)) || (!!addTree && !!b.assemblyId && addTree.has(b.assemblyId)))}
      dimmed={(!!sketchBoard && b.id !== sketchBoard.id) || (!!addTree && !(b.assemblyId && addTree.has(b.assemblyId)))}
      onClick={(e) => onBoardClick(b, e)}
      onHover={(e) => onBoardHover(b, e)}
      onLeave={onLeave}
    />
  );
  const wallMesh = (w: Wall, origin?: Vec3) => (
    <WallMesh
      key={w.id}
      wall={w}
      origin={origin}
      selected={w.id === selectedId}
      onClick={(e) => {
        e.stopPropagation();
        if (measure) {
          const pt = measurePoint(w, e);
          if (!pt) return;
          if (!measure.from) setMeasure({ ...measure, from: pt });
          else {
            dispatch({ type: 'addDimension', dimension: { id: newId(), a: measure.from.p, b: pt.p } });
            setMeasure({ ...measure, from: null });
          }
        } else if (mate) mateClick(w, e);
        else if (!sketch && !addingTo) dispatch({ type: 'select', id: w.id });
      }}
      onHover={(e) => {
        if (measure) {
          const pt = measurePoint(w, e);
          if (!samePoint(pt, measure.hover)) setMeasure({ ...measure, hover: pt });
        } else if (mate) mateHover(w, e);
      }}
      onLeave={onLeave}
    />
  );
  // A fixed part stays put: no arrows or rings on it (move the whole assembly instead).
  const handles = !sketch && !measure && !mate && !addingTo && !!selGroup && !!selBox && !!pivot && !isFixed(selected ?? undefined);
  const canRotate = !!selected || !!selectedAssembly;

  return (
    <Canvas
      // Lets the browser tests find things in the 3D scene.
      onCreated={(s) => ((window as unknown as { __r3f: unknown }).__r3f = s)}
      className={`viewport${picking || planePick ? ' picking' : ''}${measure ? ' measuring' : ''}${mate ? ' mating' : ''}${addingTo ? ' adding' : ''}${rotating ? ' rotating' : ''}`}
      camera={{ position: [1400, 1100, 1600], fov: 40, near: 5, far: 50000 }}
      onPointerMissed={(e) => {
        if (e.button === 0 && !sketch && !planePick) dispatch({ type: 'select', id: null });
      }}
    >
      <color attach="background" args={['#f4f1ec']} />
      <ambientLight intensity={0.75} />
      <directionalLight position={[2000, 3000, 1500]} intensity={1.6} />
      <directionalLight position={[-1500, 1000, -1000]} intensity={0.5} />

      <Grid
        args={[10000, 10000]}
        cellSize={25.4}
        sectionSize={304.8}
        cellColor="#ddd6cb"
        sectionColor="#c4b8a6"
        fadeDistance={9000}
        infiniteGrid
      />

      {shown.filter((b) => !selIds.has(b.id)).map((b) => boardMesh(b))}
      {walls.filter((w) => !selIds.has(w.id)).map((w) => wallMesh(w))}
      {pivot && (
        <group ref={setSelGroup} position={pivot}>
          {shown.filter((b) => selIds.has(b.id)).map((b) => boardMesh(b, pivot))}
          {selectedWall && wallMesh(selectedWall, pivot)}
        </group>
      )}

      {shownPlanes.map((pl) => (
        <PlaneMesh
          key={pl.id}
          plane={pl}
          lit={hoverPlane === pl.id || (!picking && !planePick)}
          onClick={(e) => onPlaneClick(pl, e)}
          onHover={(e) => {
            e.stopPropagation();
            if (hover) setHover(null);
            if (hoverPlane !== pl.id) setHoverPlane(pl.id);
          }}
          onLeave={() => setHoverPlane(null)}
          pickable={picking || planePick}
        />
      ))}
      {(picking || planePick) && hover && !hoverPlane && solids.some((x) => x.id === hover.boardId) && (
        <FaceHighlight board={solids.find((x) => x.id === hover.boardId)!} face={hover.face} />
      )}
      {mate?.hover && solids.some((x) => x.id === mate.hover!.id) && (
        <EndHighlight solid={solids.find((x) => x.id === mate.hover!.id)!} end={mate.hover} color={hoverOk ? '#2f6fd6' : '#c0392b'} />
      )}
      {mate?.part && solids.some((x) => x.id === mate.part!.id) && (
        <EndHighlight solid={solids.find((x) => x.id === mate.part!.id)!} end={mate.part} color="#2e8b57" />
      )}
      {(!mate || !mate.part) && focused && (
        <>
          <EndHighlight solid={focused.a} end={focused.m.part} color="#2e8b57" />
          <EndHighlight solid={focused.b} end={focused.m.target} color="#d9822b" />
        </>
      )}

      {sketchBoard && isPlane(sketchBoard) && sketch?.face && (
        <PlaneMesh plane={sketchBoard} lit={false} pickable={false} onClick={() => undefined} onHover={() => undefined} onLeave={() => undefined} />
      )}
      {sketchBoard && sketch?.face && (
        <SketchLayer board={sketchBoard} sketch={sketch} unit={unit} setSketch={setSketch} project={project} dispatch={dispatch} />
      )}

      <ViewProbe out={view} />
      <Dimensions dims={project.dimensions ?? []} unit={unit} dispatch={dispatch} />
      {measure && <MeasureLayer measure={measure} unit={unit} />}

      {!sketch && !measure && !mate && !addingTo && !rotating && selected && pivot && (
        <FacePush key={selected.id} board={selected} others={solids.filter((x) => x.id !== selected.id)} unit={unit} pivot={pivot} dispatch={dispatch} />
      )}
      {handles && rotating && canRotate && (
        <RotateHandle
          group={selGroup!}
          pivot={pivot!}
          reach={Math.max(...selBox!.max.map((v, i) => v - selBox!.min[i]))}
          snapDeg={rotateSnap}
          resetKey={project}
          onRotate={(q) => dispatch({ type: 'rotate', id: selectedId!, q, pivot: pivot! })}
        />
      )}
      {handles && !(rotating && canRotate) && (
        <MoveHandle
          box={selBox!}
          pivot={pivot!}
          group={selGroup!}
          others={solids.filter((x) => !selIds.has(x.id)).map(boardBox)}
          onMove={(d) => {
            if (selected) dispatch({ type: 'update', id: selected.id, patch: { position: addV(selected.position, d) } });
            else if (selectedWall) dispatch({ type: 'updateWall', id: selectedWall.id, patch: { position: addV(selectedWall.position, d) } });
            else if (selectedAssembly) dispatch({ type: 'moveAssembly', id: selectedAssembly.id, delta: d });
          }}
        />
      )}

      <OrbitControls makeDefault target={[300, 200, 0]} enableRotate={!sketch?.face} />
      {sketchBoard && sketch?.face && <AimAtFace board={sketchBoard} face={sketch.face} />}
      <GizmoHelper alignment="bottom-right" margin={[70, 70]}>
        <GizmoViewport labelColor="white" axisHeadScale={0.9} />
      </GizmoHelper>
    </Canvas>
  );
}

/** Load the CAD kernel and mesh a board that has cuts; null until ready. */
function useCutGeometry(board: Board): { solid: BufferGeometry; edges: BufferGeometry } | null {
  const hasCuts = (board.cuts?.length ?? 0) > 0 || !!board.profile;
  const key = shapeKey(board);
  const [data, setData] = useState<{ key: string; mesh: BoardMeshData | null } | null>(null);

  useEffect(() => {
    if (!hasCuts) return;
    let live = true;
    const build = () => live && setData({ key, mesh: meshBoard(board) });
    if (cadKernelReady()) build();
    else loadCadKernel().then(build, (err) => console.error('CAD kernel failed to load', err));
    return () => {
      live = false;
    };
    // `key` captures every shape input of `board`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, hasCuts]);

  const geometry = useMemo(() => {
    if (!hasCuts || !data || data.key !== key || !data.mesh) return null;
    const solid = new BufferGeometry();
    solid.setAttribute('position', new BufferAttribute(data.mesh.positions, 3));
    solid.setAttribute('normal', new BufferAttribute(data.mesh.normals, 3));
    solid.setIndex(new BufferAttribute(data.mesh.indices, 1));
    const edges = new BufferGeometry();
    edges.setAttribute('position', new BufferAttribute(data.mesh.edges, 3));
    return { solid, edges };
  }, [data, key, hasCuts]);

  useEffect(
    () => () => {
      geometry?.solid.dispose();
      geometry?.edges.dispose();
    },
    [geometry],
  );
  return geometry;
}

const addV = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/**
 * Places a board or wall where it really is: its box, turned about its centre.
 * Children are drawn in the box's own frame, from its min corner. `origin` is
 * the parent group's place, when it sits inside one.
 */
function Posed({ solid, origin, children }: { solid: Solid; origin?: Vec3; children: ReactNode }) {
  const size = worldSize(solid);
  const c = solidCentre(solid);
  const o = origin ?? [0, 0, 0];
  return (
    <group position={[c[0] - o[0], c[1] - o[1], c[2] - o[2]]} quaternion={solid.rotation ?? [0, 0, 0, 1]}>
      <group position={[-size[0] / 2, -size[1] / 2, -size[2] / 2]}>{children}</group>
    </group>
  );
}

function BoardMesh({
  board,
  origin,
  color,
  selected,
  dimmed,
  onClick,
  onHover,
  onLeave,
}: {
  board: Board;
  /** The parent group's place, when the board sits inside one (the selection). */
  origin?: Vec3;
  color: string;
  selected: boolean;
  dimmed: boolean;
  onClick: (e: ThreeEvent<MouseEvent>) => void;
  onHover: (e: ThreeEvent<PointerEvent>) => void;
  onLeave: () => void;
}) {
  const size = worldSize(board);
  const cutGeometry = useCutGeometry(board);
  const edgeColor = selected ? '#1d4fa3' : '#5b4a36';
  const material = (
    <meshStandardMaterial
      color={color}
      roughness={0.85}
      emissive={selected ? '#2f6fd6' : '#000'}
      emissiveIntensity={selected ? 0.25 : 0}
      transparent={dimmed}
      opacity={dimmed ? 0.35 : 1}
    />
  );

  return (
    <Posed solid={board} origin={origin}>
      {cutGeometry ? (
        <group key={cutGeometry.solid.uuid}>
          <mesh geometry={cutGeometry.solid} onClick={onClick} onPointerMove={onHover} onPointerOut={onLeave}>
            {material}
          </mesh>
          <lineSegments geometry={cutGeometry.edges}>
            <lineBasicMaterial color={edgeColor} />
          </lineSegments>
        </group>
      ) : (
        <mesh
          position={[size[0] / 2, size[1] / 2, size[2] / 2]}
          onClick={onClick}
          onPointerMove={onHover}
          onPointerOut={onLeave}
        >
          <boxGeometry args={size} />
          {material}
          <Edges color={edgeColor} lineWidth={selected ? 2 : 1} />
        </mesh>
      )}
    </Posed>
  );
}

/** A wall: a plain grey block that parts snap to and assemblies attach to. */
function WallMesh({
  wall,
  origin,
  selected,
  onClick,
  onHover,
  onLeave,
}: {
  wall: Wall;
  origin?: Vec3;
  selected: boolean;
  onClick: (e: ThreeEvent<MouseEvent>) => void;
  onHover: (e: ThreeEvent<PointerEvent>) => void;
  onLeave: () => void;
}) {
  const size = worldSize(wall);
  return (
    <Posed solid={wall} origin={origin}>
      <mesh position={[size[0] / 2, size[1] / 2, size[2] / 2]} onClick={onClick} onPointerMove={onHover} onPointerOut={onLeave}>
        <boxGeometry args={size} />
        <meshStandardMaterial color="#d8d3cb" roughness={0.95} emissive={selected ? '#2f6fd6' : '#000'} emissiveIntensity={selected ? 0.2 : 0} />
        <Edges color={selected ? '#1d4fa3' : '#9a948a'} lineWidth={selected ? 2 : 1} />
      </mesh>
    </Posed>
  );
}

/** Arrow handles that move a board, a wall or a whole assembly, snapping to nearby faces. */
function MoveHandle({
  box,
  pivot,
  group,
  others,
  onMove,
}: {
  /** The box around what is being moved, at its current place. */
  box: Box;
  /** Where the group sits before the drag. */
  pivot: Vec3;
  group: Group;
  /** Boxes it snaps to. */
  others: Box[];
  /** Called with how far it moved when the drag ends. */
  onMove: (delta: Vec3) => void;
}) {
  const dragging = useRef(false);

  const snapped = (): Vec3 => {
    const d: Vec3 = [group.position.x - pivot[0], group.position.y - pivot[1], group.position.z - pivot[2]];
    const min = addV(box.min, d);
    const max = addV(box.max, d);
    const p = snapPosition({ min, max }, others, SNAP_MM);
    return [p[0] - box.min[0], p[1] - box.min[1], p[2] - box.min[2]];
  };

  return (
    <TransformControls
      object={group}
      mode="translate"
      size={0.8}
      onMouseDown={() => (dragging.current = true)}
      onObjectChange={() => {
        if (!dragging.current) return;
        const d = snapped();
        group.position.set(pivot[0] + d[0], pivot[1] + d[1], pivot[2] + d[2]);
      }}
      onMouseUp={() => {
        dragging.current = false;
        const d = snapped().map((v) => Math.round(v * 100) / 100) as Vec3;
        if (d.some((v) => Math.abs(v) > 1e-6)) onMove(d);
        else group.position.set(pivot[0], pivot[1], pivot[2]);
      }}
    />
  );
}

const AXIS_NAMES = ['X', 'Y', 'Z'];
const DEG = 180 / Math.PI;

/** "30° about Y" for a turn that is about one world axis, else "30°". */
function describeTurn(q: Quat): string {
  const angle = qAngle(q);
  const l = Math.hypot(q[0], q[1], q[2]);
  if (l < 1e-9) return '0°';
  const axis = [q[0] / l, q[1] / l, q[2] / l].map((v) => v * Math.sign(q[3] || 1));
  const i = axis.findIndex((v) => Math.abs(v) > 0.999);
  const deg = Math.round(angle * 10) / 10;
  return i >= 0 ? `${axis[i] < 0 ? '−' : ''}${deg}° about ${AXIS_NAMES[i]}` : `${deg}°`;
}

/**
 * Rotation rings, like SolidWorks' Rotate Component triad: drag the red, green
 * or blue ring to turn about X, Y or Z, or the grey ball inside to turn
 * freely. Turns jump by `snapDeg` when set. The turn is kept when the mouse
 * is let go, as one undo step.
 */
function RotateHandle({
  group,
  pivot,
  reach,
  snapDeg,
  resetKey,
  onRotate,
}: {
  group: Group;
  pivot: Vec3;
  /** Size of what is turning, mm, so the rings sit round it. */
  reach: number;
  snapDeg: number | null;
  /** Changes once the turned parts are drawn in their new places; the rings then square up again. */
  resetKey: unknown;
  onRotate: (q: Quat) => void;
}) {
  const dragging = useRef(false);
  const [label, setLabel] = useState<string | null>(null);
  const { camera, size } = useThree();
  // Make the rings about as big as the part on screen (but never tiny).
  const px = reach / mmPerPixel(camera, pivot, size.height);
  const gizmoSize = Math.min(2.2, Math.max(0.9, px / 220));

  // Square the group up in the same frame that the parts are drawn turned.
  useLayoutEffect(() => {
    group.quaternion.identity();
  }, [resetKey, group]);

  return (
    <>
      <TransformControls
        object={group}
        mode="rotate"
        space="world"
        size={gizmoSize}
        rotationSnap={snapDeg ? snapDeg / DEG : null}
        onMouseDown={() => {
          dragging.current = true;
          setLabel('0°');
        }}
        onObjectChange={() => {
          if (!dragging.current) return;
          const q = group.quaternion;
          setLabel(describeTurn([q.x, q.y, q.z, q.w]));
        }}
        onMouseUp={() => {
          dragging.current = false;
          setLabel(null);
          const q = group.quaternion;
          const turn: Quat = [q.x, q.y, q.z, q.w];
          if (qAngle(turn) > 0.01) onRotate(turn);
          else group.quaternion.identity();
        }}
      />
      {label && (
        <Html position={pivot} center style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
          <div className="rotate-tag">{label}</div>
        </Html>
      )}
    </>
  );
}

/** Lights up what a mate grabs: a face, an edge (a thick line) or a corner (a dot). */
function EndHighlight({ solid, end, color }: { solid: Solid; end: MateEnd; color: string }) {
  if (end.face) return <FaceHighlight board={solid} face={end.face} color={color} />;
  if (end.edge) {
    const [a, b] = edgeEndsWorld(solid, end.edge);
    return <Line raycast={() => null} points={[a, b]} color={color} lineWidth={6} depthTest={false} renderOrder={9} />;
  }
  return (
    <mesh position={endGeometry(solid, end).point} raycast={() => null} renderOrder={9}>
      <sphereGeometry args={[7, 16, 12]} />
      <meshBasicMaterial color={color} depthTest={false} />
    </mesh>
  );
}

/** A flat quad over a face, from sketch coordinates. */
function faceQuad(board: Solid, face: FaceRef, margin: number, lift: number): BufferGeometry {
  const [fu, fv] = faceSize(board, face);
  const corners = [
    facePointWorld(board, face, -margin, -margin, lift),
    facePointWorld(board, face, fu + margin, -margin, lift),
    facePointWorld(board, face, fu + margin, fv + margin, lift),
    facePointWorld(board, face, -margin, fv + margin, lift),
  ];
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(corners.flat()), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

/** How big a plane with no size of its own (Front, Top, Right) is drawn, mm. */
const PLANE_DRAW = 1200;

/**
 * A reference plane, drawn like SolidWorks does: a see-through square with a
 * border and its name. Planes with no size are drawn centred on their origin.
 */
function PlaneMesh({
  plane,
  lit,
  pickable,
  onClick,
  onHover,
  onLeave,
}: {
  plane: Plane;
  lit: boolean;
  pickable: boolean;
  onClick: (e: ThreeEvent<MouseEvent>) => void;
  onHover: (e: ThreeEvent<PointerEvent>) => void;
  onLeave: () => void;
}) {
  const [fu, fv] = faceSize(plane, plane.face);
  const sized = fu > 1 && fv > 1;
  const [u0, v0, u1, v1] = sized ? [0, 0, fu, fv] : [-PLANE_DRAW / 2, -PLANE_DRAW / 2, PLANE_DRAW / 2, PLANE_DRAW / 2];
  const corners = useMemo(
    () => [
      facePointWorld(plane, plane.face, u0, v0),
      facePointWorld(plane, plane.face, u1, v0),
      facePointWorld(plane, plane.face, u1, v1),
      facePointWorld(plane, plane.face, u0, v1),
    ],
    [plane, u0, v0, u1, v1],
  );
  const geometry = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(corners.flat()), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    return g;
  }, [corners]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const color = lit ? '#2f6fd6' : '#7c93b8';
  return (
    <group>
      <mesh
        geometry={geometry}
        raycast={pickable ? undefined : () => null}
        onClick={onClick}
        onPointerMove={onHover}
        onPointerOut={onLeave}
        renderOrder={2}
      >
        <meshBasicMaterial color={color} transparent opacity={lit ? 0.22 : 0.08} side={DoubleSide} depthWrite={false} />
      </mesh>
      <Line raycast={() => null} points={[...corners, corners[0]]} color={color} lineWidth={lit ? 2 : 1} />
      <Html position={corners[3]} style={{ pointerEvents: 'none' }} zIndexRange={[12, 0]}>
        <div className={`plane-tag${lit ? ' lit' : ''}`}>{plane.name}</div>
      </Html>
    </group>
  );
}

function FaceHighlight({ board, face, color = '#2f6fd6' }: { board: Solid; face: FaceRef; color?: string }) {
  const geometry = useMemo(() => faceQuad(board, face, 0, 0.4), [board, face]);
  return (
    <mesh geometry={geometry} raycast={() => null}>
      <meshBasicMaterial color={color} transparent opacity={0.35} side={DoubleSide} depthWrite={false} />
    </mesh>
  );
}

/** Turn the camera to look straight at the sketch face, like "Normal To". */
function AimAtFace({ board, face }: { board: Board; face: FaceRef }) {
  const { camera, controls } = useThree();
  const key = `${board.id}:${face.axis}:${face.side}`;
  useEffect(() => {
    const c = controls as unknown as OrbitControlsImpl | null;
    if (!c) return;
    const [fu, fv] = faceSize(board, face);
    const center = facePointWorld(board, face, fu / 2, fv / 2);
    const n = faceNormalWorld(board, face);
    // A plane has no size of its own: step back far enough to draw a cabinet on it.
    const dist = Math.max(fu, fv, isPlane(board) ? 900 : 150) * 1.9;
    // Nudge off the exact pole so the orbit camera keeps its up direction.
    const nudge = Math.abs(n[1]) > 0.5 ? 0.02 * dist : 0;
    c.target.set(center[0], center[1], center[2]);
    camera.position.set(center[0] + n[0] * dist, center[1] + n[1] * dist, center[2] + n[2] * dist + nudge);
    c.update();
    // Only re-aim when a different face is chosen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, controls]);
  return null;
}

function toWorld(board: Board, face: FaceRef, pts: P2[], lift = 0.6): Vec3[] {
  return pts.map(([u, v]) => facePointWorld(board, face, u, v, lift));
}

const SNAP_COLORS: Record<SnapKind, string> = {
  corner: '#2e8b57',
  endpoint: '#1d4fa3',
  center: '#1d4fa3',
  midpoint: '#0e9aa7',
  intersection: '#7b3fbf',
  edge: '#c0392b',
  line: '#c0392b',
  align: '#555',
  grid: '#555',
};

/** The marker, dotted guides and label that show what the cursor snapped to. */
function SnapHints({ board, face, hint, showLabel }: { board: Board; face: FaceRef; hint: SnapResult; showLabel: boolean }) {
  const color = SNAP_COLORS[hint.kind];
  const at = facePointWorld(board, face, hint.p[0], hint.p[1], 1);
  const isPoint = hint.kind !== 'align' && hint.kind !== 'edge' && hint.kind !== 'line';
  return (
    <group>
      {hint.guides.map((g, i) => (
        <Line key={i} raycast={() => null} points={toWorld(board, face, [g.from, g.to], 0.9)} color="#666" lineWidth={1} dashed dashSize={5} gapSize={4} depthTest={false} />
      ))}
      {hint.guides.map((g, i) => (
        <mesh key={`g${i}`} position={facePointWorld(board, face, g.from[0], g.from[1], 1)} raycast={() => null} renderOrder={9}>
          <sphereGeometry args={[2, 10, 8]} />
          <meshBasicMaterial color="#666" depthTest={false} />
        </mesh>
      ))}
      <mesh position={at} raycast={() => null} renderOrder={9}>
        {isPoint ? <sphereGeometry args={[3.2, 14, 10]} /> : <boxGeometry args={[4.5, 4.5, 4.5]} />}
        <meshBasicMaterial color={color} depthTest={false} />
      </mesh>
      {showLabel && SNAP_LABELS[hint.kind] && (
        <Html position={at} style={{ pointerEvents: 'none' }} zIndexRange={[15, 0]}>
          <div className="snap-tag" style={{ background: color }}>
            {SNAP_LABELS[hint.kind]}
          </div>
        </Html>
      )}
    </group>
  );
}

/** Whether a lines-and-arcs click lands on the start point, closing the shape. */
function closeEnough(a: P2, b: ProfilePoint | undefined, tol: number): boolean {
  return !!b && Math.hypot(a[0] - b.u, a[1] - b.v) <= tol;
}

/** The sketch plane: drag to draw rectangles and circles, click for lines and arcs. */
function SketchLayer({
  board,
  sketch,
  unit,
  setSketch,
  project,
  dispatch,
}: {
  board: Board;
  sketch: SketchState;
  unit: UnitSystem;
  setSketch: (s: SketchState | null) => void;
  project: Project;
  dispatch: (a: Action) => void;
}) {
  const face = sketch.face!;
  const plane = useMemo(() => faceQuad(board, face, isPlane(board) ? 5000 : 600, 0.5), [board, face]);
  const faceOnly = useMemo(() => faceQuad(board, face, 0, 0.45), [board, face]);
  const start = useRef<[number, number] | null>(null);
  const [cursor, setCursor] = useState<P2 | null>(null);
  const [hint, setHint] = useState<SnapResult | null>(null);
  const { camera, size } = useThree();
  const step = unit === 'in' ? 25.4 / 16 : 1;
  const draft = sketch.draft;

  // What the cursor can snap to: the face itself, the other sketches on this
  // face, and the outline being drawn.
  const draftPoints = draft?.points;
  const scene = useMemo(() => {
    const others = (board.sketches ?? [])
      .filter((sk) => sk.id !== sketch.sketchId && sk.shape && sk.face.axis === face.axis && sk.face.side === face.side)
      .map((sk) => ({ shape: sk.shape!, repeat: sk.repeat }));
    return snapScene(faceSize(board, face), others, draftPoints ?? []);
  }, [board, face, sketch.sketchId, draftPoints]);

  /** The cursor's snapped sketch position; also remembers what it snapped to for the hints. */
  const uvOf = (e: ThreeEvent<PointerEvent>): P2 => {
    const raw = worldToFaceUV(board, face, [e.point.x, e.point.y, e.point.z]);
    // Things grab the cursor within a few screen pixels, however far the camera is.
    const mmPerPx = mmPerPixel(camera, [e.point.x, e.point.y, e.point.z], size.height);
    const r = snapSketchPoint(raw, scene, SNAP_PX * mmPerPx, step);
    setHint(r.kind === 'grid' ? null : r);
    return r.p;
  };

  const shapeFrom = (a: P2, b: P2): SketchShape =>
    sketch.tool === 'rect'
      ? { kind: 'rect', u: a[0], v: a[1], w: b[0] - a[0], h: b[1] - a[1] }
      : { kind: 'circle', u: a[0], v: a[1], d: 2 * Math.hypot(b[0] - a[0], b[1] - a[1]) };

  /** One click of the lines-and-arcs tool. */
  const linesClick = (p: P2) => {
    const d: LinesDraft = draft ?? { points: [], arc: false, arcEnd: null };
    const pts = d.points;
    const isStart = (q: P2) => pts.length >= 2 && q[0] === pts[0].u && q[1] === pts[0].v;
    const finish = (points: ProfilePoint[]) =>
      setSketch({ ...sketch, draft: undefined, shape: { kind: 'profile', points } });

    if (pts.length === 0) {
      setSketch({ ...sketch, shape: null, pull: undefined, draft: { ...d, points: [{ u: p[0], v: p[1] }] } });
      return;
    }
    const last = pts.at(-1)!;
    if (d.arc && !d.arcEnd) {
      if (p[0] === last.u && p[1] === last.v) return;
      setSketch({ ...sketch, draft: { ...d, arcEnd: p } });
      return;
    }
    if (d.arc && d.arcEnd) {
      const bulge = bulgeThrough([last.u, last.v], d.arcEnd, p);
      const withBulge = [...pts.slice(0, -1), { ...last, bulge }];
      if (isStart(d.arcEnd)) return finish(withBulge);
      setSketch({
        ...sketch,
        draft: { ...d, arcEnd: null, points: [...withBulge, { u: d.arcEnd[0], v: d.arcEnd[1] }] },
      });
      return;
    }
    if (p[0] === last.u && p[1] === last.v) return;
    if (isStart(p)) {
      if (pts.length >= 3 || pts.some((q) => q.bulge)) finish(pts);
      return;
    }
    setSketch({ ...sketch, draft: { ...d, points: [...pts, { u: p[0], v: p[1] }] } });
  };

  const s = sketch.shape;
  const origin = facePointWorld(board, face, 0, 0, 0.8);
  const f = (mm: number) => formatLength(Math.abs(mm), unit);
  const labelAt =
    s && s.kind === 'rect'
      ? facePointWorld(board, face, s.u + s.w / 2, s.v + s.h / 2, 1)
      : s && s.kind === 'circle'
        ? facePointWorld(board, face, s.u, s.v, 1)
        : null;

  // Live preview of an unfinished lines-and-arcs outline.
  let preview: P2[] | null = null;
  let previewLabel: string | null = null;
  if (draft && draft.points.length) {
    preview = sampleProfile(draft.points, false);
    const last = draft.points.at(-1)!;
    const a: P2 = [last.u, last.v];
    if (draft.arc && draft.arcEnd) {
      const through = cursor ?? draft.arcEnd;
      const bulge = bulgeThrough(a, draft.arcEnd, through);
      preview = [...preview, ...sampleProfile([{ ...last, bulge }, { u: draft.arcEnd[0], v: draft.arcEnd[1] }], false).slice(1)];
      previewLabel = bulge ? `R ${f(arcRadius(a, draft.arcEnd, bulge))}` : 'straight';
    } else if (cursor) {
      preview = [...preview, cursor];
      previewLabel = f(Math.hypot(cursor[0] - a[0], cursor[1] - a[1]));
    }
  }

  return (
    <group>
      <mesh geometry={faceOnly} raycast={() => null}>
        <meshBasicMaterial color="#2f6fd6" transparent opacity={0.12} side={DoubleSide} depthWrite={false} />
      </mesh>
      <mesh
        geometry={plane}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          const uv = uvOf(e);
          if (sketch.tool === 'lines') {
            // A finished outline stays put; "Erase and redraw" starts over.
            if (!sketch.shape) linesClick(uv);
            return;
          }
          (e.target as Element).setPointerCapture?.(e.pointerId);
          start.current = uv;
          setSketch({ ...sketch, shape: shapeFrom(uv, uv), pull: undefined });
        }}
        onPointerMove={(e) => {
          const uv = uvOf(e);
          if (sketch.tool === 'lines') setCursor(uv);
          else if (start.current) setSketch({ ...sketch, shape: shapeFrom(start.current, uv) });
        }}
        onPointerOut={() => {
          setCursor(null);
          setHint(null);
        }}
        onPointerUp={(e) => {
          if (!start.current) return;
          const shape = shapeFrom(start.current, uvOf(e));
          start.current = null;
          const tiny = shape.kind === 'rect' ? Math.abs(shape.w) < 1 || Math.abs(shape.h) < 1 : shape.kind === 'circle' && shape.d < 1;
          setSketch({ ...sketch, shape: tiny ? null : shape });
        }}
      >
        <meshBasicMaterial transparent opacity={0} side={DoubleSide} depthWrite={false} />
      </mesh>
      <mesh position={origin} raycast={() => null}>
        <sphereGeometry args={[4, 16, 12]} />
        <meshBasicMaterial color="#c0392b" />
      </mesh>
      <Html position={origin} center style={{ pointerEvents: 'none' }}>
        <div className="origin-tag">0, 0</div>
      </Html>
      {s && <Line raycast={() => null} points={toWorld(board, face, sampleProfile(shapeToProfile(s)))} color="#1d4fa3" lineWidth={2.5} />}
      {s &&
        repeatShape(s, sketch.repeat)
          .slice(1)
          .map((c, i) => (
            <Line key={i} raycast={() => null} points={toWorld(board, face, sampleProfile(shapeToProfile(c)))} color="#4a7fd4" lineWidth={2} dashed dashSize={6} gapSize={3} />
          ))}
      {s && !draft && !start.current && <PushPull project={project} board={board} sketch={sketch} unit={unit} setSketch={setSketch} dispatch={dispatch} />}
      {s && labelAt && !sketch.pull && !isSaved(board, sketch) && (
        <Html position={labelAt} center style={{ pointerEvents: 'none' }}>
          <div className="dim-tag">
            {s.kind === 'rect' ? `${f(s.w)} × ${f(s.h)}` : s.kind === 'circle' ? `⌀ ${f(s.d)}` : ''}
          </div>
        </Html>
      )}
      {preview && preview.length >= 2 && (
        <Line raycast={() => null} points={toWorld(board, face, preview)} color="#1d4fa3" lineWidth={2.5} />
      )}
      {draft?.points.map((p, i) => (
        <mesh key={i} position={facePointWorld(board, face, p.u, p.v, 0.9)} raycast={() => null}>
          <sphereGeometry args={[i === 0 ? 3.5 : 2.5, 12, 8]} />
          <meshBasicMaterial color={i === 0 ? '#2e8b57' : '#1d4fa3'} />
        </mesh>
      ))}
      {draft?.arcEnd && (
        <mesh position={facePointWorld(board, face, draft.arcEnd[0], draft.arcEnd[1], 0.9)} raycast={() => null}>
          <sphereGeometry args={[2.5, 12, 8]} />
          <meshBasicMaterial color="#1d4fa3" />
        </mesh>
      )}
      {sketch.tool === 'lines' && !s && cursor && (
        <Html position={facePointWorld(board, face, cursor[0], cursor[1], 1)} style={{ pointerEvents: 'none' }}>
          <div className="cursor-tag">
            {[
              previewLabel ?? (draft?.points.length ? '' : 'Click to start'),
              draft && draft.points.length >= 2 && closeEnough(cursor, draft.points[0], 0.001) ? 'close' : hint ? SNAP_LABELS[hint.kind] : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </Html>
      )}
      {hint && <SnapHints board={board} face={face} hint={hint} showLabel={sketch.tool !== 'lines' || !!s} />}
    </group>
  );
}

/** Hands the camera and view height out to the pointer handlers. */
function ViewProbe({ out }: { out: RefObject<{ camera: Camera; height: number } | null> }) {
  const { camera, size } = useThree();
  out.current = { camera, height: size.height };
  return null;
}

const MEASURE_COLORS: Record<MeasurePoint['kind'], string> = {
  corner: '#2e8b57',
  midpoint: '#0e9aa7',
  center: '#1d4fa3',
  endpoint: '#1d4fa3',
  intersection: '#7b3fbf',
  edge: '#c0392b',
  face: '#555',
};

function PointMarker({ pt, big }: { pt: MeasurePoint; big?: boolean }) {
  return (
    <mesh position={pt.p} raycast={() => null} renderOrder={9}>
      {pt.kind === 'face' || pt.kind === 'edge' ? <boxGeometry args={[4.5, 4.5, 4.5]} /> : <sphereGeometry args={[big ? 4 : 3.2, 14, 10]} />}
      <meshBasicMaterial color={MEASURE_COLORS[pt.kind]} depthTest={false} />
    </mesh>
  );
}

/** The tape measure while measuring: the snapped cursor, the first point and the live distance. */
function MeasureLayer({ measure, unit }: { measure: MeasureState; unit: UnitSystem }) {
  const { from, hover } = measure;
  const live = from && hover ? measureText(from.p, hover.p, unit) : null;
  return (
    <group>
      {from && <PointMarker pt={from} big />}
      {hover && <PointMarker pt={hover} />}
      {from && hover && (
        <Line raycast={() => null} points={[from.p, hover.p]} color="#1d4fa3" lineWidth={2} dashed dashSize={8} gapSize={5} depthTest={false} />
      )}
      {hover && (
        <Html position={hover.p} style={{ pointerEvents: 'none' }} zIndexRange={[15, 0]}>
          <div className="measure-tag live">
            {live ? (
              <>
                <span>{live.total}</span>
                {live.parts && <span className="parts">{live.parts}</span>}
              </>
            ) : (
              <span>{MEASURE_LABELS[hover.kind]}</span>
            )}
          </div>
        </Html>
      )}
    </group>
  );
}

/** Dimensions kept on screen: a line with end marks and a label that can remove it. */
function Dimensions({ dims, unit, dispatch }: { dims: Dimension[]; unit: UnitSystem; dispatch: (a: Action) => void }) {
  return (
    <group>
      {dims.map((d) => {
        const t = measureText(d.a, d.b, unit);
        const mid: Vec3 = [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2, (d.a[2] + d.b[2]) / 2];
        return (
          <group key={d.id}>
            <Line raycast={() => null} points={[d.a, d.b]} color="#1d4fa3" lineWidth={2} depthTest={false} />
            {[d.a, d.b].map((p, i) => (
              <mesh key={i} position={p} raycast={() => null} renderOrder={9}>
                <sphereGeometry args={[2.6, 12, 8]} />
                <meshBasicMaterial color="#1d4fa3" depthTest={false} />
              </mesh>
            ))}
            <Html position={mid} center zIndexRange={[14, 0]} style={{ pointerEvents: 'none' }}>
              <div className="measure-tag" title="A kept measurement">
                <span>{t.total}</span>
                {t.parts && <span className="parts">{t.parts}</span>}
                <button className="remove" aria-label="Remove dimension" title="Remove this dimension" onClick={() => dispatch({ type: 'removeDimension', id: d.id })}>
                  ×
                </button>
              </div>
            </Html>
          </group>
        );
      })}
    </group>
  );
}
