import { describe, expect, it } from 'vitest';
import { formatExact, formatLength, parseLength } from './units';

const IN = 25.4;

describe('parseLength', () => {
  it.each([
    ['3/4', 0.75 * IN],
    ['23 1/2', 23.5 * IN],
    ['23-1/2', 23.5 * IN],
    ['23.5', 23.5 * IN],
    ['3/4"', 0.75 * IN],
    ['2in', 2 * IN],
    ["2'", 24 * IN],
    ['1\' 6"', 18 * IN],
    ["1'-6 3/8\"", 18.375 * IN],
    ['19mm', 19],
    ['1.9 cm', 19],
    ['0.6m', 600],
  ])('reads %s in inch mode', (text, mm) => {
    expect(parseLength(text, 'in')).toBeCloseTo(mm, 6);
  });

  it('treats plain numbers as mm in mm mode', () => {
    expect(parseLength('19', 'mm')).toBe(19);
    expect(parseLength('3/4"', 'mm')).toBeCloseTo(0.75 * IN);
    expect(parseLength('3/4', 'mm')).toBeCloseTo(0.75 * IN);
  });

  it('accepts a leading minus for positions', () => {
    expect(parseLength('-12', 'in')).toBeCloseTo(-12 * IN);
    expect(parseLength('-1 1/2"', 'in')).toBeCloseTo(-1.5 * IN);
    expect(parseLength('- 25mm', 'in')).toBe(-25);
    expect(parseLength('-4', 'mm')).toBe(-4);
  });

  it.each(['', 'abc', '3/0', '1/2/3', '-', '--2'])('rejects %j', (text) => {
    expect(parseLength(text, 'in')).toBeNull();
  });
});

describe('formatLength', () => {
  it('shows reduced fractions of an inch', () => {
    expect(formatLength(23.5 * IN, 'in')).toBe('23 1/2"');
    expect(formatLength(0.75 * IN, 'in')).toBe('3/4"');
    expect(formatLength((23 / 32) * IN, 'in')).toBe('23/32"');
    expect(formatLength(24 * IN, 'in')).toBe('24"');
    expect(formatLength(0, 'in')).toBe('0"');
  });

  it('marks a size that is not a clean fraction as rounded', () => {
    expect(formatLength(18, 'in')).toBe('~23/32"'); // 18 mm = 0.7087"
    expect(formatLength(19, 'in')).toBe('~3/4"');
    expect(formatLength(-18, 'in')).toBe('~-23/32"');
    expect(formatLength(19.05, 'in')).toBe('3/4"');
    // A hair off from the solver is not "rounded".
    expect(formatLength(19.05 + 1e-6, 'in')).toBe('3/4"');
  });

  it('shows a clean 64th as a 64th', () => {
    expect(formatLength((15 / 64) * IN, 'in')).toBe('15/64"');
    expect(formatLength((2 + 1 / 64) * IN, 'in')).toBe('2 1/64"');
  });

  it('shows mm to 0.01', () => {
    expect(formatLength(19.05, 'mm')).toBe('19.05 mm');
    expect(formatLength(600, 'mm')).toBe('600 mm');
    expect(formatLength(12.5, 'mm')).toBe('12.5 mm');
    expect(formatLength(0.79375, 'mm')).toBe('0.79 mm');
  });

  it('round-trips through parse', () => {
    for (const mm of [3.175, 19.05, 596.9, 1219.2]) {
      const text = formatLength(mm, 'in');
      expect(parseLength(text, 'in')).toBeCloseTo(mm, 1);
    }
  });
});

describe('formatExact (size boxes)', () => {
  it('never rounds the real size away', () => {
    expect(formatExact(19.05, 'mm')).toBe('19.05');
    expect(formatExact(18, 'mm')).toBe('18');
    expect(formatExact(19.05, 'in')).toBe('3/4');
    expect(formatExact(596.9, 'in')).toBe('23 1/2');
    expect(formatExact(20, 'in')).toBe('0.7874');
    expect(formatExact(-12.7, 'in')).toBe('-1/2');
  });

  it('reads back as the same size', () => {
    for (const mm of [19.05, 20, 18, 3.175, 1219.2, 0.4, 123.456]) {
      for (const unit of ['mm', 'in'] as const) expect(parseLength(formatExact(mm, unit), unit)).toBeCloseTo(mm, 2);
    }
  });
});
