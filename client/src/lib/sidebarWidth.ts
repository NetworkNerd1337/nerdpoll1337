// The width of the sidebar (#231): dragged or typed, kept in this browser, and never more than half the window.

export const SIDEBAR_KEY = "nerdpoll.sidebarWidth";
export const SIDEBAR_DEFAULT = 264;
export const SIDEBAR_MIN = 200;
export const SIDEBAR_MAX = 560;
/** One press of an arrow key; with Shift, five of these. */
export const SIDEBAR_STEP = 16;
/** Below this the sidebar is a drawer over the page, with a width of its own. The stylesheet uses the same number. */
export const NARROW = "(max-width: 960px)";

export function sidebarBounds(windowWidth: number): { min: number; max: number } {
  return { min: SIDEBAR_MIN, max: Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.floor(windowWidth / 2))) };
}

export function clampSidebarWidth(width: number, windowWidth: number): number {
  const { min, max } = sidebarBounds(windowWidth);
  return Number.isFinite(width) ? Math.min(max, Math.max(min, Math.round(width))) : Math.min(max, SIDEBAR_DEFAULT);
}

/** What a key on the divider asks for, or null for a key it leaves alone. */
export function widthForKey(key: string, shift: boolean, width: number, windowWidth: number): number | null {
  const step = shift ? SIDEBAR_STEP * 5 : SIDEBAR_STEP;
  if (key === "ArrowLeft" || key === "ArrowDown") return clampSidebarWidth(width - step, windowWidth);
  if (key === "ArrowRight" || key === "ArrowUp") return clampSidebarWidth(width + step, windowWidth);
  if (key === "End") return sidebarBounds(windowWidth).max;
  if (key === "Home" || key === "Enter") return clampSidebarWidth(SIDEBAR_DEFAULT, windowWidth);
  return null;
}

/** The width this browser was left with, or the default. */
export function readSidebarWidth(): number {
  try {
    const stored = Number(localStorage.getItem(SIDEBAR_KEY));
    return stored >= SIDEBAR_MIN && stored <= SIDEBAR_MAX ? stored : SIDEBAR_DEFAULT;
  } catch {
    return SIDEBAR_DEFAULT;
  }
}

export function writeSidebarWidth(width: number): void {
  try {
    if (width === SIDEBAR_DEFAULT) localStorage.removeItem(SIDEBAR_KEY);
    else localStorage.setItem(SIDEBAR_KEY, String(width));
  } catch {
    // Storage can be blocked. The width still applies to this page.
  }
}
