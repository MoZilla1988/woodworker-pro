import { describe, expect, it } from 'vitest';
import type { EdgeSig } from '../doc';
import { STD_FRAMES } from '../frames';
import type { Vec3 } from '../quat';
import { addLine, addRelation, emptySketch, offsetEntities } from './edit';
import { referenceOutline, referenceSnap, snapTargets, snapToModel, type ModelEdge } from './modelSnap';
import { loopPoints, polygonArea, sketchProfiles } from './profiles';
import { solveSketch } from './solver';

const line = (a: Vec3, b: Vec3): ModelEdge => ({ sig: { kind: 'line', a, b, m: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2] } as EdgeSig });

/** A 100 x 60 board, 18 thick, standing on the Front Plane: its front face and the edges going back. */
const edges: ModelEdge[] = [
  line([0, 0, 0], [100, 0, 0]),
  line([100, 0, 0], [100, 60, 0]),
  line([100, 60, 0], [0, 60, 0]),
  line([0, 60, 0], [0, 0, 0]),
  line([0, 0, 0], [0, 0, -18]),
  line([0, 0, -18], [100, 0, -18]),
  { sig: { kind: 'circle', a: [60, 30, 0], b: [60, 30, 0], m: [40, 30, 0] }, circle: { c: [50, 30, 0], n: [0, 0, 1], r: 10 } },
];
const frame = STD_FRAMES.front;
const sketch = () => emptySketch('s1', 'Sketch1', { kind: 'std', which: 'front' });

describe('snapping a sketch to the model', () => {
  const targets = snapTargets(frame, edges);

  it('offers the edges of the face once each', () => {
    // The back edge lands on top of the front one, and the edge going straight back is a dot: neither is offered.
    expect(targets.filter((t) => t.type === 'line')).toHaveLength(4);
    expect(targets.filter((t) => t.type === 'circle')).toHaveLength(1);
  });

  it('catches a corner, the middle of an edge, and the edge itself', () => {
    expect(snapToModel([98, 1.5], targets, 3, 2)).toMatchObject({ x: 100, y: 0 });
    expect(snapToModel([51, 1], targets, 3, 2)).toMatchObject({ x: 50, y: 0, at: 'mid' });
    expect(snapToModel([30, 59], targets, 3, 2)).toMatchObject({ x: 30, y: 60, at: 'on' });
    expect(snapToModel([50, 31], targets, 3, 2)).toMatchObject({ x: 50, y: 30, at: 'centre' });
    expect(snapToModel([50, 41], targets, 3, 2)).toMatchObject({ x: 50, y: 40, at: 'on' });
    expect(snapToModel([30, 20], targets, 3, 2)).toBeNull();
  });

  it('adds the caught edge to the sketch once, as a reference edge', () => {
    const corner = snapToModel([99, 1], targets, 3, 2)!;
    const first = referenceSnap(sketch(), corner);
    const ref = first.sk.entities.find((e) => e.id === first.entity)!;
    expect(ref.refOnly).toBe(true);
    expect(ref.ext).toEqual(corner.target.sig);
    const p = first.sk.points.find((q) => q.id === first.point)!;
    expect([p.x, p.y]).toEqual([100, 0]);
    const again = referenceSnap(first.sk, snapToModel([30, 0.5], targets, 3, 2)!);
    expect(again.sk.entities).toHaveLength(first.sk.entities.length);
    expect(again.entity).toBe(first.entity);
    expect(again.point).toBeUndefined();
  });

  it('keeps a line that ends on an edge on that edge', () => {
    const on = snapToModel([30, 59], targets, 3, 2)!;
    const r = referenceSnap(sketch(), on);
    let [sk, id] = addLine(r.sk, { x: 30, y: 20 }, { x: on.x, y: on.y }, { infer: false });
    const l = sk.entities.find((e) => e.id === id) as { b: string };
    sk = addRelation(sk, 'coincident', [l.b, r.entity]);
    // Drag the end away: it slides along the edge instead of leaving it.
    const res = solveSketch(sk, { drag: [{ id: l.b, x: 70, y: 40 }] });
    expect(res.ok).toBe(true);
    expect(res.points.find((q) => q.id === l.b)!.y).toBeCloseTo(60, 4);
  });

  it('offsets the outline of the face from its edges, as one closed shape', () => {
    // One edge was already caught while drawing; the rest of the outline comes in beside it.
    const first = referenceSnap(sketch(), snapToModel([30, 0.5], targets, 3, 2)!);
    const o = referenceOutline(first.sk, targets);
    expect(o.ids).toHaveLength(5);
    expect(o.made).toHaveLength(4);
    expect(o.ids).toContain(first.entity);
    const lines = o.sk.entities.filter((e) => e.type === 'line');
    const added = (next: typeof o.sk) => next.entities.filter((e) => !o.sk.entities.includes(e));
    // Select chain on one edge, clicked inside the face: the whole 100 x 60 outline comes in by 10, closed.
    const inside = offsetEntities(o.sk, [lines[0].id], 10, { chain: true, toward: [50, 30] });
    expect(added(inside)).toHaveLength(4);
    const prof = sketchProfiles(inside.points, added(inside));
    expect(prof.regions).toHaveLength(1);
    expect(Math.abs(polygonArea(loopPoints(prof.regions[0].outer)))).toBeCloseTo(80 * 40, 3);
    // Without Select chain only that edge is offset.
    expect(added(offsetEntities(o.sk, [lines[0].id], 10, { chain: false, toward: [50, 30] }))).toHaveLength(1);
  });
});

