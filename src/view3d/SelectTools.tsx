// The Selection Filter (pick only faces, edges or vertices) and Select Other
// (reach a face hidden behind the one under the pointer), as in SolidWorks.

import { useEffect, useState } from 'react';
import { getState, setState, useApp, type Sel } from '../app/store';
import { qRotate, sub, type Quat, type Vec3 } from '../lib/quat';
import { rayTriangle, type Hit, type Shown } from './scene';
import type { ViewApi } from './viewApi';

type Filter = 'face' | 'edge' | 'vertex';

const FILTERS: [Filter, string, string][] = [
  ['vertex', 'Filter Vertices', 'V'],
  ['edge', 'Filter Edges', 'E'],
  ['face', 'Filter Faces', 'X'],
];

/** Turn a filter on, or off if it is already on. */
export function toggleFilter(f: Filter | null): void {
  setState({ filter: f && getState().filter !== f ? f : null });
}

/** The Selection Filter button on the heads-up toolbar, with SolidWorks' shortcut keys (E, X, V and F6). */
export function SelectionFilter() {
  const filter = useApp((s) => s.filter);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
      const s = getState();
      const doc = s.project.docs.find((d) => d.id === s.active);
      if (!doc || doc.kind === 'drawing' || s.sketch) return;
      const key = e.key.toLowerCase();
      if (key === 'e') toggleFilter('edge');
      else if (key === 'x') toggleFilter('face');
      else if (key === 'v') toggleFilter('vertex');
      else if (e.key === 'F6') {
        e.preventDefault();
        toggleFilter(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const label = filter === 'face' ? 'Faces' : filter === 'edge' ? 'Edges' : filter === 'vertex' ? 'Vertices' : null;
  return (
    <div className="dropdown">
      <button title="Selection Filter: pick only faces, only edges or only vertices (keys X, E, V; F6 clears)" className={open || filter ? 'active' : ''} onClick={() => setOpen(!open)}>
        ⛛ {label ? `Filter: ${label}` : 'Filter'} ▾
      </button>
      {open && (
        <div className="menu">
          {FILTERS.map(([f, text, key]) => (
            <button
              key={f}
              className={filter === f ? 'checked' : ''}
              onClick={() => {
                toggleFilter(f);
                setOpen(false);
              }}
            >
              {text} ({key})
            </button>
          ))}
          <button
            onClick={() => {
              toggleFilter(null);
              setOpen(false);
            }}
          >
            Clear All Filters (F6)
          </button>
        </div>
      )}
    </div>
  );
}

const qInv = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];

/** Every face the pointer's ray passes through, nearest first. */
export function pickAllFaces(api: ViewApi, shown: Shown, x: number, y: number): Hit[] {
  const ray = api.ray(x, y);
  const o: Vec3 = [ray.origin.x, ray.origin.y, ray.origin.z];
  const d: Vec3 = [ray.direction.x, ray.direction.y, ray.direction.z];
  const out: Hit[] = [];
  for (const sp of shown.parts) {
    const b = sp.built;
    if (!b.bbox) continue;
    const inv = qInv(sp.pose.quat);
    const lo = qRotate(inv, sub(o, sp.pose.pos));
    const ld = qRotate(inv, d);
    const nearest = new Map<number, number>();
    for (let t = 0; t < b.indices.length; t += 3) {
      const hit = rayTriangle(lo, ld, b.positions, b.indices[t], b.indices[t + 1], b.indices[t + 2]);
      if (hit === null) continue;
      const fi = b.triFace[t / 3];
      if (hit < (nearest.get(fi) ?? Infinity)) nearest.set(fi, hit);
    }
    for (const [fi, depth] of nearest) {
      const at: Vec3 = [o[0] + d[0] * depth, o[1] + d[1] * depth, o[2] + d[2] * depth];
      out.push({ sel: { k: 'geo', path: sp.path, ref: { t: 'face', sig: b.faces[fi].sig }, at }, at, depth, part: sp });
    }
  }
  return out.sort((p, q) => p.depth - q.depth);
}

export interface OtherMenu {
  x: number;
  y: number;
  hits: Hit[];
}

/** The Select Other box: the faces under the pointer, front to back. Hover to see one light up, click to pick it. */
export function SelectOtherBox({ menu, onHover, onPick, close }: { menu: OtherMenu; onHover: (s: Sel | null) => void; onPick: (h: Hit, additive: boolean) => void; close: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);
  const several = new Set(menu.hits.map((h) => h.part?.key)).size > 1;
  return (
    <div className="context-menu select-other" style={{ left: menu.x, top: Math.min(menu.y, window.innerHeight - menu.hits.length * 28 - 60), position: 'fixed' }} onPointerDown={(e) => e.stopPropagation()} onPointerLeave={() => onHover(null)}>
      <div className="select-other-title">Select Other</div>
      {menu.hits.map((h, i) => (
        <button
          key={i}
          onPointerEnter={() => onHover(h.sel)}
          onClick={(e) => {
            onPick(h, e.shiftKey || e.ctrlKey || e.metaKey);
            close();
          }}
        >
          Face{several && h.part ? `@${h.part.part.name}` : ''} {i === 0 ? '(in front)' : `(behind, ${i})`}
        </button>
      ))}
    </div>
  );
}
