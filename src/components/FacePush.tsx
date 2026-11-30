// Push/pull on a whole part, like SketchUp's push/pull: the selected part
// shows an orange arrow on each end, edge and face. Drag one out or in and the
// part grows or shrinks that way while the opposite side stays put. It stops
// level with faces of other parts, walls and the floor as it passes them.
// After letting go (or clicking an arrow), type an exact distance and press
// Enter.

import { Edges, Html } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Quaternion, Vector3, type Group, type PerspectiveCamera } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { faceAxes, faceLabel, faceNormalWorld, facePointWorld, localSize, type Vec3 } from '../lib/faces';
import { worldSize, type Board, type FaceRef, type Solid } from '../lib/model';
import { solidCentre } from '../lib/pose';
import { screenPull } from '../lib/pushpull';
import { canPushFace, nearestStop, pushFace, pushLimit, pushStops, sizeName, type PushStop } from '../lib/resize';
import type { Action } from '../lib/store';
import { formatForInput, formatLength, parseLength, type UnitSystem } from '../lib/units';

const ORANGE = '#e07b1a';
/** How close, in screen pixels, a drag has to come to a face to stop on it. */
const STOP_PX = 12;

const FACES: FaceRef[] = [0, 1, 2].flatMap((axis) => [0, 1].map((side) => ({ axis, side }) as FaceRef));
const sameFace = (a: FaceRef | null, b: FaceRef | null) => !!a && !!b && a.axis === b.axis && a.side === b.side;

interface Props {
  board: Board;
  /** Other parts and walls a pushed face can line up with. */
  others: Solid[];
  unit: UnitSystem;
  /** Where the move arrows sit, so the push arrows keep clear of them. */
  pivot: Vec3;
  dispatch: (a: Action) => void;
}

/** Where a face's arrow sits: the middle of the face, or off to one side if that is where the move arrows are. */
function gripPoint(b: Board, face: FaceRef, pivot: Vec3): Vec3 {
  const s = localSize(b);
  const [ua, va] = faceAxes(face);
  let u = s[ua] / 2;
  let v = s[va] / 2;
  const mid = facePointWorld(b, face, u, v);
  const reach = Math.max(...s);
  if (Math.hypot(mid[0] - pivot[0], mid[1] - pivot[1], mid[2] - pivot[2]) < reach * 0.2) {
    if (s[ua] >= s[va]) u = s[ua] * 0.8;
    else v = s[va] * 0.8;
  }
  return facePointWorld(b, face, u, v);
}

