// The true size of a board that does not sit square to X, Y and Z.
//
// A box along the part's axes is right for a square board, but a board drawn
// at an angle (a brace, a leaning back, a mitred rail) fills a much bigger
// box than the wood it is cut from. This finds the box that lies along the
// board's own faces instead. Pure: it works on the mesh numbers only.

import { cross, dot, len, normalize, scale, sub, type Vec3 } from './quat';

export interface BoardBox {
  /** Directions of the box's three sides, at right angles to each other. */
  axes: [Vec3, Vec3, Vec3];
  /** Size along each of them, mm. */
  size: [number, number, number];
}

interface FaceRange {
  sig: { kind: string; n: Vec3 };
  start: number;
  count: number;
}

const AXES: Vec3[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** Same direction or straight opposite. */
const along = (a: Vec3, b: Vec3): boolean => Math.abs(Math.abs(dot(a, b)) - 1) < 1e-6;

/**
 * The smallest box around some faces of a mesh that lies along the board's own flat faces.
 * Null when the faces give nothing better than the plain X, Y, Z box (a square board, or a
 * shape with no flat faces), so callers keep using that.
 */
export function boardBox(positions: ArrayLike<number>, indices: ArrayLike<number>, faces: FaceRange[]): BoardBox | null {
  // Every corner the faces use, once.
  const used = new Set<number>();
  // Flat faces grouped by which way they face (front and back of a board count together).
  const dirs: { n: Vec3; area: number }[] = [];
  for (const f of faces) {
    let area = 0;
    for (let i = f.start; i + 2 < f.start + f.count; i += 3) {
      const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];
      used.add(a).add(b).add(c);
      if (f.sig.kind !== 'plane') continue;
      const p = (k: number): Vec3 => [positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]];
      area += len(cross(sub(p(b), p(a)), sub(p(c), p(a)))) / 2;
    }
    if (f.sig.kind !== 'plane' || area <= 0 || len(f.sig.n) < 1e-9) continue;
    const n = normalize(f.sig.n);
    const hit = dirs.find((d) => along(d.n, n));
    if (hit) hit.area += area;
    else dirs.push({ n, area });
  }
  if (!used.size || !dirs.length) return null;
  const pts: Vec3[] = [...used].map((k) => [positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]]);
  const extent = (d: Vec3): number => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of pts) {
      const t = dot(p, d);
      if (t < lo) lo = t;
      if (t > hi) hi = t;
    }
    return hi - lo;
  };
  const plain = AXES.map(extent);
  const plainVolume = plain[0] * plain[1] * plain[2];

  // Try each flat direction as the board's thickness, widest faces first: a board's two big faces
  // set its thickness, but a short block can be the other way round, so the tightest box wins.
  let best: BoardBox | null = null;
  let bestVolume = plainVolume * (1 - 1e-6);
  for (const d of [...dirs].sort((a, b) => b.area - a.area).slice(0, 6)) {
    const n = d.n;
    // Ways the length could run: square to another flat face (the board's edges and ends), or along X, Y or Z.
    const cands: Vec3[] = [];
    for (const v of [...dirs.map((x) => x.n), ...AXES]) {
      const flat = sub(v, scale(n, dot(v, n)));
      if (len(flat) < 1e-6) continue;
      const u = normalize(flat);
      if (!cands.some((c) => along(c, u) || Math.abs(dot(c, u)) < 1e-6)) cands.push(u);
    }
    const t = extent(n);
    for (const u of cands) {
      const w = normalize(cross(n, u));
      const [eu, ew] = [extent(u), extent(w)];
      const volume = t * eu * ew;
      if (volume < bestVolume) {
        bestVolume = volume;
        best = { axes: [u, w, n], size: [eu, ew, t] };
      }
    }
  }
  return best;
}
