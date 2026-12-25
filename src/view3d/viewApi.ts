// The camera: an orthographic (parallel) view like SolidWorks' default, with
// turntable rotate, pan, zoom to the pointer and animated standard views.

import * as THREE from 'three';
import type { Frame } from '../lib/doc';
import type { Vec3 } from '../lib/quat';

const DIST = 20000;

export type StdView = 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'iso' | 'dimetric' | 'trimetric';

/** Camera orientation for a view given its "looking from" direction and up vector. */
function lookQuat(from: THREE.Vector3, up: THREE.Vector3): THREE.Quaternion {
  const m = new THREE.Matrix4().lookAt(from, new THREE.Vector3(0, 0, 0), up);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

export const VIEW_QUATS: Record<StdView, THREE.Quaternion> = {
  front: lookQuat(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0)),
  back: lookQuat(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)),
  right: lookQuat(new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)),
  left: lookQuat(new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0)),
  top: lookQuat(new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, -1)),
  bottom: lookQuat(new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, 1)),
  iso: lookQuat(new THREE.Vector3(1, 1, 1), new THREE.Vector3(0, 1, 0)),
  dimetric: lookQuat(new THREE.Vector3(1, 0.55, 1.6), new THREE.Vector3(0, 1, 0)),
  trimetric: lookQuat(new THREE.Vector3(1.3, 0.7, 1.9), new THREE.Vector3(0, 1, 0)),
};

export class ViewApi {
  camera: THREE.OrthographicCamera;
  dom: HTMLElement;
  target = new THREE.Vector3(0, 0, 0);
  quat = VIEW_QUATS.iso.clone();
  /** Pixels per mm. */
  zoom = 2;
  invalidate: () => void = () => {};
  private anim: number | null = null;
  /** Called whenever the view moves (overlays that follow the model re-place themselves). */
  onChange: (() => void) | null = null;

  constructor(camera: THREE.OrthographicCamera, dom: HTMLElement) {
    this.camera = camera;
    this.dom = dom;
  }

  apply(): void {
    const back = new THREE.Vector3(0, 0, 1).applyQuaternion(this.quat);
    this.camera.quaternion.copy(this.quat);
    this.camera.position.copy(this.target).addScaledVector(back, DIST);
    this.camera.zoom = this.zoom;
    this.camera.near = 1;
    this.camera.far = DIST * 3;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    this.invalidate();
    this.onChange?.();
  }

  get rect(): DOMRect {
    return this.dom.getBoundingClientRect();
  }

  mmPerPx(): number {
    return 1 / this.zoom;
  }

  /** The ray under a screen point: an origin far in front of the model and the view direction. */
  ray(clientX: number, clientY: number): THREE.Ray {
    const r = this.rect;
    const ndc = new THREE.Vector3(((clientX - r.left) / r.width) * 2 - 1, -(((clientY - r.top) / r.height) * 2 - 1), -1);
    const origin = ndc.unproject(this.camera);
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    return new THREE.Ray(origin, dir);
  }