export function FacePush({ board, others, unit, pivot, dispatch }: Props) {
  const { camera, size, controls, gl } = useThree();
  // The face being pushed, how far (mm, + out), and the stop it is on.
  const [active, setActiveState] = useState<{ face: FaceRef; amount: number; stop: PushStop | null; dragging: boolean } | null>(null);
  // The latest drag, for the window listeners.
  const latest = useRef(active);
  const setActive = (a: typeof active) => {
    latest.current = a;
    setActiveState(a);
  };
  // After a push: what was done, so a typed distance can change it.
  // `size` is the part's size the push left, so an undo or a typed size elsewhere closes it.
  const [done, setDone] = useState<{ face: FaceRef; amount: number; size: number } | null>(null);
  const [hover, setHover] = useState<FaceRef | null>(null);
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const step = unit === 'in' ? 25.4 / 16 : 1;

  // A different part selected: start over.
  useEffect(() => {
    setActive(null);
    setDone(null);
  }, [board.id]);

  // Only when the part itself changes (the 3D view can draw a new push a frame before the part catches up).
  useEffect(() => {
    if (done && Math.abs(localSize(board)[done.face.axis] - done.size) > 0.01) setDone(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board]);

  const shown = active ?? (done ? { face: done.face, amount: done.amount, stop: null, dragging: false } : null);
  const preview = useMemo(
    () => (active && Math.abs(active.amount) > 1e-6 ? pushFace(board, active.face, active.amount) : null),
    [active, board],
  );

  const toPx = (p: Vector3) => {
    const v = p.clone().project(camera);
    return [((v.x + 1) / 2) * size.width, ((1 - v.y) / 2) * size.height] as const;
  };

  const startDrag = (face: FaceRef, x0: number, y0: number) => {
    const c = controls as unknown as OrbitControlsImpl | null;
    if (c) c.enabled = false;
    const stops = pushStops(board, face, others);
    const limit = pushLimit(board, face);
    const n = faceNormalWorld(board, face);
    const base = new Vector3(...gripPoint(board, face, pivot));
    let moved = false;
    setDone(null);
    setActive({ face, amount: 0, stop: null, dragging: true });
    const onMove = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - x0, e.clientY - y0) > 3) moved = true;
      if (!moved) return;
      const AX = 100;
      const [bx, by] = toPx(base);
      const [tx, ty] = toPx(base.clone().add(new Vector3(...n).multiplyScalar(AX)));
      const fov = ((camera as PerspectiveCamera).fov ?? 40) * (Math.PI / 180);
      const mmPerPx = (2 * camera.position.distanceTo(base) * Math.tan(fov / 2)) / size.height;
      const raw = screenPull(e.clientX - x0, e.clientY - y0, [tx - bx, ty - by], AX, mmPerPx);
      const stop = nearestStop(stops, raw, STOP_PX * mmPerPx);
      const a = Math.max(stop ? stop.amount : Math.round(raw / step) * step, limit);
      setActive({ face, amount: a, stop, dragging: true });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (c) c.enabled = true;
      gl.domElement.style.cursor = '';
      // The click that ends a drag must not select whatever part the mouse is over now.
      if (moved) {
        const swallow = (ev: MouseEvent) => ev.stopPropagation();
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 100);
      }
      const a = latest.current?.amount ?? 0;
      setActive(null);
      if (Math.abs(a) > 1e-6) dispatch({ type: 'pushFace', id: board.id, face, amount: a });
      setDone({ face, amount: a, size: Math.max(localSize(board)[face.axis] + a, localSize(board)[face.axis] + limit) });
      setText(a ? formatForInput(a, unit) : '');
      setTimeout(() => {
        input.current?.focus();
        input.current?.select();
      }, 0);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  /** A typed distance replaces the push just made (or pushes, after just clicking an arrow). */
  const applyTyped = () => {
    if (!done) return;
    const mm = parseLength(text, unit);
    if (mm === null) return;
    const target = Math.max(mm, pushLimit(board, done.face) + done.amount);
    if (Math.abs(target - done.amount) > 1e-6) dispatch({ type: 'pushFace', id: board.id, face: done.face, amount: target - done.amount });
    setDone({ face: done.face, amount: target, size: done.size + target - done.amount });
  };

  const label = (() => {
    if (!shown) return null;
    const what = sizeName(shown.face);
    const now = localSize(board)[shown.face.axis] + (active ? shown.amount : 0);
    const move = shown.amount;
    const dir = move > 0 ? 'out' : 'in';
    const head = `${faceLabel(shown.face)}: ${move ? `${dir} ${formatLength(Math.abs(move), unit)}` : 'drag ↕ or type'}`;
    const sizeLine = `${what[0].toUpperCase()}${what.slice(1)} ${formatLength(now, unit)}`;
    return { head, sizeLine, stop: active?.stop ? `Up to ${active.stop.name}` : null };
  })();

  return (
    <group>
      {FACES.filter((f) => canPushFace(board, f)).map((face) => {
        const p = gripPoint(board, face, pivot);
        const n = faceNormalWorld(board, face);
        const lit = sameFace(face, hover) || sameFace(face, shown?.face ?? null);
        const amount = active && sameFace(active.face, face) ? active.amount : 0;
        const at: Vec3 = [p[0] + n[0] * amount, p[1] + n[1] * amount, p[2] + n[2] * amount];
        return (
          <Grip
            key={`${face.axis}${face.side}`}
            at={at}
            normal={n}
            lit={lit}
            title={`${faceLabel(face)}: drag to make the part ${face.axis === 0 ? 'longer or shorter' : face.axis === 1 ? 'wider or narrower' : 'thicker or thinner'}`}
            onDown={(x, y) => startDrag(face, x, y)}
            onOver={() => {
              setHover(face);
              gl.domElement.style.cursor = 'grab';
            }}
            onOut={() => {
              setHover(null);
              if (!active) gl.domElement.style.cursor = '';
            }}
          />
        );
      })}

      {preview && (
        <group position={solidCentre(preview)} quaternion={preview.rotation ?? [0, 0, 0, 1]}>
          <mesh raycast={() => null} renderOrder={5}>
            <boxGeometry args={worldSize(preview)} />
            <meshBasicMaterial color={active!.amount > 0 ? '#5aa06f' : '#d0453a'} transparent opacity={0.35} depthTest={active!.amount > 0} depthWrite={false} />
            <Edges color={active!.amount > 0 ? '#2e7a4a' : '#a5291c'} />
          </mesh>
        </group>
      )}

      {shown && label && (
        <Html position={gripPoint(preview ?? board, shown.face, pivot)} style={{ pointerEvents: active ? 'none' : 'auto' }} zIndexRange={[20, 0]}>
          <div className="pull-tag" style={{ borderColor: ORANGE }} onPointerDown={(e) => e.stopPropagation()}>
            <span style={{ color: ORANGE }}>{label.head}</span>
            <span className="pull-size">{label.sizeLine}</span>
            {label.stop && <span className="pull-stop">⇥ {label.stop}</span>}
            {!active && done && (
              <form
                className="pull-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  applyTyped();
                }}
              >
                <input
                  ref={input}
                  aria-label="Push/pull distance"
                  value={text}
                  placeholder={unit === 'in' ? 'e.g. 1 1/2' : 'e.g. 40'}
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setDone(null);
                  }}
                  title="How far to move this side out. Start with - to move it in. Press Enter."
                />
                <button type="submit" className="primary small" title="Enter">
                  Apply
                </button>
                <button type="button" className="small" onClick={() => setDone(null)} title="Close (Esc)">
                  ✕
                </button>
              </form>
            )}
          </div>
        </Html>
      )}
    </group>
  );
}

