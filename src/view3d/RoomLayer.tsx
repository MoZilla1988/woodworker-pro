// What Room mode draws on top of the model: door swings on the floor, the
// outlines of walls the cutaway has hidden, wall names while a door or window
// is being placed, and the clearance check's gaps and collisions.

import { Html, Line } from '@react-three/drei';
import { useMemo } from 'react';
import { roomReport, toWorld, type OpenRoom } from '../app/roomActions';
import type { AppState } from '../app/store';
import { poseApply } from '../lib/assembly';
import type { Vec3 } from '../lib/quat';
import { boxCorners, doorSwing, onWall, wallName, type P2 } from '../lib/room';
import { formatLength } from '../lib/units';
import { hiddenWallOutlines } from './roomView';
import type { Shown } from './scene';

export function RoomLayer({ room, state, shown }: { room: OpenRoom; state: AppState; shown: Shown }) {
  const { cmd, unit, project, sel, kernel } = state;
  const at = (p: P2, h = 0): Vec3 => toWorld(room, p[0], p[1], h);
  const lift = 3;
  const swings = useMemo(
    () =>
      room.model.openings.flatMap((o) => {
        const w = room.model.walls.find((x) => x.id === o.wall);
        const sw = w ? doorSwing(w, o, 16) : null;
        return sw ? [{ id: o.id, arc: sw.area.slice(1).map((p) => toWorld(room, p[0], p[1], lift)), leaf: [toWorld(room, sw.hinge[0], sw.hinge[1], lift), toWorld(room, sw.open[0], sw.open[1], lift)] }] : [];
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [room.model, room.pose],
  );
  const wallsShown = shown.parts.find((sp) => sp.path.length === 1 && sp.path[0] === room.comp.id);
  const ghostWalls = wallsShown ? hiddenWallOutlines(wallsShown.part, wallsShown.built, wallsShown.skip ?? null).map((l) => l.map((p) => poseApply(wallsShown.pose, [p[0], p[1] + lift, p[2]]))) : [];
  const showing = cmd?.t === 'clearance' || cmd?.t === 'place';
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const report = useMemo(() => (showing ? roomReport(state) : null), [showing, project, sel, kernel]);
  const editing = cmd?.t === 'opening' ? room.model.openings.find((o) => o.id === cmd.id) : null;
  const editWall = editing ? room.model.walls.find((w) => w.id === editing.wall) : null;
  const naming = cmd?.t === 'opening' || cmd?.t === 'roomWalls';
  const bad = new Set(report?.clashes.filter((c) => c.hard).flatMap((c) => [c.id, ...(c.other ? [c.other] : [])]) ?? []);
  const warned = new Set(report?.clashes.filter((c) => !c.hard).map((c) => c.id) ?? []);
  return (
    <group>
      {swings.map((s) => (
        <group key={s.id}>
          <Line points={s.arc} color="#7d8794" lineWidth={1.2} dashed dashSize={40} gapSize={30} />
          <Line points={s.leaf} color="#7d8794" lineWidth={1.6} />
        </group>
      ))}
      {ghostWalls.map((l, i) => (
        <Line key={i} points={l} color="#9aa3ad" lineWidth={1.2} />
      ))}
      {naming &&
        room.model.walls.map((w) => (
          <Html key={w.id} position={at(onWall(w, w.length / 2, 0), Math.min(room.model.height, 2200))} center zIndexRange={[4, 0]} style={{ pointerEvents: 'none' }}>
            <div className={`room-tag${editWall === w ? ' on' : ''}`}>{wallName(w)}</div>
          </Html>
        ))}
      {editing && editWall && (
        <Line
          points={[
            at(onWall(editWall, editing.at, editWall.hi + 2), editing.sill),
            at(onWall(editWall, editing.at + editing.width, editWall.hi + 2), editing.sill),
            at(onWall(editWall, editing.at + editing.width, editWall.hi + 2), editing.sill + editing.height),
            at(onWall(editWall, editing.at, editWall.hi + 2), editing.sill + editing.height),
            at(onWall(editWall, editing.at, editWall.hi + 2), editing.sill),
          ]}
          color="#39c26b"
          lineWidth={3}
          depthTest={false}
          transparent
          renderOrder={20}
        />
      )}
      {report?.boxes
        .filter((b) => bad.has(b.id) || warned.has(b.id))
        .map((b) => {
          const c = boxCorners(b);
          const color = bad.has(b.id) ? '#e02424' : '#e08a00';
          const ring = (h: number) => [...c, c[0]].map((p) => at(p, h));
          return (
            <group key={b.id}>
              <Line points={ring(b.y0 + 2)} color={color} lineWidth={3} depthTest={false} transparent renderOrder={21} />
              <Line points={ring(b.y1)} color={color} lineWidth={3} depthTest={false} transparent renderOrder={21} />
              {c.map((p, i) => (
                <Line key={i} points={[at(p, b.y0), at(p, b.y1)]} color={color} lineWidth={2} depthTest={false} transparent renderOrder={21} />
              ))}
            </group>
          );
        })}
      {report?.gaps.map((g, i) => {
        const a = toWorld(room, g.a[0], g.a[1], g.a[2]);
        const b = toWorld(room, g.b[0], g.b[1], g.b[2]);
        const mid: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
        const tight = g.gap < 0.5;
        return (
          <group key={i}>
            {!tight && <Line points={[a, b]} color="#1463d6" lineWidth={2} depthTest={false} transparent renderOrder={22} />}
            <Html position={tight ? a : mid} center zIndexRange={[5, 0]} style={{ pointerEvents: 'none' }}>
              <div className={`room-gap${tight ? ' tight' : ''}`} title={g.to.name}>
                {tight ? 'touching' : formatLength(g.gap, unit)}
              </div>
            </Html>
          </group>
        );
      })}
    </group>
  );
}
