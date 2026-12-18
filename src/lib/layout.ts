// The width of the manager panel on the left (FeatureManager design tree, PropertyManager).

export const MANAGER_DEFAULT = 268;
export const MANAGER_MIN = 200;

/** Keep the panel a usable width and always leave room for the graphics area. */
export function clampManagerWidth(width: number, windowWidth: number): number {
  const max = Math.max(MANAGER_MIN, Math.min(900, windowWidth - 320));
  if (!Number.isFinite(width)) return Math.min(MANAGER_DEFAULT, max);
  return Math.round(Math.max(MANAGER_MIN, Math.min(max, width)));
}
