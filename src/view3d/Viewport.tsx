// The graphics area: the 3D view with its heads-up toolbar, the confirmation
// corner, and all mouse handling (select, rotate, pan, zoom, drag components).

import { usePinch } from '../ui/usePinch';
import { Html, Line } from '@react-three/drei';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import { pickAllFaces, SelectionFilter, SelectOtherBox, type OtherMenu } from './SelectTools';
import * as THREE from 'three';
import { cancelCommand, editFeature, exitSketch, okFeature, setDraft, viewBus } from '../app/actions';
import { assemblyBox, cancelMate, componentCollides, dragComponent, okMate } from '../app/assemblyActions';
import { commandMarks, handlePick } from '../app/picking';
import { cancelAppearance, okAppearance, startAppearance } from '../app/appearanceActions';
import { commitFrom, getState, samePath, sameSel, setState, toast, useApp, workPart, type DisplayMode, type Sel } from '../app/store';
import { getBuilt } from '../app/built';
import { poseApply } from '../lib/assembly';
import { findAssembly, findDoc, type Frame, type Project } from '../lib/doc';
import { STD_FRAMES, to3 } from '../lib/frames';
import { qFromAxisAngle, qMul, qNormalize, qRotate, type Quat, type Vec3 } from '../lib/quat';
import { formatLength } from '../lib/units';
import { weldFilter } from '../app/weldActions';
import { ClosedSketch, OriginMark, PartView, PlaneView } from './Model';
import { computeShown, pick, type Hit, type Shown } from './scene';
import { SketchLayer, type SketchHandlers } from './SketchLayer';
import { ViewApi, type StdView } from './viewApi';
import { cancelRoomEdit, okRoomEdit, openRoom, roomDrag, roomReport, setRoomCamera, toggleWalk, walkStart } from '../app/roomActions';
import { RoomLayer } from './RoomLayer';
import { roomSkip } from './roomView';

declare global {
  interface Window {
    __wwp?: { api: ViewApi | null; getState: typeof getState; setState: typeof setState; shown: () => Shown };
  }
}

function Rig({ onApi }: { onApi: (api: ViewApi) => void }) {
  const { gl, invalidate, size } = useThree();
  const set = useThree((s) => s.set);
  // The camera the canvas starts with is the parallel one; walking swaps in the view's own perspective camera.
  const first = useRef<THREE.OrthographicCamera | null>(null);
  const camera = useThree((s) => s.camera);
  if (!first.current && (camera as THREE.OrthographicCamera).isOrthographicCamera) first.current = camera as THREE.OrthographicCamera;
  const api = useMemo(() => {
    const a = new ViewApi(first.current!, gl.domElement);
    a.invalidate = invalidate;
    a.onCamera = (c) => set({ camera: c as THREE.OrthographicCamera });
    return a;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gl, invalidate]);
  const light = useRef<THREE.DirectionalLight>(null);
  useEffect(() => {
    onApi(api);
    api.apply();
  }, [api, onApi]);
  useEffect(() => {
    api.apply();
  }, [api, size.width, size.height]);
  useFrame(() => {
    // A headlight up and to the left of the camera, so faces are always lit.
    if (light.current) {
      const off = new THREE.Vector3(-0.5, 0.8, 1).applyQuaternion(api.quat);
      light.current.position.copy(api.focus).addScaledVector(off, 1000);
      light.current.target.position.copy(api.focus);
      light.current.target.updateMatrixWorld();
    }
  });
  return (
    <>
      <ambientLight intensity={1.5} />
      <directionalLight ref={light} intensity={1.6} />
    </>
  );
}

/** The arrow you drag to set an extrude's depth. */
function DepthHandle({ base, dir, depth, label, mmPerPx }: { base: Vec3; dir: Vec3; depth: number; label: string; mmPerPx: number }) {
  const tip: Vec3 = [base[0] + dir[0] * depth, base[1] + dir[1] * depth, base[2] + dir[2] * depth];
  const head = 16 * mmPerPx;
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(...dir));
  return (
    <group renderOrder={30}>
      <Line points={[base, tip]} color="#e07a00" lineWidth={3} depthTest={false} transparent />
      <mesh position={[tip[0] + dir[0] * head * 0.5, tip[1] + dir[1] * head * 0.5, tip[2] + dir[2] * head * 0.5]} quaternion={q}>
        <coneGeometry args={[head * 0.45, head, 16]} />
        <meshBasicMaterial color="#e07a00" depthTest={false} transparent />
      </mesh>
      <Html position={[tip[0] + dir[0] * head * 1.6, tip[1] + dir[1] * head * 1.6, tip[2] + dir[2] * head * 1.6]} center style={{ pointerEvents: 'none' }}>
        <div className="handle-label">{label}</div>
      </Html>
    </group>
  );
}

const DISPLAY_LABEL: Record<DisplayMode, string> = {
  shadedEdges: 'Shaded With Edges',
  shaded: 'Shaded',
  hiddenRemoved: 'Hidden Lines Removed',
  hiddenVisible: 'Hidden Lines Visible',
  wireframe: 'Wireframe',
};

