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
import { useEffect, useMemo, useRef, useState } from 'react';
import { BufferAttribute, BufferGeometry, DoubleSide, type Group } from 'three';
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
import { boardBox, materialFor, worldSize, type Board, type FaceRef, type Project, type SketchShape } from '../lib/model';
import { snapPosition } from '../lib/snap';
import type { Action } from '../lib/store';
import { formatLength, type UnitSystem } from '../lib/units';

// The scene works in mm. Snap when a face comes within this distance.
const SNAP_MM = 12;

export interface SketchState {
  /** Board and face being sketched on; null while the user is picking a face. */
  boardId: string | null;
  face: FaceRef | null;
  tool: 'rect' | 'circle';
  shape: SketchShape | null;
}

interface Props {
  project: Project;
  selectedId: string | null;
  unit: UnitSystem;
  sketch: SketchState | null;
  setSketch: (s: SketchState | null) => void;
  dispatch: (a: Action) => void;
}

export function Viewport({ project, selectedId, unit, sketch, setSketch, dispatch }: Props) {
  const [selectedGroup, setSelectedGroup] = useState<Group | null>(null);
  const [hover, setHover] = useState<{ boardId: string; face: FaceRef } | null>(null);
  const selected = project.boards.find((b) => b.id === selectedId) ?? null;
  const picking = sketch !== null && sketch.boardId === null;
  const sketchBoard = sketch?.boardId ? project.boards.find((b) => b.id === sketch.boardId) ?? null : null;

  useEffect(() => {
    if (!picking) setHover(null);
  }, [picking]);

  return (
    <Canvas
      className={`viewport${picking ? ' picking' : ''}`}
      camera={{ position: [1400, 1100, 1600], fov: 40, near: 5, far: 50000 }}
      onPointerMissed={(e) => {
        if (e.button === 0 && !sketch) dispatch({ type: 'select', id: null });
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

      {project.boards.map((b) => (
        <BoardMesh
          key={b.id}
          board={b}
          color={materialFor(project, b.material).color}
          selected={!sketch && b.id === selectedId}
          dimmed={!!sketchBoard && b.id !== sketchBoard.id}
          groupRef={b.id === selectedId ? setSelectedGroup : undefined}
          onClick={(e) => {
            e.stopPropagation();
            if (picking) {
              const n = e.face?.normal;
              if (!n) return;
              const face = faceFromNormal(b, [n.x, n.y, n.z]);
              dispatch({ type: 'select', id: b.id });
              setSketch({ ...sketch!, boardId: b.id, face, shape: null });
            } else if (!sketch) {
              dispatch({ type: 'select', id: b.id });
            }
          }}
          onHover={(e) => {
            if (!picking || !e.face) return;
            const n = e.face.normal;
            const face = faceFromNormal(b, [n.x, n.y, n.z]);
            if (hover?.boardId !== b.id || hover.face.axis !== face.axis || hover.face.side !== face.side) {
              setHover({ boardId: b.id, face });
            }
          }}
          onLeave={() => picking && setHover(null)}
        />
      ))}

      {picking && hover && (
        <FaceHighlight board={project.boards.find((b) => b.id === hover.boardId)!} face={hover.face} />
      )}

      {sketchBoard && sketch?.face && (
        <SketchLayer board={sketchBoard} sketch={sketch} unit={unit} setSketch={setSketch} />
      )}

      {!sketch && selected && selectedGroup && (
        <MoveHandle board={selected} group={selectedGroup} project={project} dispatch={dispatch} />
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
  const hasCuts = (board.cuts?.length ?? 0) > 0;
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

function BoardMesh({
  board,
  color,
  selected,
  dimmed,
  groupRef,
  onClick,
  onHover,
  onLeave,
}: {
  board: Board;
  color: string;
  selected: boolean;
  dimmed: boolean;
  groupRef?: (g: Group | null) => void;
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
    <group ref={groupRef} position={board.position}>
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
    </group>
  );
}

/** Arrow handles that move the selected board, snapping to nearby faces. */
function MoveHandle({
  board,
  group,
  project,
  dispatch,
}: {
  board: Board;
  group: Group;
  project: Project;
  dispatch: (a: Action) => void;
}) {
  const size = worldSize(board);
  const dragging = useRef(false);
  const others = project.boards.filter((b) => b.id !== board.id).map(boardBox);

  const snapped = (): Vec3 => {
    const min: Vec3 = [group.position.x, group.position.y, group.position.z];
    const max: Vec3 = [min[0] + size[0], min[1] + size[1], min[2] + size[2]];
    return snapPosition({ min, max }, others, SNAP_MM);
  };

  return (
    <TransformControls
      object={group}
      mode="translate"
      size={0.8}
      onMouseDown={() => (dragging.current = true)}
      onObjectChange={() => {
        if (!dragging.current) return;
        const p = snapped();
        group.position.set(p[0], p[1], p[2]);
      }}
      onMouseUp={() => {
        dragging.current = false;
        const p = snapped().map((v) => Math.round(v * 100) / 100) as Vec3;
        if (p.some((v, i) => v !== board.position[i])) {
          dispatch({ type: 'update', id: board.id, patch: { position: p } });
        }
      }}
    />
  );
}

/** A flat quad over a face, from sketch coordinates. */
function faceQuad(board: Board, face: FaceRef, margin: number, lift: number): BufferGeometry {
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

function FaceHighlight({ board, face }: { board: Board; face: FaceRef }) {
  const geometry = useMemo(() => faceQuad(board, face, 0, 0.4), [board, face]);
  return (
    <mesh geometry={geometry} raycast={() => null}>
      <meshBasicMaterial color="#2f6fd6" transparent opacity={0.35} side={DoubleSide} depthWrite={false} />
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
    const dist = Math.max(fu, fv, 150) * 1.9;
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

function shapeOutline(board: Board, face: FaceRef, s: SketchShape): Vec3[] {
  const lift = 0.6;
  if (s.kind === 'rect') {
    return [
      facePointWorld(board, face, s.u, s.v, lift),
      facePointWorld(board, face, s.u + s.w, s.v, lift),
      facePointWorld(board, face, s.u + s.w, s.v + s.h, lift),
      facePointWorld(board, face, s.u, s.v + s.h, lift),
      facePointWorld(board, face, s.u, s.v, lift),
    ];
  }
  const pts: Vec3[] = [];
  for (let i = 0; i <= 72; i++) {
    const a = (i / 72) * Math.PI * 2;
    pts.push(facePointWorld(board, face, s.u + (Math.cos(a) * s.d) / 2, s.v + (Math.sin(a) * s.d) / 2, lift));
  }
  return pts;
}

/** The sketch plane: drag on it to draw a rectangle or circle. */
function SketchLayer({
  board,
  sketch,
  unit,
  setSketch,
}: {
  board: Board;
  sketch: SketchState;
  unit: UnitSystem;
  setSketch: (s: SketchState | null) => void;
}) {
  const face = sketch.face!;
  const plane = useMemo(() => faceQuad(board, face, 600, 0.5), [board, face]);
  const faceOnly = useMemo(() => faceQuad(board, face, 0, 0.45), [board, face]);
  const start = useRef<[number, number] | null>(null);
  const step = unit === 'in' ? 25.4 / 16 : 1;
  const snap = (n: number) => Math.round(n / step) * step;

  const uvOf = (e: ThreeEvent<PointerEvent>): [number, number] => {
    const [u, v] = worldToFaceUV(board, face, [e.point.x, e.point.y, e.point.z]);
    return [snap(u), snap(v)];
  };

  const shapeFrom = (a: [number, number], b: [number, number]): SketchShape =>
    sketch.tool === 'rect'
      ? { kind: 'rect', u: a[0], v: a[1], w: b[0] - a[0], h: b[1] - a[1] }
      : { kind: 'circle', u: a[0], v: a[1], d: 2 * Math.hypot(b[0] - a[0], b[1] - a[1]) };

  const s = sketch.shape;
  const origin = facePointWorld(board, face, 0, 0, 0.8);
  const labelAt = s
    ? s.kind === 'rect'
      ? facePointWorld(board, face, s.u + s.w / 2, s.v + s.h / 2, 1)
      : facePointWorld(board, face, s.u, s.v, 1)
    : null;
  const f = (mm: number) => formatLength(Math.abs(mm), unit);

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
          (e.target as Element).setPointerCapture?.(e.pointerId);
          const uv = uvOf(e);
          start.current = uv;
          setSketch({ ...sketch, shape: shapeFrom(uv, uv) });
        }}
        onPointerMove={(e) => {
          if (!start.current) return;
          setSketch({ ...sketch, shape: shapeFrom(start.current, uvOf(e)) });
        }}
        onPointerUp={(e) => {
          if (!start.current) return;
          const shape = shapeFrom(start.current, uvOf(e));
          start.current = null;
          const tiny = shape.kind === 'rect' ? Math.abs(shape.w) < 1 || Math.abs(shape.h) < 1 : shape.d < 1;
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
      {s && <Line points={shapeOutline(board, face, s)} color="#1d4fa3" lineWidth={2.5} />}
      {s && labelAt && (
        <Html position={labelAt} center style={{ pointerEvents: 'none' }}>
          <div className="dim-tag">{s.kind === 'rect' ? `${f(s.w)} × ${f(s.h)}` : `⌀ ${f(s.d)}`}</div>
        </Html>
      )}
    </group>
  );
}
