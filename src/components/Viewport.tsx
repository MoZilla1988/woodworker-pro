import { Canvas } from '@react-three/fiber';
import { Edges, GizmoHelper, GizmoViewport, Grid, OrbitControls, TransformControls } from '@react-three/drei';
import { useRef, useState } from 'react';
import type { Mesh } from 'three';
import { boardBox, materialFor, worldSize, type Board, type Project } from '../lib/model';
import { snapPosition } from '../lib/snap';
import type { Action } from '../lib/store';

// The scene works in mm. Snap when a face comes within this distance.
const SNAP_MM = 12;

interface Props {
  project: Project;
  selectedId: string | null;
  dispatch: (a: Action) => void;
}

export function Viewport({ project, selectedId, dispatch }: Props) {
  const [selectedMesh, setSelectedMesh] = useState<Mesh | null>(null);
  const selected = project.boards.find((b) => b.id === selectedId) ?? null;

  return (
    <Canvas
      className="viewport"
      camera={{ position: [1400, 1100, 1600], fov: 40, near: 5, far: 50000 }}
      onPointerMissed={(e) => e.button === 0 && dispatch({ type: 'select', id: null })}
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
          selected={b.id === selectedId}
          onSelect={() => dispatch({ type: 'select', id: b.id })}
          meshRef={b.id === selectedId ? setSelectedMesh : undefined}
        />
      ))}

      {selected && selectedMesh && (
        <MoveHandle board={selected} mesh={selectedMesh} project={project} dispatch={dispatch} />
      )}

      <OrbitControls makeDefault target={[300, 200, 0]} />
      <GizmoHelper alignment="bottom-right" margin={[70, 70]}>
        <GizmoViewport labelColor="white" axisHeadScale={0.9} />
      </GizmoHelper>
    </Canvas>
  );
}

function BoardMesh({
  board,
  color,
  selected,
  onSelect,
  meshRef,
}: {
  board: Board;
  color: string;
  selected: boolean;
  onSelect: () => void;
  meshRef?: (m: Mesh | null) => void;
}) {
  const size = worldSize(board);
  const center: [number, number, number] = [
    board.position[0] + size[0] / 2,
    board.position[1] + size[1] / 2,
    board.position[2] + size[2] / 2,
  ];
  return (
    <mesh
      ref={meshRef}
      position={center}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
    >
      <boxGeometry args={size} />
      <meshStandardMaterial color={color} roughness={0.85} emissive={selected ? '#2f6fd6' : '#000'} emissiveIntensity={selected ? 0.25 : 0} />
      <Edges color={selected ? '#1d4fa3' : '#5b4a36'} lineWidth={selected ? 2 : 1} />
    </mesh>
  );
}

/** Arrow handles that move the selected board, snapping to nearby faces. */
function MoveHandle({
  board,
  mesh,
  project,
  dispatch,
}: {
  board: Board;
  mesh: Mesh;
  project: Project;
  dispatch: (a: Action) => void;
}) {
  const size = worldSize(board);
  const dragging = useRef(false);
  const others = project.boards.filter((b) => b.id !== board.id).map(boardBox);

  const snapped = (): [number, number, number] => {
    const min: [number, number, number] = [
      mesh.position.x - size[0] / 2,
      mesh.position.y - size[1] / 2,
      mesh.position.z - size[2] / 2,
    ];
    const max: [number, number, number] = [min[0] + size[0], min[1] + size[1], min[2] + size[2]];
    return snapPosition({ min, max }, others, SNAP_MM);
  };

  return (
    <TransformControls
      object={mesh}
      mode="translate"
      size={0.8}
      onMouseDown={() => (dragging.current = true)}
      onObjectChange={() => {
        if (!dragging.current) return;
        const p = snapped();
        mesh.position.set(p[0] + size[0] / 2, p[1] + size[1] / 2, p[2] + size[2] / 2);
      }}
      onMouseUp={() => {
        dragging.current = false;
        const p = snapped().map((v) => Math.round(v * 100) / 100) as [number, number, number];
        if (p.some((v, i) => v !== board.position[i])) {
          dispatch({ type: 'update', id: board.id, patch: { position: p } });
        }
      }}
    />
  );
}
