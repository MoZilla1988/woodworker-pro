// Turns an appearance into what the 3D view draws with: a texture painted in
// the browser (no image files to download), a material, and for metals a
// studio room to reflect. All textures repeat seamlessly and have the grain
// running along U.

import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { appearanceDef, type Appearance, type TextureKind } from '../lib/appearance';

const SIZE = 512;

/** Repeatable random numbers, so a texture looks the same every time. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Smooth noise that wraps at the edges: a grid of random values, blended. */
function tileNoise(cellsX: number, cellsY: number, seed: number): (u: number, v: number) => number {
  const r = rng(seed);
  const g = Array.from({ length: cellsX * cellsY }, () => r());
  const at = (x: number, y: number) => g[(((y % cellsY) + cellsY) % cellsY) * cellsX + (((x % cellsX) + cellsX) % cellsX)];
  const ease = (t: number) => t * t * (3 - 2 * t);
  return (u, v) => {
    const x = u * cellsX;
    const y = v * cellsY;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = ease(x - x0);
    const fy = ease(y - y0);
    const a = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * fx;
    const b = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * fx;
    return a + (b - a) * fy;
  };
}

interface Wood {
  /** Growth rings across the tile. */
  rings: number;
  /** How much the rings wander (cathedral grain). */
  warp: number;
  /** Darkness of the ring lines, 0..1. */
  line: number;
  /** Strength of the fine pore streaks. */
  pores: number;
  /** Broad light and dark bands. */
  bands: number;
  seed: number;
}

const WOOD: Record<string, Wood> = {
  oak: { rings: 17, warp: 0.5, line: 0.2, pores: 0.16, bands: 0.07, seed: 11 },
  walnut: { rings: 13, warp: 0.75, line: 0.26, pores: 0.1, bands: 0.18, seed: 23 },
  fine: { rings: 20, warp: 0.35, line: 0.09, pores: 0.05, bands: 0.05, seed: 37 },
  pine: { rings: 10, warp: 0.45, line: 0.2, pores: 0.03, bands: 0.06, seed: 41 },
  // Paint hides the colour of the wood but the grain still shows faintly.
  paintedPly: { rings: 8, warp: 0.95, line: 0.05, pores: 0.045, bands: 0.015, seed: 53 },
  plywood: { rings: 8, warp: 0.95, line: 0.12, pores: 0.08, bands: 0.05, seed: 53 },
};

/** Brightness 0..1 of one pixel of a texture (1 = the appearance's full colour). */
function shader(kind: TextureKind): (u: number, v: number) => number {
  if (kind === 'brushed') {
    const a = tileNoise(2, 256, 5);
    const b = tileNoise(3, 97, 6);
    const c = tileNoise(1, 31, 7);
    return (u, v) => 0.8 + 0.12 * a(u, v) + 0.06 * b(u, v) + 0.04 * c(u, v);
  }
  if (kind === 'drywall') {
    const a = tileNoise(48, 48, 8);
    const b = tileNoise(140, 140, 9);
    const c = tileNoise(6, 6, 10);
    return (u, v) => 0.9 + 0.05 * a(u, v) + 0.035 * b(u, v) + 0.02 * c(u, v);
  }
  if (kind === 'granite' || kind === 'blackGranite') {
    // Crystals of a few sizes: fine speckle, mid-size grains and soft clouds.
    const fine = tileNoise(256, 256, 61);
    const fine2 = tileNoise(256, 256, 62);
    const grain = tileNoise(110, 110, 63);
    const cloud = tileNoise(9, 9, 64);
    if (kind === 'granite')
      return (u, v) => {
        const f = fine(u, v);
        const g = grain(u, v);
        if (f > 0.84 || g > 0.8) return 0.3 + 0.15 * fine2(u, v);
        if (f < 0.16) return 1;
        return 0.68 + 0.16 * g + 0.1 * cloud(u, v);
      };
    return (u, v) => {
      const f = fine(u, v);
      if (f > 0.93) return 0.75 + 0.25 * fine2(u, v);
      if (grain(u, v) > 0.83) return 0.34 + 0.1 * fine2(u, v);
      return 0.13 + 0.05 * cloud(u, v) + 0.04 * fine2(u, v);
    };
  }
  const w = WOOD[kind];
  const slow = tileNoise(2, 4, w.seed);
  const mid = tileNoise(5, 9, w.seed + 1);
  const pore = tileNoise(14, 220, w.seed + 2);
  const pore2 = tileNoise(40, 400, w.seed + 3);
  const band = tileNoise(1, 5, w.seed + 4);
  return (u, v) => {
    // Rings run along U; they wander a little so the grain is not ruler straight.
    const r = v * w.rings + w.warp * (slow(u, v) - 0.5) * 2 + 0.25 * (mid(u, v) - 0.5);
    const f = r - Math.floor(r);
    // Each ring darkens slowly then ends in a sharp late-wood line.
    const ring = Math.pow(f, 3.5);
    const p = pore(u, v) * 0.6 + pore2(u, v) * 0.4;
    return 1 - w.line * ring - w.pores * p * p - w.bands * band(u, v);
  };
}