const ORIENTS: [StdView, string][] = [
  ['front', 'Front'],
  ['back', 'Back'],
  ['left', 'Left'],
  ['right', 'Right'],
  ['top', 'Top'],
  ['bottom', 'Bottom'],
  ['iso', 'Isometric'],
  ['dimetric', 'Dimetric'],
  ['trimetric', 'Trimetric'],
];

function modelBox(project: Project, shown: Shown): { min: Vec3; max: Vec3 } | null {
  let min: Vec3 | null = null;
  let max: Vec3 | null = null;
  for (const sp of shown.parts) {
    const b = sp.built.bbox;
    if (!b) continue;
    for (const x of [b.min[0], b.max[0]])
      for (const y of [b.min[1], b.max[1]])
        for (const z of [b.min[2], b.max[2]]) {
          const w = poseApply(sp.pose, [x, y, z]);
          min = min ? [Math.min(min[0], w[0]), Math.min(min[1], w[1]), Math.min(min[2], w[2])] : w;
          max = max ? [Math.max(max[0], w[0]), Math.max(max[1], w[1]), Math.max(max[2], w[2])] : w;
        }
  }
  // Sketches count too, so a part that is only sketch lines so far (a weldment layout) can be zoomed to fit.
  for (const sk of shown.sketches)
    for (const pt of sk.placed.sketch.points) {
      const f = sk.placed.frame;
      const w = poseApply(sk.pose, [f.o[0] + f.x[0] * pt.x + f.y[0] * pt.y, f.o[1] + f.x[1] * pt.x + f.y[1] * pt.y, f.o[2] + f.x[2] * pt.x + f.y[2] * pt.y]);
      min = min ? [Math.min(min[0], w[0]), Math.min(min[1], w[1]), Math.min(min[2], w[2])] : w;
      max = max ? [Math.max(max[0], w[0]), Math.max(max[1], w[1]), Math.max(max[2], w[2])] : w;
    }
  void project;
  return min && max ? { min, max } : null;
}

