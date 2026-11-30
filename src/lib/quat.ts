// Rotation maths with quaternions, kept tiny and free of Three.js so the
// model code stays pure and testable. A quaternion is [x, y, z, w].

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export const IDENTITY: Quat = [0, 0, 0, 1];

const DEG = Math.PI / 180;

export function qMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function qConj(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function qNormalize(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** Rotate a vector by a quaternion. */
export function qRotate(q: Quat, v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  // t = 2 * (q.xyz x v); v' = v + w t + q.xyz x t
  const tx = 2 * (y * v[2] - z * v[1]);
  const ty = 2 * (z * v[0] - x * v[2]);
  const tz = 2 * (x * v[1] - y * v[0]);
  return [v[0] + w * tx + (y * tz - z * ty), v[1] + w * ty + (z * tx - x * tz), v[2] + w * tz + (x * ty - y * tx)];
}

/** A turn of `degrees` about an axis (right-hand rule: positive is counter-clockwise looking down the axis). */
export function qFromAxisAngle(axis: Vec3, degrees: number): Quat {
  const l = Math.hypot(...axis) || 1;
  const h = (degrees * DEG) / 2;
  const s = Math.sin(h) / l;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(h)];
}

/** The world axis unit vector: 0 = x, 1 = y, 2 = z. */
export function axisVec(i: number): Vec3 {
  const v: Vec3 = [0, 0, 0];
  v[i] = 1;
  return v;
}

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const normalize = (a: Vec3): Vec3 => scale(a, 1 / (len(a) || 1));

/** The smallest rotation that turns unit vector `a` onto unit vector `b`. */
export function qFromUnitVectors(a: Vec3, b: Vec3): Quat {
  const d = dot(a, b);
  if (d < -1 + 1e-9) {
    // Opposite: half a turn about any axis square to a.
    const other = Math.abs(a[0]) < 0.9 ? axisVec(0) : axisVec(1);
    return [...normalize(cross(a, other)), 0] as Quat;
  }
  const c = cross(a, b);
  return qNormalize([c[0], c[1], c[2], 1 + d]);
}

/** Turn about `axis` that brings `a` as close as it can get to `b`, keeping `axis` fixed. */
export function qAboutAxisToward(axis: Vec3, a: Vec3, b: Vec3): Quat {
  const n = normalize(axis);
  const pa = sub(a, scale(n, dot(a, n)));
  const pb = sub(b, scale(n, dot(b, n)));
  if (len(pa) < 1e-6 || len(pb) < 1e-6) return IDENTITY;
  const angle = Math.atan2(dot(n, cross(pa, pb)), dot(pa, pb));
  return qFromAxisAngle(n, angle / DEG);
}

/** How far a quaternion turns, in degrees (0..180). */
export function qAngle(q: Quat): number {
  return (2 * Math.acos(Math.min(1, Math.abs(q[3])))) / DEG;
}

export function isIdentity(q: Quat | undefined, tol = 1e-9): boolean {
  return !q || qAngle(q) < tol;
}

// Values a quaternion's parts take for whole multiples of 90 degrees.
const NICE = [0, 0.5, Math.SQRT1_2, 1];

/**
 * Tidy a quaternion: unit length, w >= 0, and parts that are a hair off a
 * "nice" value (from turns of whole 90 degrees) snapped onto it so four
 * quarter turns land exactly back where they started.
 */
export function qClean(q: Quat): Quat {
  let r = qNormalize(q);
  if (r[3] < 0 || (r[3] === 0 && (r[0] < 0 || (r[0] === 0 && (r[1] < 0 || (r[1] === 0 && r[2] < 0)))))) r = [-r[0], -r[1], -r[2], -r[3]];
  return r.map((v) => {
    for (const n of NICE) if (Math.abs(Math.abs(v) - n) < 1e-9) return Math.sign(v) * n;
    return v;
  }) as Quat;
}

/**
 * Euler angles in degrees [x, y, z] for showing a rotation to people. They
 * apply about the world axes in the order Y (turn on the floor), then X,
 * then Z, which reads naturally for furniture. Rounded to 0.01 degrees.
 */
export function qToEuler(q: Quat): Vec3 {
  const [x, y, z, w] = q;
  // R = Rz * Rx * Ry; the parts of its matrix that are needed.
  const m11 = 1 - 2 * (y * y + z * z);
  const m12 = 2 * (x * y - z * w);
  const m21 = 2 * (x * y + z * w);
  const m22 = 1 - 2 * (x * x + z * z);
  const m31 = 2 * (x * z - y * w);
  const m32 = 2 * (y * z + x * w);
  const m33 = 1 - 2 * (x * x + y * y);
  const ex = Math.asin(Math.max(-1, Math.min(1, m32)));
  let ey: number;
  let ez: number;
  if (Math.abs(m32) < 0.9999999) {
    ey = Math.atan2(-m31, m33);
    ez = Math.atan2(-m12, m22);
  } else {
    ey = 0;
    ez = Math.atan2(m21, m11);
  }
  const r = (v: number) => {
    const d = Math.round((v / DEG) * 100) / 100;
    return Math.abs(d) < 0.005 ? 0 : d;
  };
  return [r(ex), r(ey), r(ez)];
}

/** Read an angle a person typed: "30", "-45", "22.5°", "90 deg". Null if it is not a number. */
export function parseAngle(text: string): number | null {
  const t = text.trim().replace(/°|deg(rees)?$/i, '').trim();
  if (!/^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}
