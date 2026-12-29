// Draws solids, their edges, selection highlights, planes and closed sketches.

import { Html, Line } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { DisplayMode, Sel } from '../app/store';
import { samePath } from '../app/store';
import type { BuiltPart } from '../lib/build';
import { to3 } from '../lib/frames';
import type { Vec3 } from '../lib/quat';
import { appearanceKey, matchFaces, type Appearance } from '../lib/appearance';
import { disposeMaterial, makeMaterial } from './appearanceMaterials';
import { edgeIndex, faceIndex, sketchPolylines, type ShownPart, type ShownPlane, type ShownSketch } from './scene';
import type { Skip } from './roomView';

const geoCache = new WeakMap<BuiltPart, { mesh: THREE.BufferGeometry; edges: THREE.BufferGeometry }>();
const uvCache = new WeakMap<BuiltPart, Map<number, THREE.BufferAttribute>>();

/**
 * Texture coordinates in mm, laid flat onto each face (box mapping), with U
 * running along the grain axis wherever the face allows it.
 */
function grainUv(b: BuiltPart, axis: number): THREE.BufferAttribute {
  let per = uvCache.get(b);
  if (!per) uvCache.set(b, (per = new Map()));
  let uv = per.get(axis);
  if (uv) return uv;
  const n = b.positions.length / 3;
  const out = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const nx = Math.abs(b.normals[i * 3]);
    const ny = Math.abs(b.normals[i * 3 + 1]);
    const nz = Math.abs(b.normals[i * 3 + 2]);
    const k = nx >= ny && nx >= nz ? 0 : ny >= nz ? 1 : 2;
    const u = k === axis ? (k + 1) % 3 : axis;
    const v = 3 - k - u;
    out[i * 2] = b.positions[i * 3 + u];
    out[i * 2 + 1] = b.positions[i * 3 + v];
  }
  uv = new THREE.BufferAttribute(out, 2);
  per.set(axis, uv);
  return uv;
}

/** The part's mesh split into runs of faces that share an appearance. `looks[0]` is the part's own (null = plain colour). */
function texturedGeometry(b: BuiltPart, axis: number, faceLook: Map<number, number>, hidden?: Set<number>): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(b.normals, 3));
  g.setAttribute('uv', grainUv(b, axis));
  g.setIndex(new THREE.BufferAttribute(b.indices, 1));
  // Faces the room cutaway hides are left out altogether.
  const runs = b.faces.map((f, i) => ({ start: f.start, count: f.count, m: hidden?.has(i) ? -1 : (faceLook.get(i) ?? 0) })).sort((p, q) => p.start - q.start);
  let at = 0;
  let open: { start: number; count: number; m: number } | null = null;
  const push = (start: number, count: number, m: number) => {
    if (count <= 0) return;
    if (open && open.m === m && open.start + open.count === start) open.count += count;
    else {
      if (open) g.addGroup(open.start, open.count, open.m);
      open = { start, count, m };
    }
  };
  for (const r of runs) {
    if (r.start > at) push(at, r.start - at, 0);
    if (r.m >= 0) push(r.start, r.count, r.m);
    at = Math.max(at, r.start + r.count);
  }
  if (at < b.indices.length) push(at, b.indices.length - at, 0);
  if (open) g.addGroup((open as { start: number }).start, (open as { count: number }).count, (open as { m: number }).m);
  return g;
}

