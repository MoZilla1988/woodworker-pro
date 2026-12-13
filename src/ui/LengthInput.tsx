// A box for typing a length in the current units (accepts "3/4", "1' 2 1/2", "19mm" ...), or a plain number.

import { useEffect, useState } from 'react';
import { formatExact, parseLength, type UnitSystem } from '../lib/units';

interface Props {
  value: number;
  onChange: (v: number) => void;
  unit?: UnitSystem;
  /** 'length' parses with units; 'number' and 'angle' are plain numbers. */
  kind?: 'length' | 'number' | 'angle' | 'count';
  min?: number;
  label?: string;
  title?: string;
  autoFocus?: boolean;
  disabled?: boolean;
}

const show = (v: number, kind: Props['kind'], unit: UnitSystem) => (kind === 'length' ? formatExact(v, unit) : String(Math.round(v * 1000) / 1000));

export function NumInput({ value, onChange, unit = 'mm', kind = 'length', min, label, title, autoFocus, disabled }: Props) {
  const [text, setText] = useState(show(value, kind, unit));
  const [focus, setFocus] = useState(false);
  // Only what the user actually typed is applied: clicking into a box and out again must never change the size.
  const [edited, setEdited] = useState(false);
  useEffect(() => {
    if (!focus) setText(show(value, kind, unit));
  }, [value, unit, kind, focus]);
  const apply = (t: string) => {
    let v = kind === 'length' ? parseLength(t, unit) : Number(t.replace(/[°\s]/g, ''));
    if (v === null || !Number.isFinite(v)) return;
    if (kind === 'count') v = Math.round(v);
    if (min !== undefined && v < min) v = min;
    if (v !== value) onChange(v);
  };
  return (
    <label className="num" title={title}>
      {label && <span>{label}</span>}
      <input
        value={text}
        disabled={disabled}
        autoFocus={autoFocus}
        aria-label={label ?? title}
        onFocus={(e) => {
          setFocus(true);
          e.target.select();
        }}
        onChange={(e) => {
          setText(e.target.value);
          setEdited(true);
          // Whole numbers typed with the arrows or quickly apply as you type, for a live preview.
          apply(e.target.value);
        }}
        onBlur={() => {
          setFocus(false);
          if (edited) apply(text);
          setEdited(false);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (edited) apply(text);
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
      {kind === 'length' && <em>{unit}</em>}
      {kind === 'angle' && <em>deg</em>}
    </label>
  );
}
