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

/** Walking around a room: where the eye is and which way it looks. */
export interface Walk {
  pos: THREE.Vector3;
  /** Turn to the left from looking along -Z, radians. */
  yaw: number;
  /** Look up (+) or down (-), radians. */
  pitch: number;
}

export class ViewApi {
  /** The parallel (orthographic) camera of the ordinary view. */
  ortho: THREE.OrthographicCamera;
  /** The perspective camera used while walking around a room. */
  persp = new THREE.PerspectiveCamera(68, 1, 20, 200000);
  /** Set while walking: the view is then a perspective view from this spot. */
  walk: Walk | null = null;
  /** Told when the camera in use changes (parallel to perspective and back). */
  onCamera: ((c: THREE.Camera) => void) | null = null;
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
    this.ortho = camera;
    this.dom = dom;
  }

  /** The camera in use. */
  get camera(): THREE.OrthographicCamera | THREE.PerspectiveCamera {
    return this.walk ? this.persp : this.ortho;
  }

  /** The point the headlight aims at: what the view turns about, or where the walker stands. */
  get focus(): THREE.Vector3 {
    return this.walk ? this.walk.pos : this.target;
  }

  /** Start walking from a spot (the eye), looking the way the view was already facing unless told otherwise. */
  enterWalk(pos: Vec3, look?: { yaw: number; pitch: number }): void {
    this.stop();
    let yaw = look?.yaw;
    if (yaw === undefined) {
      const f = new THREE.Vector3(0, 0, -1).applyQuaternion(this.quat);
      yaw = Math.hypot(f.x, f.z) > 1e-3 ? Math.atan2(-f.x, -f.z) : 0;
    }
    if (!this.walk) this.saved = { quat: this.quat.clone(), target: this.target.clone(), zoom: this.zoom };
    this.walk = { pos: new THREE.Vector3(pos[0], pos[1], pos[2]), yaw, pitch: look?.pitch ?? 0 };
    this.onCamera?.(this.persp);
    this.apply();
  }

  /** Back to the parallel view, as it was before the walk. */
  exitWalk(): void {
    if (!this.walk) return;
    this.stop();
    this.walk = null;
    if (this.saved) {
      this.quat.copy(this.saved.quat);
      this.target.copy(this.saved.target);
      this.zoom = this.saved.zoom;
    }
    this.saved = null;
    const r = this.rect;
    this.ortho.left = -r.width / 2;
    this.ortho.right = r.width / 2;
    this.ortho.top = r.height / 2;
    this.ortho.bottom = -r.height / 2;
    this.onCamera?.(this.ortho);
    this.apply();
  }

  private saved: { quat: THREE.Quaternion; target: THREE.Vector3; zoom: number } | null = null;

  /** Walk: step forward and to the right (mm), staying at the same height. */
  step(forward: number, right: number): void {
    if (!this.walk) return;
    this.stop();
    const w = this.walk;
    w.pos.x += -Math.sin(w.yaw) * forward + Math.cos(w.yaw) * right;
    w.pos.z += -Math.cos(w.yaw) * forward - Math.sin(w.yaw) * right;
    this.apply();
  }

  /** Walk: glide to stand at a spot on the floor (keeping the eye height), facing the way you came. */
  walkTo(x: number, z: number): void {
    if (!this.walk) return;
    this.stop();
    const w = this.walk;
    const from = w.pos.clone();
    const to = new THREE.Vector3(x, w.pos.y, z);
    const start = performance.now();
    const ms = Math.min(900, 250 + from.distanceTo(to) / 6);
    const tick = () => {
      const t = Math.min(1, (performance.now() - start) / ms);
      const e = t * t * (3 - 2 * t);
      w.pos.copy(from).lerp(to, e);
      this.apply();
      this.anim = t < 1 && this.walk === w ? requestAnimationFrame(tick) : null;
    };
    tick();
  }

  apply(): void {
    if (this.walk) {
      const w = this.walk;
      this.quat.setFromEuler(new THREE.Euler(w.pitch, w.yaw, 0, 'YXZ'));
      const r = this.rect;
      this.persp.aspect = r.width / Math.max(1, r.height);
      this.persp.position.copy(w.pos);
      this.persp.quaternion.copy(this.quat);
      this.persp.updateProjectionMatrix();
      this.persp.updateMatrixWorld();
      this.invalidate();
      this.onChange?.();
      return;
    }
    const back = new THREE.Vector3(0, 0, 1).applyQuaternion(this.quat);
    this.ortho.quaternion.copy(this.quat);
    this.ortho.position.copy(this.target).addScaledVector(back, DIST);
    this.ortho.zoom = this.zoom;
    this.ortho.near = 1;
    this.ortho.far = DIST * 3;
    this.ortho.updateProjectionMatrix();
    this.ortho.updateMatrixWorld();
    this.invalidate();
    this.onChange?.();
  }

  get rect(): DOMRect {
    return this.dom.getBoundingClientRect();
  }

  /** Model mm per screen pixel. While walking this depends on how far away a thing is: `at` is that distance. */
  mmPerPx(at = 2500): number {
    if (this.walk) return (2 * Math.tan((this.persp.fov * Math.PI) / 360) * at) / Math.max(1, this.rect.height);
    return 1 / this.zoom;
  }

  /** The depth `project` gives for a point `t` along a `ray` (so what is in front of what can be compared). */
  depthAlongRay(t: number): number {
    return this.walk ? t : t + this.ortho.near;
  }

  /** The ray under a screen point: an origin far in front of the model and the view direction. */
  ray(clientX: number, clientY: number): THREE.Ray {
    const r = this.rect;
    const ndc = new THREE.Vector3(((clientX - r.left) / r.width) * 2 - 1, -(((clientY - r.top) / r.height) * 2 - 1), -1);
    if (this.walk) {
      // Perspective: every ray starts at the eye.
      const far = ndc.setZ(0.5).unproject(this.persp);
      return new THREE.Ray(this.persp.position.clone(), far.sub(this.persp.position).normalize());
    }
    const origin = ndc.unproject(this.camera);
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    return new THREE.Ray(origin, dir);
  }

  /** World point to screen pixels (client coordinates) and depth along the view (bigger = further). */
  project(p: THREE.Vector3 | Vec3): [number, number, number] {
    const v = Array.isArray(p) ? new THREE.Vector3(p[0], p[1], p[2]) : p.clone();
    const r = this.rect;
    const depth = v.clone().sub(this.camera.position).dot(new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion));
    if (this.walk) {
      // Behind the walker: nowhere on screen.
      if (depth < this.persp.near) return [-1e6, -1e6, Infinity];
      const dist = v.distanceTo(this.persp.position);
      v.project(this.persp);
      return [r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height, dist];
    }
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
    if (this.walk) return;
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.quat);
    const d = new THREE.Vector3(p[0], p[1], p[2]).sub(this.target).dot(fwd);
    if (!Number.isFinite(d) || Math.abs(d) < 1e-6) return;
    this.target.addScaledVector(fwd, d);
  }

  orbit(dxPx: number, dyPx: number): void {
    this.stop();
    if (this.walk) {
      // Looking around: the room follows the pointer, as if you had hold of it.
      this.walk.yaw += dxPx * 0.0045;
      this.walk.pitch = Math.max(-1.35, Math.min(1.35, this.walk.pitch + dyPx * 0.0045));
      this.apply();
      return;
    }
    const yaw = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -dxPx * 0.008);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
    const pitch = new THREE.Quaternion().setFromAxisAngle(right, -dyPx * 0.008);
    this.quat.premultiply(pitch).premultiply(yaw).normalize();
    this.apply();
  }

  pan(dxPx: number, dyPx: number): void {
    this.stop();
    if (this.walk) {
      this.step(dyPx * 6, -dxPx * 6);
      return;
    }
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.quat);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.quat);
    this.target.addScaledVector(right, -dxPx / this.zoom).addScaledVector(up, dyPx / this.zoom);
    this.apply();
  }

  /** Zoom keeping the point under the pointer where it is. */
  zoomAt(factor: number, clientX?: number, clientY?: number): void {
    this.stop();
    if (this.walk) {
      // Scrolling walks forward and back.
      this.step(Math.max(-1500, Math.min(1500, Math.log(factor) * 1800)), 0);
      return;
    }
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
    if (this.walk) return;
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
    this.ortho.left = -w / 2;
    this.ortho.right = w / 2;
    this.ortho.top = h / 2;
    this.ortho.bottom = -h / 2;
    this.apply();
  }

  /** The view as it is now, to save as a scene. */
  capture(): { walk: boolean; pos: Vec3; quat: [number, number, number, number]; zoom?: number } {
    const q: [number, number, number, number] = [this.quat.x, this.quat.y, this.quat.z, this.quat.w];
    if (this.walk) return { walk: true, pos: [this.walk.pos.x, this.walk.pos.y, this.walk.pos.z], quat: q };
    return { walk: false, pos: [this.target.x, this.target.y, this.target.z], quat: q, zoom: this.zoom };
  }

  /** Go to a saved scene. */
  show(sc: { walk: boolean; pos: Vec3; quat: [number, number, number, number]; zoom?: number }): void {
    const q = new THREE.Quaternion(sc.quat[0], sc.quat[1], sc.quat[2], sc.quat[3]);
    if (sc.walk) {
      const e = new THREE.Euler().setFromQuaternion(q, 'YXZ');
      this.enterWalk(sc.pos, { yaw: e.y, pitch: e.x });
      return;
    }
    if (this.walk) {
      this.saved = null;
      this.exitWalk();
    }
    this.animateTo(q, new THREE.Vector3(sc.pos[0], sc.pos[1], sc.pos[2]), sc.zoom);
  }
}