/** The shaded mesh of a part that has an appearance on it or on some of its faces. */
function TexturedMesh({ sp, clip }: { sp: ShownPart; clip?: THREE.Plane[] }) {
  const gl = useThree((s) => s.gl);
  const key = `${appearanceKey(sp.look)}/${sp.color}/${sp.faceLooks.map((f) => appearanceKey(f.app)).join(',')}/${sp.defaults ? 'room' : ''}/${sp.skip?.key ?? ''}`;
  const { geo, mats } = useMemo(() => {
    // A room's own floor and trim looks sit under whatever was painted on single faces.
    const byFace = new Map([...(sp.defaults ?? []), ...matchFaces(sp.built.faces, sp.faceLooks, sp.built.alive)]);
    const looks: (Appearance | undefined)[] = [sp.look];
    const keys = [appearanceKey(sp.look)];
    const faceLook = new Map<number, number>();
    for (const [face, app] of byFace) {
      const k = appearanceKey(app);
      let i = keys.indexOf(k);
      if (i < 0) {
        i = keys.length;
        keys.push(k);
        looks.push(app);
      }
      faceLook.set(face, i);
    }
    const mats = looks.map((a) =>
      a ? makeMaterial(a, { clip, gl }) : new THREE.MeshStandardMaterial({ color: sp.color, roughness: 0.75, metalness: 0.02, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1, side: THREE.DoubleSide, clippingPlanes: clip ?? null }),
    );
    return { geo: texturedGeometry(sp.built, sp.grainAxis, faceLook, sp.skip?.faces), mats };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sp.built, sp.grainAxis, key, clip, gl]);
  useEffect(
    () => () => {
      geo.dispose();
      mats.forEach(disposeMaterial);
    },
    [geo, mats],
  );
  return <mesh geometry={geo} material={mats} />;
}

function geometries(b: BuiltPart) {
  let g = geoCache.get(b);
  if (g) return g;
  const mesh = new THREE.BufferGeometry();
  mesh.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
  mesh.setAttribute('normal', new THREE.BufferAttribute(b.normals, 3));
  mesh.setIndex(new THREE.BufferAttribute(b.indices, 1));
  const seg: number[] = [];
  for (const e of b.edges)
    for (let i = 0; i + 5 < e.pts.length; i += 3) seg.push(e.pts[i], e.pts[i + 1], e.pts[i + 2], e.pts[i + 3], e.pts[i + 4], e.pts[i + 5]);
  const edges = new THREE.BufferGeometry();
  edges.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3));
  g = { mesh, edges };
  geoCache.set(b, g);
  return g;
}

const cutCache = new WeakMap<BuiltPart, { key: string; mesh: THREE.BufferGeometry; edges: THREE.BufferGeometry }>();

/** The mesh and edges of a room's walls without what the cutaway hides. */
function cutGeometries(b: BuiltPart, skip: Skip): { mesh: THREE.BufferGeometry; edges: THREE.BufferGeometry } {
  const hit = cutCache.get(b);
  if (hit && hit.key === skip.key) return hit;
  hit?.mesh.dispose();
  hit?.edges.dispose();
  const idx: number[] = [];
  b.faces.forEach((f, i) => {
    if (skip.faces.has(i)) return;
    for (let k = f.start; k < f.start + f.count; k++) idx.push(b.indices[k]);
  });
  const mesh = new THREE.BufferGeometry();
  mesh.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
  mesh.setAttribute('normal', new THREE.BufferAttribute(b.normals, 3));
  mesh.setIndex(idx);
  const seg: number[] = [];
  for (const e of b.edges) {
    if (skip.point(e.sig.m)) continue;
    for (let i = 0; i + 5 < e.pts.length; i += 3) seg.push(e.pts[i], e.pts[i + 1], e.pts[i + 2], e.pts[i + 3], e.pts[i + 4], e.pts[i + 5]);
  }
  const edges = new THREE.BufferGeometry();
  edges.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3));
  const out = { key: skip.key, mesh, edges };
  cutCache.set(b, out);
  return out;
}

function FaceOverlay({ built, index, color, opacity }: { built: BuiltPart; index: number; color: string; opacity: number }) {
  const geo = useMemo(() => {
    const f = built.faces[index];
    const g = new THREE.BufferGeometry();
    if (!f) return g;
    g.setAttribute('position', new THREE.BufferAttribute(built.positions, 3));
    g.setIndex(new THREE.BufferAttribute(built.indices.subarray(f.start, f.start + f.count), 1));
    return g;
  }, [built, index]);
  return (
    <mesh geometry={geo} renderOrder={5}>
      <meshBasicMaterial color={color} transparent opacity={opacity} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} side={THREE.DoubleSide} />
    </mesh>
  );
}

