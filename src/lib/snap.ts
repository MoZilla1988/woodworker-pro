import type { Box } from './model';

/**
 * Snap a moving box to nearby faces of other boxes and to the floor (y = 0).
 * For each axis, the moving box's min or max face snaps onto any other box's
 * min or max face when it is within `tolerance` mm. Returns the new min corner.
 */
export function snapPosition(
  moving: Box,
  others: Box[],
  tolerance: number,
): [number, number, number] {
  const result: [number, number, number] = [...moving.min] as [number, number, number];
  for (let axis = 0; axis < 3; axis++) {
    const size = moving.max[axis] - moving.min[axis];
    const targets: number[] = [];
    if (axis === 1) targets.push(0);
    for (const o of others) {
      if (!overlapsOrNear(moving, o, axis, tolerance * 4)) continue;
      targets.push(o.min[axis], o.max[axis]);
    }
    let best = 0;
    let bestDist = tolerance;
    for (const t of targets) {
      for (const delta of [t - moving.min[axis], t - (moving.min[axis] + size)]) {
        if (Math.abs(delta) < bestDist) {
          bestDist = Math.abs(delta);
          best = delta;
        }
      }
    }
    result[axis] = moving.min[axis] + best;
  }
  return result;
}

/**
 * Only snap to boards that are close on the other two axes, so a part does not
 * jump to a face on the far side of the model.
 */
function overlapsOrNear(a: Box, b: Box, axis: number, margin: number): boolean {
  for (let i = 0; i < 3; i++) {
    if (i === axis) continue;
    if (a.max[i] < b.min[i] - margin || a.min[i] > b.max[i] + margin) return false;
  }
  return true;
}
