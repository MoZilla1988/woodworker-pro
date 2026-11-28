import { useEffect, useState } from 'react';
import { formatForInput, parseLength, type UnitSystem } from '../lib/units';

interface Props {
  label: string;
  valueMm: number;
  unit: UnitSystem;
  min?: number;
  /** Just the text box, for use in tables. */
  bare?: boolean;
  onCommit: (mm: number) => void;
}

/**
 * A text box for a length. Accepts fractions, feet and inches, or metric with
 * a unit ("3/4", "23 1/2", "1'6", "19mm"). Commits on Enter or when it loses focus.
 */
export function LengthInput({ label, valueMm, unit, min, bare, onCommit }: Props) {
  const [text, setText] = useState(formatForInput(valueMm, unit));
  const [error, setError] = useState(false);

  useEffect(() => {
    setText(formatForInput(valueMm, unit));
    setError(false);
  }, [valueMm, unit]);

  const commit = () => {
    const mm = parseLength(text, unit);
    if (mm === null || (min !== undefined && mm < min)) {
      setError(true);
      return;
    }
    setError(false);
    if (Math.abs(mm - valueMm) > 1e-6) onCommit(mm);
    else setText(formatForInput(valueMm, unit));
  };

  const input = (
    <input
      aria-label={label}
      className={bare && error ? 'input-error' : undefined}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          setText(formatForInput(valueMm, unit));
          setError(false);
        }
      }}
      title={'Examples: 3/4, 23 1/2, 1\'6, 19mm'}
    />
  );
  if (bare) return input;

  return (
    <label className={`field${error ? ' field-error' : ''}`}>
      <span>{label}</span>
      <div className="length-box">
        {input}
        <em>{unit === 'in' ? 'in' : 'mm'}</em>
      </div>
    </label>
  );
}