/** Lights up one solid body of a multibody part (all of its faces). */
function BodyOverlay({ built, index, color, opacity }: { built: BuiltPart; index: number; color: string; opacity: number }) {
  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const b = built.bodies?.[index];
    if (!b) return g;
    const idx: number[] = [];
    for (let f = b.firstFace; f < b.firstFace + b.faces; f++) {
      const face = built.faces[f];
      if (face) for (let i = face.start; i < face.start + face.count; i++) idx.push(built.indices[i]);
    }
    g.setAttribute('position', new THREE.BufferAttribute(built.positions, 3));
    g.setIndex(idx);
    return g;
  }, [built, index]);
  return (
    <mesh geometry={geo} renderOrder={5}>
      <meshBasicMaterial color={color} transparent opacity={opacity} polygonOffset polygonOffsetFactor={-2} polygonOffsetUnits={-2} side={THREE.DoubleSide} />
    </mesh>
  );
}

function EdgeOverlay({ built, index, color }: { built: BuiltPart; index: number; color: string }) {
  const e = built.edges[index];
  if (!e || e.pts.length < 6) return null;
  const pts: Vec3[] = [];
  for (let i = 0; i < e.pts.length; i += 3) pts.push([e.pts[i], e.pts[i + 1], e.pts[i + 2]]);
  return <Line points={pts} color={color} lineWidth={4} depthTest={false} transparent renderOrder={8} />;
}

interface PartProps {
  sp: ShownPart;
  display: DisplayMode;
  sel: Sel[];
  hover: Sel | null;
  /** Extra faces/edges to light up (the open command's selection boxes). */
  marks: Sel[];
  mmPerPx: number;
  viewQuat: THREE.Quaternion;
  /** Light up the whole part (hovered or selected component). */
  tint?: string | null;
  clip?: THREE.Plane[];
  /** Solid bodies to light up: the ones picked in the tree, and the one under the pointer there. */
  bodies?: { sel: number[]; hover: number | null };
}

export function PartView({ sp, display, sel, hover, marks, mmPerPx, viewQuat, tint, clip, bodies }: PartProps) {
  const g = sp.skip ? cutGeometries(sp.built, sp.skip) : geometries(sp.built);
  const shaded = display === 'shadedEdges' || display === 'shaded';
  const showMesh = display !== 'wireframe';
  const showEdges = display !== 'shaded';
  const mine = (s: Sel | null): s is Extract<Sel, { k: 'geo' }> => !!s && s.k === 'geo' && samePath(s.path, sp.path);
  const overlays: { s: Extract<Sel, { k: 'geo' }>; color: string; opacity: number; key: string }[] = [];
  sel.filter(mine).forEach((s, i) => overlays.push({ s, color: '#4aa3ff', opacity: 0.55, key: `s${i}` }));
  marks.filter(mine).forEach((s, i) => overlays.push({ s, color: '#39c26b', opacity: 0.6, key: `m${i}` }));
  if (mine(hover)) overlays.push({ s: hover, color: '#ff9d2e', opacity: 0.45, key: 'h' });
  const color = tint ?? sp.color;
  return (
    <group position={sp.pose.pos} quaternion={sp.pose.quat}>
      {showMesh &&
        (shaded && !tint && !sp.ghost && (sp.look || sp.faceLooks.length || sp.defaults) ? (
          <TexturedMesh sp={sp} clip={clip} />
        ) : shaded ? (
          <mesh geometry={g.mesh}>
            <meshStandardMaterial
              color={color}
              roughness={0.75}
              metalness={0.02}
              polygonOffset
              polygonOffsetFactor={1}
              polygonOffsetUnits={1}
              transparent={sp.ghost}
              opacity={sp.ghost ? 0.22 : 1}
              depthWrite={!sp.ghost}
              side={THREE.DoubleSide}
              clippingPlanes={clip}
            />
          </mesh>
        ) : (
          <mesh geometry={g.mesh}>
            <meshBasicMaterial color="#ffffff" polygonOffset polygonOffsetFactor={1} polygonOffsetUnits={1} side={THREE.DoubleSide} clippingPlanes={clip} />
          </mesh>
        ))}
      {display === 'hiddenVisible' && (
        <lineSegments geometry={g.edges} renderOrder={1}>
          <lineBasicMaterial color="#9aa0a6" depthTest={false} transparent opacity={0.7} clippingPlanes={clip} />
        </lineSegments>
      )}
      {showEdges && (
        <lineSegments geometry={g.edges} renderOrder={2}>
          <lineBasicMaterial color={sp.ghost ? '#9aa0a6' : '#1d1d1d'} clippingPlanes={clip} />
        </lineSegments>
      )}
      {bodies?.sel.map((i) => <BodyOverlay key={`b${i}`} built={sp.built} index={i} color="#4aa3ff" opacity={0.55} />)}
      {bodies && bodies.hover !== null && !bodies.sel.includes(bodies.hover) && <BodyOverlay built={sp.built} index={bodies.hover} color="#ff9d2e" opacity={0.45} />}
      {overlays.map(({ s, color: c, opacity, key }) => {
        if (s.ref.t === 'face') {
          const i = faceIndex(sp.built, s);
          return i >= 0 ? <FaceOverlay key={key} built={sp.built} index={i} color={c} opacity={opacity} /> : null;
        }
        if (s.ref.t === 'edge') {
          const i = edgeIndex(sp.built, s);
          return i >= 0 ? <EdgeOverlay key={key} built={sp.built} index={i} color={c} /> : null;
        }
        if (s.ref.t === 'vertex')
          return (
            <mesh key={key} position={s.ref.p} quaternion={viewQuat} renderOrder={9}>
              <circleGeometry args={[5 * mmPerPx, 16]} />
              <meshBasicMaterial color={c} depthTest={false} transparent />
            </mesh>
          );
        return null;
      })}
    </group>
  );
}