/** One orange push/pull arrow, standing just off the face and the same size on screen however far away it is. */
function Grip({
  at,
  normal,
  lit,
  title,
  onDown,
  onOver,
  onOut,
}: {
  at: Vec3;
  normal: Vec3;
  lit: boolean;
  title: string;
  onDown: (x: number, y: number) => void;
  onOver: () => void;
  onOut: () => void;
}) {
  const turn = useMemo(() => new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), new Vector3(...normal)), [normal[0], normal[1], normal[2]]);
  const color = lit ? '#ff9a2e' : ORANGE;
  const ref = useRef<Group>(null);
  const { size } = useThree();
  useFrame(({ camera }) => {
    const g = ref.current;
    if (!g) return;
    const fov = ((camera as PerspectiveCamera).fov ?? 40) * (Math.PI / 180);
    const dist = Math.hypot(camera.position.x - at[0], camera.position.y - at[1], camera.position.z - at[2]);
    const k = ((2 * dist * Math.tan(fov / 2)) / size.height) * 1.5 * (lit ? 1.2 : 1);
    g.scale.setScalar(k);
    // Stand the arrow just off the face.
    const off = 18 * k;
    g.position.set(at[0] + normal[0] * off, at[1] + normal[1] * off, at[2] + normal[2] * off);
  });
  return (
    <group ref={ref} position={at} quaternion={turn} name={`push-grip ${title}`}>
      <mesh
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          onDown(e.nativeEvent.clientX, e.nativeEvent.clientY);
        }}
        onClick={(e) => e.stopPropagation()}
        onPointerOver={(e) => {
          e.stopPropagation();
          onOver();
        }}
        onPointerOut={onOut}
      >
        <sphereGeometry args={[13, 12, 8]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
      <mesh raycast={() => null} renderOrder={10} position={[0, -6, 0]}>
        <cylinderGeometry args={[2.2, 2.2, 14, 10]} />
        <meshBasicMaterial color={color} depthTest={false} />
      </mesh>
      <mesh raycast={() => null} renderOrder={10} position={[0, 6, 0]}>
        <coneGeometry args={[6.5, 13, 16]} />
        <meshBasicMaterial color={color} depthTest={false} />
      </mesh>
    </group>
  );
}