describe('curved edges', () => {
  // The same board with its top right corner rounded at 10.
  const k = 10 * Math.SQRT1_2;
  const round: ModelEdge[] = [
    line([0, 0, 0], [100, 0, 0]),
    line([100, 0, 0], [100, 50, 0]),
    // Given end to start, as the kernel may list it: the arc still runs the right way round.
    { sig: { kind: 'circle', a: [90, 60, 0], b: [100, 50, 0], m: [90 + k, 50 + k, 0] }, circle: { c: [90, 50, 0], n: [0, 0, 1], r: 10 } },
    line([90, 60, 0], [0, 60, 0]),
    line([0, 60, 0], [0, 0, 0]),
  ];
  const targets = snapTargets(frame, round);

  it('offers a rounded corner as an arc and catches its ends, middle, centre and the curve', () => {
    const arc = targets.find((t) => t.type === 'arc');
    expect(arc).toMatchObject({ a: [100, 50], b: [90, 60], r: 10 });
    expect(snapToModel([99, 51], targets, 3, 2)).toMatchObject({ x: 100, y: 50 });
    expect(snapToModel([91, 49], targets, 3, 2)).toMatchObject({ x: 90, y: 50, at: 'centre' });
    expect(snapToModel([90 + k + 0.5, 50 + k + 0.5], targets, 3, 2)).toMatchObject({ at: 'mid' });
    const on = snapToModel([99.5, 53.5], targets, 0.5, 2)!;
    expect(on.at).toBe('on');
    expect(Math.hypot(on.x - 90, on.y - 50)).toBeCloseTo(10, 9);
    // The rest of the circle is not there to be caught.
    expect(snapToModel([82, 44], targets, 1, 1)).toBeNull();
  });

  it('brings the whole outline in as one closed loop, arc included', () => {
    const { sk, ids } = referenceOutline(sketch(), targets);
    expect(ids).toHaveLength(5);
    expect(sk.entities.filter((e) => e.type === 'arc')).toHaveLength(1);
    const live = sk.entities.map((e) => ({ ...e, refOnly: false }));
    const prof = sketchProfiles(sk.points, live);
    expect(prof.regions).toHaveLength(1);
    expect(prof.open).toHaveLength(0);
    // 100 x 60 less the corner square plus the quarter disc.
    expect(Math.abs(polygonArea(loopPoints(prof.regions[0].outer)))).toBeCloseTo(6000 - 100 + (Math.PI * 100) / 4, 0);
  });
});