export function PlaneView({ p, selected, hover }: { p: ShownPlane; selected: boolean; hover: boolean }) {
  const s = p.size;
  const f = p.frame;
  const corners: Vec3[] = [to3(f, -s, -s), to3(f, s, -s), to3(f, s, s), to3(f, -s, s)];
  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(corners.flat(), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    return g;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s, f]);
  const color = selected ? '#2f6fd6' : hover ? '#ff9d2e' : '#6b7fd1';
  return (
    <group position={p.pose.pos} quaternion={p.pose.quat}>
      <mesh geometry={geo} renderOrder={3}>
        <meshBasicMaterial color={color} transparent opacity={selected || hover ? 0.22 : 0.08} side={THREE.DoubleSide} depthWrite={false} />
      </mesh>
      <Line points={[...corners, corners[0]]} color={color} lineWidth={selected || hover ? 2 : 1} />
      <Html position={to3(f, -s, s)} zIndexRange={[4, 0]} style={{ pointerEvents: 'none' }}>
        <div className="plane-label" style={{ color }}>
          {p.name}
        </div>
      </Html>
    </group>
  );
}

export function ClosedSketch({ s, selected, hover }: { s: ShownSketch; selected: boolean; hover: boolean }) {
  const lines = useMemo(() => sketchPolylines(s.placed), [s.placed]);
  const color = selected ? '#2f6fd6' : hover ? '#ff9d2e' : '#6e6e6e';
  return (
    <group position={s.pose.pos} quaternion={s.pose.quat}>
      {lines.map((l, i) => (l.length > 1 ? <Line key={i} points={l} color={color} lineWidth={selected || hover ? 2.5 : 1.5} depthTest={false} transparent renderOrder={6} /> : null))}
    </group>
  );
}

/** The model origin: red, green and blue arrows along X, Y and Z. */
export function OriginMark({ mmPerPx }: { mmPerPx: number }) {
  const l = 26 * mmPerPx;
  return (
    <group renderOrder={7}>
      <Line points={[[0, 0, 0], [l, 0, 0]]} color="#d33" lineWidth={2} depthTest={false} transparent />
      <Line points={[[0, 0, 0], [0, l, 0]]} color="#2a2" lineWidth={2} depthTest={false} transparent />
      <Line points={[[0, 0, 0], [0, 0, l]]} color="#36c" lineWidth={2} depthTest={false} transparent />
    </group>
  );
}
