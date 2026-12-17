import { describe, expect, it } from 'vitest';
import { clampManagerWidth, MANAGER_DEFAULT, MANAGER_MIN } from './layout';

describe('manager panel width', () => {
  it('stays between a usable minimum and what the window can spare', () => {
    expect(clampManagerWidth(420, 1400)).toBe(420);
    expect(clampManagerWidth(40, 1400)).toBe(MANAGER_MIN);
    expect(clampManagerWidth(5000, 1400)).toBe(900);
    expect(clampManagerWidth(700, 900)).toBe(580);
    expect(clampManagerWidth(Number.NaN, 1400)).toBe(MANAGER_DEFAULT);
    expect(clampManagerWidth(300, 300)).toBe(MANAGER_MIN);
  });
});
