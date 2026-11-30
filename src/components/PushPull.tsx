// Push/pull in the 3D view: drag the arrow on a finished sketch out of the
// face to extrude it, or into the face to cut it. After letting go, type an
// exact length and press Enter.

import { Edges, Html } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import { DoubleSide, ExtrudeGeometry, Matrix4, Quaternion, Shape, Vector3, type PerspectiveCamera } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { facePointWorld, faceSize, normalizeShape, type Vec3 } from '../lib/faces';
import type { SketchUses } from '../lib/features';
import type { Board, Project } from '../lib/model';
import { repeatShape, shapeBounds } from '../lib/pattern';
import { sampleProfile, shapeToProfile } from '../lib/profile';
import { clampPull, depthBehind, faceFrame, parsePull, pullResult, screenPull } from '../lib/pushpull';
import type { Action } from '../lib/store';
import { formatForInput, formatLength, type UnitSystem } from '../lib/units';
import { isPlane } from '../lib/planes';
import { applyCut, applyExtrude, usesOf } from './sketchActions';
import type { SketchState } from './Viewport';

interface Props {
  project: Project;
  board: Board;
  sketch: SketchState;
  unit: UnitSystem;
  setSketch: (s: SketchState | null) => void;
  dispatch: (a: Action) => void;
}

/** Where push/pull starts: 0 for a new sketch, or the current depth or distance when editing. */
export function startingPull(board: Board, sketch: SketchState, uses: SketchUses): number {
  if (uses.cut) return -(uses.cut.depth ?? depthBehind(board, sketch.face!));
  if (uses.extruded.length) return uses.extruded[0].source!.distance;
  return 0;
}