const canvases = new Map<TextureKind, HTMLCanvasElement>();

function canvasFor(kind: TextureKind): HTMLCanvasElement {
  let c = canvases.get(kind);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = SIZE;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(SIZE, SIZE);
  const f = shader(kind);
  const wood = kind in WOOD && kind !== 'paintedPly';
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const v = Math.max(0, Math.min(1, f(x / SIZE, y / SIZE)));
      const i = (y * SIZE + x) * 4;
      // Dark grain in wood is warmer (browner), not just greyer.
      img.data[i] = 255 * v;
      img.data[i + 1] = 255 * (wood ? Math.pow(v, 1.12) : v);
      img.data[i + 2] = 255 * (wood ? Math.pow(v, 1.35) : v);
      img.data[i + 3] = 255;
    }
  ctx.putImageData(img, 0, 0);
  canvases.set(kind, c);
  return c;
}

const urls = new Map<TextureKind, string>();
/** The texture as a picture, for the swatches in the PropertyManager. */
export function textureUrl(kind: TextureKind): string {
  let u = urls.get(kind);
  if (!u) {
    u = canvasFor(kind).toDataURL('image/png');
    urls.set(kind, u);
  }
  return u;
}

const bases = new Map<TextureKind, THREE.CanvasTexture>();
function baseTexture(kind: TextureKind): THREE.CanvasTexture {
  let t = bases.get(kind);
  if (!t) {
    t = new THREE.CanvasTexture(canvasFor(kind));
    t.colorSpace = THREE.SRGBColorSpace;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    bases.set(kind, t);
  }
  return t;
}

const rooms = new WeakMap<THREE.WebGLRenderer, THREE.Texture>();
/** A soft studio room for metals to reflect. */
export function studioRoom(gl: THREE.WebGLRenderer): THREE.Texture {
  let t = rooms.get(gl);
  if (!t) {
    const pmrem = new THREE.PMREMGenerator(gl);
    t = pmrem.fromScene(new RoomEnvironment(), 0.02).texture;
    pmrem.dispose();
    rooms.set(gl, t);
  }
  return t;
}

/**
 * The view has no perspective, so a flat mirror would reflect one single
 * point of the room and look like flat paint. Reflect as if seen from an eye
 * a little way back instead, so reflections sweep across flat faces.
 */
function eyeReflections(mat: THREE.MeshStandardMaterial): void {
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying float vLiqEye;').replace('#include <project_vertex>', '#include <project_vertex>\nvLiqEye = 2.4 / projectionMatrix[1][1];');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vLiqEye;')
      .replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace('( isOrthographic ) ? vec3( 0, 0, 1 ) : normalize( vViewPosition )', '( isOrthographic ) ? normalize( vec3( vViewPosition.xy, vLiqEye ) ) : normalize( vViewPosition )'));
  };
  mat.customProgramCacheKey = () => 'liq-eye';
}

export interface MaterialOptions {
  clip?: THREE.Plane[];
  gl: THREE.WebGLRenderer;
}

/** The material for an appearance. The caller disposes it (and its texture copy) when done. */
export function makeMaterial(app: Appearance, o: MaterialOptions): THREE.MeshStandardMaterial {
  const def = appearanceDef(app.id);
  const mat = new THREE.MeshStandardMaterial({
    color: app.color ?? def.color,
    roughness: def.roughness,
    metalness: def.metalness,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    side: THREE.DoubleSide,
    clippingPlanes: o.clip ?? null,
  });
  if (def.texture) {
    const tex = baseTexture(def.texture).clone();
    const size = def.tile * Math.max(0.05, app.scale ?? 1);
    tex.repeat.set(1 / size, 1 / size);
    tex.rotation = ((app.angle ?? 0) * Math.PI) / 180;
    tex.needsUpdate = true;
    mat.map = tex;
    if (def.texture === 'drywall') {
      mat.bumpMap = tex;
      mat.bumpScale = 0.6;
    }
  }
  if (def.metalness > 0.5) {
    mat.envMap = studioRoom(o.gl);
    mat.envMapIntensity = 1.15;
    eyeReflections(mat);
  }
  return mat;
}

export function disposeMaterial(m: THREE.Material): void {
  const s = m as THREE.MeshStandardMaterial;
  s.map?.dispose();
  m.dispose();
}
