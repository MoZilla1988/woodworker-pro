// The bar between the manager panel and the graphics area: drag it to make the design tree wider or
// narrower, double-click it to put it back. The width is remembered on this computer.

import { useCallback, useEffect, useRef, useState } from 'react';
import { clampManagerWidth, MANAGER_DEFAULT } from '../lib/layout';

const KEY = 'woodworker-pro:managerWidth';

function saved(): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    if (v > 0) return clampManagerWidth(v, window.innerWidth);
  } catch {
    // no storage: use the usual width
  }
  return clampManagerWidth(MANAGER_DEFAULT, window.innerWidth);
}

export function useManagerWidth(): [number, (w: number) => void] {
  const [width, setWidth] = useState(saved);
  const set = useCallback((w: number) => {
    const next = clampManagerWidth(w, window.innerWidth);
    setWidth(next);
    try {
      localStorage.setItem(KEY, String(next));
    } catch {
      // not remembered, still works
    }
  }, []);
  // A smaller window may no longer have room for a wide panel.
  useEffect(() => {
    const fit = () => setWidth((w) => clampManagerWidth(w, window.innerWidth));
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  return [width, set];
}

export function ManagerSplitter({ width, onChange }: { width: number; onChange: (w: number) => void }) {
  const start = useRef<{ x: number; w: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  return (
    <div
      className={`splitter${dragging ? ' on' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the design tree panel"
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to make the design tree wider or narrower. Double-click to reset."
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, w: width };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (start.current) onChange(start.current.w + e.clientX - start.current.x);
      }}
      onPointerUp={(e) => {
        start.current = null;
        setDragging(false);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
      }}
      onPointerCancel={() => {
        start.current = null;
        setDragging(false);
      }}
      onDoubleClick={() => onChange(MANAGER_DEFAULT)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') onChange(width - 20);
        if (e.key === 'ArrowRight') onChange(width + 20);
      }}
    />
  );
}