export function PushPull({ project, board, sketch, unit, setSketch, dispatch }: Props) {
  const { camera, size, controls, gl } = useThree();
  const face = sketch.face!;
  const shape = normalizeShape(sketch.shape!);
  const frame = faceFrame(board, face);
  const maxDepth = depthBehind(board, face);
  const uses = usesOf(project, sketch);
  const only = uses.cut ? 'cut' : uses.extruded.length ? 'extrude' : undefined;
  const amount = sketch.pull ?? startingPull(board, sketch, uses);
  // On a plane both ways pull out a new part (there is nothing to cut into).
  const twoWay = isPlane(board);
  const [dragging, setDragging] = useState(false);
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const step = unit === 'in' ? 25.4 / 16 : 1;

  // Keep the latest sketch for the window listeners during a drag.
  const latest = useRef(sketch);
  latest.current = sketch;

  useEffect(() => setText(amount ? formatForInput(Math.abs(amount), unit) : ''), [amount, unit]);

  const [fu, fv] = faceSize(board, face);
  const scale = Math.min(Math.max(Math.max(fu, fv) / 450, 0.6), 4);
  const [u0, v0, u1, v1] = shapeBounds(shape);
  const base = facePointWorld(board, face, (u0 + u1) / 2, (v0 + v1) / 2, 0);
  const n = frame.n;
  const tip: Vec3 = [base[0] + n[0] * amount, base[1] + n[1] * amount, base[2] + n[2] * amount];
  const turn = useMemo(() => new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), new Vector3(...n)), [n[0], n[1], n[2]]);

  // The preview solid: every copy swept along the normal by the amount.
  const preview = useMemo(() => {
    if (Math.abs(amount) < 0.01) return null;
    const out = amount > 0 || twoWay;
    const geoms = repeatShape(shape, sketch.repeat).map((c) => {
      const pts = sampleProfile(shapeToProfile(c));
      const s = new Shape();
      pts.forEach(([u, v], i) => (i === 0 ? s.moveTo(u, v) : s.lineTo(u, v)));
      return new ExtrudeGeometry(s, { depth: Math.abs(amount), bevelEnabled: false, curveSegments: 1 });
    });
    const dir = amount > 0 ? n : ([-n[0], -n[1], -n[2]] as Vec3);
    const lift = amount > 0 ? 0.3 : -0.3;
    const o = facePointWorld(board, face, 0, 0, lift);
    const m = new Matrix4().makeBasis(new Vector3(...frame.u), new Vector3(...frame.v), new Vector3(...dir));
    m.setPosition(o[0], o[1], o[2]);
    return { geoms, matrix: m, out };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amount, JSON.stringify(shape), JSON.stringify(sketch.repeat), board, face, twoWay]);
  useEffect(() => () => preview?.geoms.forEach((g) => g.dispose()), [preview]);

  const commit = (a: number) => {
    const r = pullResult(a, maxDepth, twoWay);
    if (!r) return;
    const ctx = { project, board, sketch: latest.current, dispatch, setSketch };
    if (r.kind === 'extrude') applyExtrude(ctx, r.distance);
    else applyCut(ctx, r.depth);
  };

  /** Tilt the camera if it looks straight down the normal, so the pull can be seen. */
  const tiltIfHeadOn = () => {
    const c = controls as unknown as OrbitControlsImpl | null;
    if (!c) return;
    const off = camera.position.clone().sub(c.target);
    const dist = off.length();
    const nv = new Vector3(...n);
    if (off.clone().normalize().dot(nv) < 0.97) return;
    const side = Math.abs(n[1]) > 0.5 ? new Vector3(0, 0, 0.75) : new Vector3(0, 0.75, 0);
    const dir = nv.add(side).normalize();
    camera.position.copy(c.target.clone().add(dir.multiplyScalar(dist)));
    c.update();
  };

  const startDrag = (clientX: number, clientY: number) => {
    tiltIfHeadOn();
    const a0 = amount;
    const x0 = clientX;
    const y0 = clientY;
    setDragging(true);
    const toPx = (p: Vector3) => {
      const v = p.clone().project(camera);
      return [((v.x + 1) / 2) * size.width, ((1 - v.y) / 2) * size.height] as const;
    };
    const onMove = (e: PointerEvent) => {
      const b = new Vector3(...base);
      const AX = 100;
      const [bx, by] = toPx(b);
      const [tx, ty] = toPx(b.clone().add(new Vector3(...n).multiplyScalar(AX)));
      const c = controls as unknown as OrbitControlsImpl | null;
      const dist = c ? camera.position.distanceTo(c.target) : 1000;
      const fov = ((camera as PerspectiveCamera).fov ?? 40) * (Math.PI / 180);
      const mmPerPx = (2 * dist * Math.tan(fov / 2)) / size.height;
      let a = a0 + screenPull(e.clientX - x0, e.clientY - y0, [tx - bx, ty - by], AX, mmPerPx);
      a = Math.round(a / step) * step;
      a = clampPull(a, maxDepth, only, twoWay);
      setSketch({ ...latest.current, pull: a });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setDragging(false);
      setTimeout(() => {
        input.current?.focus();
        input.current?.select();
      }, 0);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const r = pullResult(amount, maxDepth, twoWay);
  const label = !r
    ? twoWay
      ? 'Drag ↕ to extrude either way'
      : 'Drag ↕ to push or pull'
    : r.kind === 'extrude'
      ? r.distance < 0
        ? `↓ Extrude ${formatLength(-r.distance, unit)} (reversed)`
        : `↑ Extrude ${formatLength(r.distance, unit)}`
      : r.depth === null
        ? '↓ Cut all the way through'
        : `↓ Cut ${formatLength(r.depth, unit)} deep`;
  const color = !r ? '#2f6fd6' : r.kind === 'extrude' ? '#2e8b57' : '#c0392b';

  return (
    <group>
      {preview && (
        <group matrixAutoUpdate={false} matrix={preview.matrix}>
          {preview.geoms.map((g, i) => (
            <mesh key={i} geometry={g} raycast={() => null} renderOrder={5}>
              <meshBasicMaterial
                color={preview.out ? '#5aa06f' : '#d0453a'}
                transparent
                opacity={preview.out ? 0.45 : 0.4}
                side={DoubleSide}
                depthTest={preview.out}
                depthWrite={false}
              />
              <Edges color={preview.out ? '#2e7a4a' : '#a5291c'} />
            </mesh>
          ))}
        </group>
      )}
      <group position={tip} quaternion={turn} scale={scale} renderOrder={10}>
        <mesh
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            gl.domElement.style.cursor = 'grabbing';
            startDrag(e.nativeEvent.clientX, e.nativeEvent.clientY);
          }}
          onPointerOver={() => (gl.domElement.style.cursor = 'grab')}
          onPointerOut={() => (gl.domElement.style.cursor = '')}
        >
          <cylinderGeometry args={[11, 11, 72, 12]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
        <mesh raycast={() => null} renderOrder={10}>
          <cylinderGeometry args={[2.4, 2.4, 40, 12]} />
          <meshBasicMaterial color={color} depthTest={false} />
        </mesh>
        {[1, -1].map((s) => (
          <mesh key={s} position={[0, s * 26, 0]} rotation={[s > 0 ? 0 : Math.PI, 0, 0]} raycast={() => null} renderOrder={10}>
            <coneGeometry args={[7, 16, 16]} />
            <meshBasicMaterial color={color} depthTest={false} />
          </mesh>
        ))}
      </group>
      <Html position={tip} style={{ pointerEvents: 'none' }} zIndexRange={[20, 0]}>
        <div
          className="pull-tag"
          style={{ borderColor: color }}
          // Keep clicks on the label from reaching the sketch plane behind it.
          onPointerDown={(e) => e.stopPropagation()}
        >
          <span style={{ color }}>{label}</span>
          {!dragging && r && (
            <form
              className="pull-form"
              onSubmit={(e) => {
                e.preventDefault();
                const a = parsePull(text, unit, amount);
                if (a !== null) commit(clampPull(a, maxDepth, only, twoWay));
              }}
            >
              <input
                ref={input}
                aria-label="Push/pull length"
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setSketch({ ...latest.current, pull: undefined });
                }}
                title="Type a length and press Enter. Start with - to go the other way."
              />
              <button type="submit" className="primary small" title="Enter">
                {only ? 'Update' : r.kind === 'extrude' ? 'Extrude' : 'Cut'}
              </button>
            </form>
          )}
        </div>
      </Html>
    </group>
  );
}
