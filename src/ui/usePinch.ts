// Keeps trackpad and mouse-wheel zooming inside the model.
//
// Without this, a two-finger pinch on a Mac trackpad (which the browser reports
// as Ctrl + wheel in Chrome, Edge and Firefox, and as "gesture" events in
// Safari) zooms the whole web page as well as, or instead of, the model.

import { useEffect, useRef, type RefObject } from 'react';

interface GestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

/**
 * `onPinch(factor, x, y)` is called for Safari pinches: factor > 1 means the
 * fingers moved apart (zoom in), about the screen point x, y.
 */
export function usePinch(ref: RefObject<Element | null>, onPinch: (factor: number, clientX: number, clientY: number) => void): void {
  const cb = useRef(onPinch);
  cb.current = onPinch;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let last = 1;
    // React listens for wheel passively, so the page scroll/zoom has to be stopped here.
    const wheel = (e: Event) => e.preventDefault();
    const start = (e: Event) => {
      e.preventDefault();
      last = 1;
    };
    const change = (e: Event) => {
      e.preventDefault();
      const g = e as GestureEvent;
      if (!(g.scale > 0)) return;
      cb.current(g.scale / last, g.clientX, g.clientY);
      last = g.scale;
    };
    const end = (e: Event) => e.preventDefault();
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('gesturestart', start);
    el.addEventListener('gesturechange', change);
    el.addEventListener('gestureend', end);
    return () => {
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('gesturestart', start);
      el.removeEventListener('gesturechange', change);
      el.removeEventListener('gestureend', end);
    };
  }, [ref]);
}