  /** World point to screen pixels (client coordinates) and depth along the view (bigger = further). */
  project(p: THREE.Vector3 | Vec3): [number, number, number] {
    const v = Array.isArray(p) ? new THREE.Vector3(p[0], p[1], p[2]) : p.clone();
    const r = this.rect;
    const depth = v.clone().sub(this.camera.position).dot(new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion));
    v.project(this.camera);
    return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height, depth];
  }

  /**
   * The same as `project`, for many points at one view: the canvas is measured once instead of once
   * per point (measuring makes the browser redo its layout, which adds up over every edge of a model
   * on every mouse move).
   */
  projector(): (p: Vec3) => [number, number, number] {
    const r = this.rect;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const cam = this.camera.position;
    const v = new THREE.Vector3();
    return (p) => {
      v.set(p[0], p[1], p[2]);
      const depth = (v.x - cam.x) * fwd.x + (v.y - cam.y) * fwd.y + (v.z - cam.z) * fwd.z;
      v.project(this.camera);
      return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height, depth];
    };
  }

  /** Where a screen point meets a plane, in the plane's own x, y. */
  onFrame(clientX: number, clientY: number, f: Frame): [number, number] | null {
    const ray = this.ray(clientX, clientY);
    const n = new THREE.Vector3(...f.n);
    const denom = ray.direction.dot(n);
    if (Math.abs(denom) < 1e-6) return null;
    const t = new THREE.Vector3(...f.o).sub(ray.origin).dot(n) / denom;
    const p = ray.origin.clone().addScaledVector(ray.direction, t).sub(new THREE.Vector3(...f.o));
    return [p.dot(new THREE.Vector3(...f.x)), p.dot(new THREE.Vector3(...f.y))];
  }

  private stop(): void {
    if (this.anim !== null) cancelAnimationFrame(this.anim);
    this.anim = null;
  }

  /**
   * Put the point the view turns about at the depth of `p` (straight in or out of the screen,
   * so the picture does not change). Without this the turning point drifts in front of or
   * behind the model as you pan and zoom, and rotating then swings the model sideways.
   */
  pivotAt(p: Vec3): void {
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.quat);
    const d = new THREE.Vector3(p[0], p[1], p[2]).sub(this.target).dot(fwd);
    if (!Number.isFinite(d) || Math.abs(d) < 1e-6) return;
    this.target.addScaledVector(fwd, d);
  }

  orbit(dxPx: number, dyPx: number): void {
    this.stop();
    const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -dxPx * 0.008);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
    const pitch = new THREE.Quaternion().setFromAxisAngle(right, -dyPx * 0.008);
    this.quat.premultiply(pitch).premultiply(yaw).normalize();
    this.apply();
  }

  pan(dxPx: number, dyPx: number): void {
    this.stop();
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.quat);
    this.target.addScaledVector(right, -dxPx / this.zoom).addScaledVector(up, dyPx / this.zoom);
    this.apply();
  }

  /** Zoom keeping the point under the pointer where it is. */
  zoomAt(factor: number, clientX?: number, clientY?: number): void {
    this.stop();
    const r = this.rect;
    const cx = clientX === undefined ? 0 : clientX - r.left - r.width / 2;
    const cy = clientY === undefined ? 0 : clientY - r.top - r.height / 2;
    const z2 = Math.max(0.01, Math.min(400, this.zoom * factor));
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.quat);
    const k = 1 / this.zoom - 1 / z2;
    this.target.addScaledVector(right, cx * k).addScaledVector(up, -cy * k);
    this.zoom = z2;
    this.apply();
  }

  /** Turn smoothly to a new orientation (and optionally a new target and zoom). */
  animateTo(quat: THREE.Quaternion, target?: THREE.Vector3, zoom?: number): void {
    this.stop();
    const q0 = this.quat.clone();
    const t0 = this.target.clone();
    const z0 = this.zoom;
    const start = performance.now();
    const step = () => {
      const t = Math.min(1, (performance.now() - start) / 280);
      const e = t * t * (3 - 2 * t);
      this.quat.copy(q0).slerp(quat, e);
      if (target) this.target.copy(t0).lerp(target, e);
      if (zoom) this.zoom = z0 + (zoom - z0) * e;
      this.apply();
      this.anim = t < 1 ? requestAnimationFrame(step) : null;
    };
    step();
  }

  orient(view: StdView): void {
    this.animateTo(VIEW_QUATS[view]);
  }

  /** Look straight at a plane (Normal To), keeping its x to the right and y up. */
  normalTo(f: Frame, flip = false): void {
    const n = new THREE.Vector3(...f.n).multiplyScalar(flip ? -1 : 1);
    const up = new THREE.Vector3(...f.y);
    this.animateTo(lookQuat(n, up));
  }

  /** Zoom to fit a box (Zoom to Fit, F). */
  fit(min: Vec3, max: Vec3, animate = true): void {
    const box = new THREE.Box3(new THREE.Vector3(...min), new THREE.Vector3(...max));
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    const r = Math.max(10, box.getSize(new THREE.Vector3()).length() / 2);
    const rect = this.rect;
    const zoom = (Math.min(rect.width, rect.height) / (2 * r)) * 0.85;
    if (animate) this.animateTo(this.quat.clone(), c, zoom);
    else {
      this.target.copy(c);
      this.zoom = zoom;
      this.apply();
    }
  }

  resize(w: number, h: number): void {
    this.camera.left = -w / 2;
    this.camera.right = w / 2;
    this.camera.top = h / 2;
    this.camera.bottom = -h / 2;
    this.apply();
  }
}