export function Viewport() {
  const state = useApp((s) => s);
  const { project, active, sel, cmd, sketch, display, unit, kernel } = state;
  const [api, setApi] = useState<ViewApi | null>(null);
  const [hover, setHover] = useState<Sel | null>(null);
  const [menu, setMenu] = useState<'orient' | 'display' | 'show' | null>(null);
  const [other, setOther] = useState<OtherMenu | null>(null);
  const [, setTick] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const sketchHandlers = useRef<SketchHandlers | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shown = useMemo(() => computeShown(state), [project, active, sketch, cmd, state.showPlanes, state.showSketches, state.explodeT, state.context, sel, kernel]);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const doc = findDoc(project, active);
  const marks = useMemo(() => commandMarks(), [cmd, state.context, state.sel, project]); // eslint-disable-line react-hooks/exhaustive-deps
  const drag = useRef<
    | null
    | { mode: 'orbit' | 'pan' | 'click' | 'sketch' | 'handle'; x: number; y: number; moved: boolean; hit: Hit | null; button: number }
    | { mode: 'comp'; x: number; y: number; moved: boolean; hit: Hit; button: number; compId: string; pos: Vec3; quat: Quat; before: Project; centre: Vec3; rotate: boolean; good?: { pos: Vec3; quat: Quat }; ray: { o: Vec3; d: Vec3 } }
  >(null);
  // Room mode: the open assembly, when it is a room.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const room = useMemo(() => openRoom(state), [project, active, state.context]);
  const rayAt = (x: number, y: number): { o: Vec3; d: Vec3 } => {
    const r = api!.ray(x, y);
    return { o: [r.origin.x, r.origin.y, r.origin.z], d: [r.direction.x, r.direction.y, r.direction.z] };
  };

  // Walking around a room: swap between the parallel view and the eye-level one.
  useEffect(() => {
    if (!api) return;
    setRoomCamera({ capture: () => api.capture(), show: (sc) => api.show(sc) });
    return () => setRoomCamera(null);
  }, [api]);
  useEffect(() => {
    if (!api) return;
    if (state.walk && !api.walk) {
      const r = openRoom();
      if (r) {
        // Stand with your back to the wall the view was looking over, facing the same way, eyes a touch down.
        const f = new THREE.Vector3(0, 0, -1).applyQuaternion(api.quat);
        const flat = Math.hypot(f.x, f.z) > 1e-3 ? ([f.x, 0, f.z] as [number, number, number]) : null;
        api.enterWalk(walkStart(r, flat), flat ? { yaw: Math.atan2(-flat[0], -flat[2]), pitch: -0.14 } : undefined);
      }
      else setState({ walk: false });
    } else if (!state.walk && api.walk) api.exitWalk();
  }, [api, state.walk]);
  const eye = room?.info.eye;
  useEffect(() => {
    const r = openRoom();
    if (!api?.walk || !r) return;
    api.walk.pos.y = walkStart(r)[1];
    api.apply();
  }, [api, eye]);
  useEffect(() => {
    if (state.walk && state.sketch) setState({ walk: false });
  }, [state.walk, state.sketch]);
  // Keys for walking: arrows or W A S D to move, Q and E to turn.
  useEffect(() => {
    if (!api || !state.walk) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey || !api.walk) return;
      const k = e.key.toLowerCase();
      const stride = e.shiftKey ? 400 : 150;
      if (k === 'arrowup' || k === 'w') api.step(stride, 0);
      else if (k === 'arrowdown' || k === 's') api.step(-stride, 0);
      else if (k === 'a') api.step(0, -stride);
      else if (k === 'd') api.step(0, stride);
      else if (k === 'arrowleft' || k === 'q') api.orbit(18, 0);
      else if (k === 'arrowright' || k === 'e') api.orbit(-18, 0);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [api, state.walk]);

  useEffect(() => {
    window.__wwp = { api, getState, setState, shown: () => shownRef.current };
  }, [api]);

  // Redraw overlays that depend on the zoom (handles, origin).
  useEffect(() => {
    if (!api) return;
    api.onChange = () => setTick((n) => n + 1);
    return () => {
      api.onChange = null;
    };
  }, [api]);

  // Zoom to fit when a document is opened (or when the kernel has just built it).
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    if (!api || !active) return;
    const key = `${active}:${kernel}`;
    if (fitted.current === key) return;
    const box = modelBox(project, shown);
    if (box) {
      api.quat.copy(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(new THREE.Vector3(1, 1, 1), new THREE.Vector3(), new THREE.Vector3(0, 1, 0))));
      api.fit(box.min, box.max, false);
      fitted.current = key;
    } else if (kernel === 'ready') {
      api.target.set(0, 0, 0);
      api.zoom = 2.2;
      api.apply();
      fitted.current = key;
    }
  }, [api, active, kernel, shown, project]);

  useEffect(() => {
    if (!api) return;
    return viewBus.on((e) => {
      const sh = shownRef.current;
      // The standard views are parallel views: stop walking first.
      if (api.walk && e.t !== 'zoom' && e.t !== 'rotate') {
        api.exitWalk();
        setState({ walk: false });
      }
      if (e.t === 'orient') api.orient(e.which);
      else if (e.t === 'zoom') api.zoomAt(e.factor);
      else if (e.t === 'rotate') api.orbit(e.dx, e.dy);
      else if (e.t === 'fit') {
        const box = modelBox(getState().project, sh);
        if (box) api.fit(box.min, box.max);
      } else if (e.t === 'normalTo') {
        let frame: Frame | null = null;
        const s = getState();
        const plane = e.plane;
        if (plane) {
          if (plane.kind === 'std') frame = STD_FRAMES[plane.which];
          else if (plane.kind === 'plane') frame = sh.workBuilt?.planes[plane.featureId] ?? null;
          else frame = { o: plane.sig.p, n: plane.sig.n, x: [1, 0, 0], y: [0, 1, 0] };
          if (plane.kind === 'face') {
            // Same frame the sketch will get.
            const n = plane.sig.n;
            const up: Vec3 = Math.abs(n[1]) > 0.999 ? [0, 0, n[1] > 0 ? -1 : 1] : [0, 1, 0];
            frame = { o: plane.sig.p, n, x: [1, 0, 0], y: up };
          }
        } else if (s.sketch) frame = sh.sketches.find((k) => k.active)?.placed.frame ?? null;
        else {
          const g = s.sel.find((x) => x.k === 'geo');
          if (g && g.k === 'geo' && g.ref.t === 'face' && g.ref.sig.kind === 'plane') {
            const n = g.ref.sig.n;
            frame = { o: g.ref.sig.p, n, x: [1, 0, 0], y: Math.abs(n[1]) > 0.999 ? [0, 0, n[1] > 0 ? -1 : 1] : [0, 1, 0] };
          } else if (g && g.k === 'geo' && g.ref.t === 'plane' && g.ref.plane.kind === 'std') frame = STD_FRAMES[g.ref.plane.which];
        }
        if (frame) {
          const q = sh.workPose.quat;
          api.normalTo({ ...frame, n: qRotate(q, frame.n), y: qRotate(q, frame.y) });
        } else toast('Select a flat face or a plane first, then choose Normal To.');
      }
    });
  }, [api]);

  // ------------------------------------------------------------ depth handle

  const handle = useMemo(() => {
    if (cmd?.t !== 'feature' || cmd.draft.type !== 'extrude' || cmd.draft.end === 'throughAll') return null;
    const d = cmd.draft;
    const placed = shown.workBuilt?.sketches[d.sketchId];
    if (!placed) return null;
    const pts = placed.sketch.points.filter((p) => p.id !== 'origin' || placed.sketch.points.length === 1);
    if (!pts.length) return null;
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const sign = (d.op === 'cut' ? -1 : 1) * (d.flip ? -1 : 1);
    const local = to3(placed.frame, cx, cy);
    const base = poseApply(shown.workPose, local);
    const dir = qRotate(shown.workPose.quat, [placed.frame.n[0] * sign, placed.frame.n[1] * sign, placed.frame.n[2] * sign]);
    const depth = d.end === 'midplane' ? d.depth / 2 : d.depth;
    return { base, dir, depth, scale: d.end === 'midplane' ? 2 : 1 };
  }, [cmd, shown]);

  const handleTipPx = (): [number, number] | null => {
    if (!api || !handle) return null;
    const head = 16 * api.mmPerPx();
    const t = handle.depth + head * 0.5;
    const [x, y] = api.project([handle.base[0] + handle.dir[0] * t, handle.base[1] + handle.dir[1] * t, handle.base[2] + handle.dir[2] * t]);
    return [x, y];
  };

  /** Depth along the handle's axis nearest to the pointer's ray. */
  const depthFromPointer = (x: number, y: number): number | null => {
    if (!api || !handle) return null;
    const ray = api.ray(x, y);
    const d1 = new THREE.Vector3(...handle.dir);
    const d2 = ray.direction;
    const w = new THREE.Vector3(...handle.base).sub(ray.origin);
    const b = d1.dot(d2);
    const den = 1 - b * b;
    if (den < 1e-6) return null;
    return (b * w.dot(d2) - w.dot(d1)) / den;
  };

  // ------------------------------------------------------------ mouse

  const isAssembly = doc?.kind === 'assembly' && !state.context;

  const onPointerDown = (e: React.PointerEvent) => {
    if (!api) return;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    setMenu(null);
    setOther(null);
    const base = { x: e.clientX, y: e.clientY, moved: false, hit: null as Hit | null, button: e.button };
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      drag.current = { ...base, mode: e.shiftKey || e.ctrlKey || e.metaKey ? 'pan' : 'orbit' };
      return;
    }
    if (e.button === 2) {
      const hit = isAssembly && !sketch ? pick(api, shown, e.clientX, e.clientY, { solidsOnly: true }) : null;
      const comp = hit?.part ? findAssembly(project, active)?.components.find((c) => c.id === hit.part!.path[0]) : null;
      // Right-drag turns a component in an assembly (like SolidWorks); elsewhere it pans.
      if (hit && comp && !comp.fixed) {
        const b = assemblyBoxOf(comp.id);
        drag.current = { ...base, mode: 'comp', hit, compId: comp.id, pos: comp.pos, quat: comp.quat, before: project, centre: b, rotate: true, ray: rayAt(e.clientX, e.clientY) };
      } else drag.current = { ...base, mode: 'pan' };
      return;
    }
    if (e.button !== 0) return;
    if (sketch && sketchHandlers.current) {
      drag.current = { ...base, mode: sketchHandlers.current.down(e.nativeEvent) ? 'sketch' : 'orbit' };
      return;
    }
    const tip = handleTipPx();
    if (tip && Math.hypot(tip[0] - e.clientX, tip[1] - e.clientY) < 18) {
      drag.current = { ...base, mode: 'handle' };
      return;
    }
    const hit = pick(api, shown, e.clientX, e.clientY, { filter: state.cmd?.t === 'appearance' ? 'face' : (weldFilter(state.cmd) ?? state.filter) });
    if (isAssembly && hit?.part && (!cmd || cmd.t === 'move' || cmd.t === 'place' || cmd.t === 'clearance' || cmd.t === 'scenes')) {
      const comp = findAssembly(project, active)?.components.find((c) => c.id === hit.part!.path[0]);
      // The walls of a room are not something to drag about: a drag that starts on them turns the view.
      if (comp && comp.id !== room?.comp.id) {
        drag.current = { ...base, mode: 'comp', hit, compId: comp.id, pos: comp.pos, quat: comp.quat, before: project, centre: assemblyBoxOf(comp.id), rotate: cmd?.t === 'move' && cmd.rotate, ray: rayAt(e.clientX, e.clientY) };
        return;
      }
    }
    drag.current = { ...base, hit, mode: hit ? 'click' : 'orbit' };
  };

  /** Middle of a top-level component, in assembly space (what it turns about). */
  const assemblyBoxOf = (compId: string): Vec3 => {
    const parts = shown.parts.filter((p) => p.path[0] === compId);
    let n = 0;
    const c: Vec3 = [0, 0, 0];
    for (const p of parts) {
      const b = p.built.bbox;
      if (!b) continue;
      const m = poseApply(p.pose, [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2]);
      c[0] += m[0];
      c[1] += m[1];
      c[2] += m[2];
      n++;
    }
    return n ? [c[0] / n, c[1] / n, c[2] / n] : [0, 0, 0];
  };

  /** Turn the view about what is in the middle of the screen (else the middle of the model). */
  const anchorOrbit = () => {
    if (!api) return;
    const r = api.rect;
    const hit = pick(api, shown, r.left + r.width / 2, r.top + r.height / 2, { filter: 'face', solidsOnly: true });
    if (hit) return api.pivotAt(hit.at);
    const box = modelBox(getState().project, shown);
    if (box) api.pivotAt([(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]);
  };

  const hoverFrame = useRef<number | null>(null);
  const onPointerMove = (e: React.PointerEvent) => {
    if (!api) return;
    const d = drag.current;
    if (!d) {
      if (sketch && sketchHandlers.current) sketchHandlers.current.move(e.nativeEvent);
      const x = e.clientX;
      const y = e.clientY;
      if (hoverFrame.current === null)
        hoverFrame.current = requestAnimationFrame(() => {
          hoverFrame.current = null;
          const s = getState();
          // While sketching only show hover for the dimension tool (it can pick model edges).
          if (s.sketch && s.sketch.tool !== 'dimension') return setHover(null);
          const hit = pick(api, shownRef.current, x, y, { filter: s.sketch ? 'edge' : s.cmd?.t === 'appearance' ? 'face' : (weldFilter(s.cmd) ?? s.filter), solidsOnly: !!s.sketch });
          // The walls of a room are a backdrop: they only light up under the pointer when a command wants a pick from them.
          const rm = s.context ? null : openRoom(s);
          if (rm && hit?.part?.path[0] === rm.comp.id && (!s.cmd || s.cmd.t === 'place' || s.cmd.t === 'clearance' || s.cmd.t === 'scenes' || s.cmd.t === 'move')) return setHover(null);
          setHover((prev) => (hit ? (prev && sameSel(prev, hit.sel) ? prev : hit.sel) : null));
        });
      return;
    }
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (d.mode === 'sketch') {
      d.moved = true;
      sketchHandlers.current?.move(e.nativeEvent);
      return;
    }
    if (d.mode === 'handle') {
      d.moved = true;
      const t = depthFromPointer(e.clientX, e.clientY);
      if (t !== null && handle) {
        const step = unit === 'in' ? 25.4 / 16 : 1;
        const head = 16 * api.mmPerPx();
        const depth = Math.max(step, Math.round(((t - head * 0.5) * handle.scale) / step) * step);
        setDraft({ depth: Math.round(depth * 1e6) / 1e6 });
      }
      return;
    }
    if (d.mode === 'comp') {
      const asm = findAssembly(getState().project, active);
      const comp = asm?.components.find((c) => c.id === d.compId);
      if (!comp) return;
      if (comp.fixed) {
        if (!d.moved) toast('This component is fixed and cannot be moved. Right-click it in the tree and choose Float to free it.');
        d.moved = true;
        return;
      }
      d.moved = true;
      if (d.rotate) {
        // In a room furniture only turns about the upright, in steps of 5 degrees (hold Ctrl or Cmd for any angle).
        const yaw = qFromAxisAngle([0, 1, 0], room && !(e.ctrlKey || e.metaKey) ? Math.round((dx * 0.5) / 5) * 5 : dx * 0.5);
        const right = qRotate([api.quat.x, api.quat.y, api.quat.z, api.quat.w], [1, 0, 0]);
        const pitch = qFromAxisAngle(right, room ? 0 : dy * 0.5);
        const q = qNormalize(qMul(pitch, yaw));
        const rel: Vec3 = [d.pos[0] - d.centre[0], d.pos[1] - d.centre[1], d.pos[2] - d.centre[2]];
        const r = qRotate(q, rel);
        dragComponent(d.compId, [d.centre[0] + r[0], d.centre[1] + r[1], d.centre[2] + r[2]], qNormalize(qMul(q, d.quat)));
      } else {
        const far = api.walk ? Math.hypot(d.hit.at[0] - api.walk.pos.x, d.hit.at[1] - api.walk.pos.y, d.hit.at[2] - api.walk.pos.z) : 0;
        const k = api.mmPerPx(far || undefined);
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(api.quat);
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(api.quat);
        const move: Vec3 = [right.x * dx * k - up.x * dy * k, right.y * dx * k - up.y * dy * k, right.z * dx * k - up.z * dy * k];
        // In a room a piece slides on the floor and snaps to walls and its neighbours; Shift lifts it, Ctrl or Cmd turns snapping off.
        const inRoom = room ? roomDrag(d.compId, { pos: d.pos, quat: d.quat, grab: d.hit.at, ...d.ray }, rayAt(e.clientX, e.clientY), move, e.shiftKey, e.ctrlKey || e.metaKey, 12 * k) : null;
        dragComponent(d.compId, inRoom ?? [d.pos[0] + move[0], d.pos[1] + move[1], d.pos[2] + move[2]], d.quat);
      }
      // Move Component with Collision Detection: warn, or stop where the parts touch.
      const mv = getState().cmd;
      if (mv?.t === 'move' && mv.collision) {
        const now = findAssembly(getState().project, active)?.components.find((c) => c.id === d.compId);
        if (now && componentCollides(d.compId)) {
          if (mv.stop && d.good) dragComponent(d.compId, d.good.pos, d.good.quat);
          if (getState().toast !== 'Collision: the components touch here.') toast('Collision: the components touch here.');
        } else if (now) d.good = { pos: now.pos, quat: now.quat };
      }
      return;
    }
    if (d.mode === 'click') {
      // A drag that starts on the model still rotates the view.
      d.mode = 'orbit';
    }
    if (d.mode === 'orbit' && !d.moved) anchorOrbit();
    d.moved = true;
    if (d.mode === 'orbit') api.orbit(e.movementX, e.movementY);
    else if (d.mode === 'pan') api.pan(e.movementX, e.movementY);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!api || !d) return;
    if (d.mode === 'sketch') {
      sketchHandlers.current?.up(e.nativeEvent);
      return;
    }
    if (d.button === 2 && !d.moved && !sketch) {
      // Right-click without dragging: Select Other lists the faces under the pointer, front to back.
      const hits = pickAllFaces(api, shown, e.clientX, e.clientY);
      if (hits.length > 1) setOther({ x: e.clientX + 4, y: e.clientY + 4, hits });
      return;
    }
    if (d.mode === 'comp') {
      if (d.moved) {
        commitFrom(d.before);
        // In a room the piece you just moved is the one the snap buttons and the clearance check work on.
        if (room && d.compId) setState({ sel: [{ k: 'comp', path: [d.compId] }] });
        return;
      }
      if (d.button === 0) handlePick(d.hit.sel, e.shiftKey || e.ctrlKey || e.metaKey);
      return;
    }
    if (d.moved || d.mode === 'handle') return;
    if (d.button === 0) {
      if (sketch) return;
      handlePick(d.hit?.sel ?? null, e.shiftKey || e.ctrlKey || e.metaKey);
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    if (!api) return;
    const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    api.zoomAt(f, e.clientX, e.clientY);
  };

  usePinch(wrap, (f, x, y) => api?.zoomAt(f, x, y));

  const onDoubleClick = (e: React.MouseEvent) => {
    if (!api) return;
    if (sketch) {
      sketchHandlers.current?.dbl(e.nativeEvent);
      return;
    }
    // Walking: double-click a spot to go and stand there (or in front of it, when it is a wall or a piece).
    if (api.walk) {
      const to = pick(api, shown, e.clientX, e.clientY, { filter: 'face', solidsOnly: true });
      if (to) {
        const up = to.sel.k === 'geo' && to.sel.ref.t === 'face' && to.sel.ref.sig.kind === 'plane' && Math.abs(qRotate(to.part?.pose.quat ?? [0, 0, 0, 1], to.sel.ref.sig.n)[1]) > 0.9;
        const dx = to.at[0] - api.walk.pos.x;
        const dz = to.at[2] - api.walk.pos.z;
        const l = Math.hypot(dx, dz) || 1;
        const back = up ? 0 : Math.min(l, 900);
        api.walkTo(to.at[0] - (dx / l) * back, to.at[2] - (dz / l) * back);
      }
      return;
    }
    if (cmd) return;
    // Double-click a sketch to open it, like SolidWorks.
    const hit = pick(api, shown, e.clientX, e.clientY, {});
    if (hit?.sel.k === 'feature') editFeature(hit.sel.id);
  };

  // Keys that belong to the open sketch (Esc, Delete, Enter).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, select, textarea')) return;
      if (getState().sketch && sketchHandlers.current?.key(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const mmPerPx = api?.mmPerPx() ?? 1;
  const quat = api?.quat ?? new THREE.Quaternion();
  // Room cutaway: leave out the walls that stand between the camera and the room (not while walking inside it).
  const looking = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
  for (const sp of shown.parts) {
    if (!sp.part.room) continue;
    const cut = !!room && room.info.cutaway !== false && !state.walk && !sp.ghost;
    const inv: Quat = [-sp.pose.quat[0], -sp.pose.quat[1], -sp.pose.quat[2], sp.pose.quat[3]];
    sp.skip = cut ? roomSkip(sp.part, sp.built, qRotate(inv, [looking.x, looking.y, looking.z])) : null;
  }
  // Clearance check: pieces that run into something are lit up red.
  const clashing = room && (cmd?.t === 'clearance' || cmd?.t === 'place') ? new Set((roomReport(state)?.clashes ?? []).filter((c) => c.hard).flatMap((c) => [c.id, ...(c.other ? [c.other] : [])])) : null;
  const clip = useMemo(() => {
    if (!state.section) return undefined;
    const box = modelBox(project, shown);
    const z = box ? (box.min[2] + box.max[2]) / 2 : 0;
    return [new THREE.Plane(new THREE.Vector3(0, 0, -1), z)];
  }, [state.section, shown, project]);
  const selPlane = (ref: unknown) => sel.some((s) => s.k === 'geo' && s.ref.t === 'plane' && JSON.stringify(s.ref.plane) === JSON.stringify(ref));
  const hovPlane = (ref: unknown) => !!hover && hover.k === 'geo' && hover.ref.t === 'plane' && JSON.stringify(hover.ref.plane) === JSON.stringify(ref);
  const selComp = sel.flatMap((s) => (s.k === 'comp' ? [s.path] : []));
  // Solid bodies of the part being worked on: lit up when picked in the Solid Bodies folder, and (in a
  // multibody part) when the feature that made the board is picked in the tree.
  const bodyPart = workPart();
  const bodyBuilt = bodyPart ? getBuilt(bodyPart) : null;
  const bodyList = bodyBuilt?.bodies ?? [];
  const bodySel = [
    ...new Set(
      sel.flatMap((s) => {
        if (s.k === 'body') return s.index < bodyList.length ? [s.index] : [];
        if (s.k === 'feature' && bodyList.length > 1) return bodyList.flatMap((b, i) => (b.featureId === s.id ? [i] : []));
        return [];
      }),
    ),
  ];
  const bodyHover = state.bodyHover ?? null;
  const bodyLights = bodySel.length || bodyHover !== null ? { sel: bodySel, hover: bodyHover } : undefined;
  const activeSketch = shown.sketches.find((s) => s.active);
  const cursor = sketch && sketch.tool !== 'select' ? 'crosshair' : cmd?.t === 'sketchPlane' ? 'cell' : 'default';
  const confirm = sketch
    ? { ok: () => exitSketch(true), cancel: () => exitSketch(false), okTitle: 'Exit Sketch and keep it', cancelTitle: 'Discard the changes to this sketch', sketch: true }
    : cmd?.t === 'feature'
      ? { ok: okFeature, cancel: cancelCommand, okTitle: 'OK: build the feature', cancelTitle: 'Cancel', sketch: false }
      : cmd?.t === 'mate'
        ? { ok: () => okMate(cmd.picks.length < 2), cancel: cancelMate, okTitle: 'OK: add the mate', cancelTitle: 'Cancel', sketch: false }
        : cmd?.t === 'appearance'
          ? { ok: okAppearance, cancel: cancelAppearance, okTitle: 'OK: keep the appearance', cancelTitle: 'Cancel', sketch: false }
          : cmd?.t === 'roomWalls' || cmd?.t === 'opening'
            ? { ok: okRoomEdit, cancel: cancelRoomEdit, okTitle: 'OK: keep the change', cancelTitle: 'Cancel', sketch: false }
            : null;

  // Axis triad in the corner: where X, Y and Z point right now.
  const triad = (['x', 'y', 'z'] as const).map((a, i) => {
    const v = new THREE.Vector3(i === 0 ? 1 : 0, i === 1 ? 1 : 0, i === 2 ? 1 : 0).applyQuaternion(quat.clone().invert());
    return { a, x: v.x * 26, y: -v.y * 26, z: v.z, color: ['#d33', '#2a2', '#36c'][i] };
  });

  return (
    <div className="viewport" ref={wrap}>
      <div
        className="canvas-wrap"
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setHover(null)}
        onWheel={onWheel}
        onDoubleClick={onDoubleClick}
        onContextMenu={(e) => e.preventDefault()}
      >
        <Canvas orthographic frameloop="demand" dpr={[1, 2]} gl={{ antialias: true, preserveDrawingBuffer: true, localClippingEnabled: true }} camera={{ position: [0, 0, 1000], zoom: 2, near: 1, far: 60000 }}>
          <color attach="background" args={['#eef1f5']} />
          <Rig onApi={setApi} />
          {api && (
            <>
              {shown.parts.map((sp) => (
                <PartView
                  key={sp.key}
                  sp={sp}
                  display={display}
                  sel={sel}
                  hover={hover}
                  marks={marks}
                  mmPerPx={mmPerPx}
                  viewQuat={quat}
                  clip={clip}
                  bodies={sp.built === bodyBuilt ? bodyLights : undefined}
                  tint={selComp.some((p) => samePath(p, sp.path.slice(0, p.length))) ? '#9cc8ff' : clashing?.has(sp.path[0]) ? '#f2a3a3' : null}
                />
              ))}
              {room && !state.context && <RoomLayer room={room} state={state} shown={shown} />}
              {shown.planes.map((p) => (
                <PlaneView key={JSON.stringify(p.ref)} p={p} selected={selPlane(p.ref)} hover={hovPlane(p.ref)} />
              ))}
              {shown.sketches
                .filter((s) => !s.active)
                .map((s) => (
                  <ClosedSketch key={s.id} s={s} selected={sel.some((x) => x.k === 'feature' && x.id === s.id)} hover={!!hover && hover.k === 'feature' && hover.id === s.id} />
                ))}
              {activeSketch && <SketchLayer api={api} shown={shown} item={activeSketch} handlers={sketchHandlers} unit={unit} />}
              {(doc?.kind === 'part' || state.context) && !sketch && <OriginMark mmPerPx={mmPerPx} />}
              {handle && <DepthHandle base={handle.base} dir={handle.dir} depth={handle.depth} label={formatLength(handle.depth * handle.scale, unit)} mmPerPx={mmPerPx} />}
            </>
          )}
        </Canvas>
      </div>

      <div className="headsup" onPointerDown={(e) => e.stopPropagation()}>
        <button title="Zoom to Fit (F)" onClick={() => viewBus.emit({ t: 'fit' })}>
          ⤢
        </button>
        <button title="Zoom in" onClick={() => viewBus.emit({ t: 'zoom', factor: 1.25 })}>
          ＋
        </button>
        <button title="Zoom out" onClick={() => viewBus.emit({ t: 'zoom', factor: 0.8 })}>
          －
        </button>
        <div className="dropdown">
          <button title="View Orientation (Space)" className={menu === 'orient' ? 'active' : ''} onClick={() => setMenu(menu === 'orient' ? null : 'orient')}>
            ◈ View ▾
          </button>
          {menu === 'orient' && (
            <div className="menu">
              {ORIENTS.map(([v, label]) => (
                <button
                  key={v}
                  onClick={() => {
                    viewBus.emit({ t: 'orient', which: v });
                    setMenu(null);
                  }}
                >
                  {label}
                </button>
              ))}
              <button
                onClick={() => {
                  viewBus.emit({ t: 'normalTo' });
                  setMenu(null);
                }}
              >
                Normal To
              </button>
            </div>
          )}
        </div>
        <div className="dropdown">
          <button title="Display Style" className={menu === 'display' ? 'active' : ''} onClick={() => setMenu(menu === 'display' ? null : 'display')}>
            ◐ Display ▾
          </button>
          {menu === 'display' && (
            <div className="menu">
              {(Object.keys(DISPLAY_LABEL) as DisplayMode[]).map((m) => (
                <button
                  key={m}
                  className={display === m ? 'checked' : ''}
                  onClick={() => {
                    setState({ display: m });
                    setMenu(null);
                  }}
                >
                  {DISPLAY_LABEL[m]}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="dropdown">
          <button title="Hide / Show Items" className={menu === 'show' ? 'active' : ''} onClick={() => setMenu(menu === 'show' ? null : 'show')}>
            👁 Show ▾
          </button>
          {menu === 'show' && (
            <div className="menu">
              <button className={state.showPlanes ? 'checked' : ''} onClick={() => setState({ showPlanes: !state.showPlanes })}>
                Planes
              </button>
              <button className={state.showSketches ? 'checked' : ''} onClick={() => setState({ showSketches: !state.showSketches })}>
                Sketches
              </button>
            </div>
          )}
        </div>
        <SelectionFilter />
        <button title="Edit Appearance: put wood, paint, metal or drywall on faces, parts or the whole assembly" className={state.cmd?.t === 'appearance' ? 'active' : ''} onClick={startAppearance}>
          ◕ Appearance
        </button>
        <button title="Section View: cut the model in half to see inside" className={state.section ? 'active' : ''} onClick={() => setState({ section: !state.section })}>
          ◧ Section
        </button>
        {room && (
          <button title="Walk Around: stand in the room at eye level. Drag to look, scroll or use the arrow keys to move, double-click a spot to walk there" className={state.walk ? 'active' : ''} onClick={toggleWalk}>
            ⚑ {state.walk ? 'Stop Walking' : 'Walk'}
          </button>
        )}
      </div>

      {other && (
        <SelectOtherBox
          menu={other}
          onHover={setHover}
          onPick={(h, additive) => handlePick(h.sel, additive)}
          close={() => {
            setOther(null);
            setHover(null);
          }}
        />
      )}
      {confirm && (
        <div className="confirm-corner" onPointerDown={(e) => e.stopPropagation()}>
          <button className="ok" title={confirm.okTitle} aria-label={confirm.sketch ? 'Exit Sketch' : 'OK'} onClick={confirm.ok}>
            {confirm.sketch ? '↵✎' : '✓'}
          </button>
          <button className="no" title={confirm.cancelTitle} aria-label="Cancel" onClick={confirm.cancel}>
            ✕
          </button>
        </div>
      )}

      <svg className="triad" width="70" height="70" viewBox="-35 -35 70 70" aria-hidden>
        {[...triad]
          .sort((p, q) => p.z - q.z)
          .map((t) => (
            <g key={t.a}>
              <line x1="0" y1="0" x2={t.x} y2={t.y} stroke={t.color} strokeWidth="2.5" strokeLinecap="round" />
              <text x={t.x * 1.22} y={t.y * 1.22 + 3} fontSize="10" textAnchor="middle" fill={t.color}>
                {t.a.toUpperCase()}
              </text>
            </g>
          ))}
      </svg>

      {kernel !== 'ready' && <div className="kernel-note">{kernel === 'loading' ? 'Loading the geometry engine…' : 'The geometry engine could not load. Reload the page to try again.'}</div>}
      {!doc && kernel === 'ready' && <div className="kernel-note">Choose File &gt; New to start a part, an assembly or a drawing.</div>}
    </div>
  );
}

export { assemblyBox };
