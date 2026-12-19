/** Facts about this browser that the install banner and the push settings both need. */

interface NavigatorWithStandalone {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
}

/** iPhone, iPad or iPod. iPadOS says it is a Mac, so touch support tells them apart. */
export function isIos(nav: NavigatorWithStandalone = navigator): boolean {
  if (/iPad|iPhone|iPod/.test(nav.userAgent)) return true;
  return nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1;
}

/**
 * The display modes of an installed app's own window. `standalone` is what the manifest asks
 * for. A desktop user can switch the window to `window-controls-overlay`, and a browser that
 * can't do `standalone` falls back to `minimal-ui`.
 */
const INSTALLED_MODES = ['standalone', 'window-controls-overlay', 'minimal-ui'] as const;

/** Opened from the home screen or as an installed app window, not in a browser tab. */
export function isStandalone(
  win: Pick<Window, 'matchMedia'> | undefined = window,
  nav: NavigatorWithStandalone = navigator,
): boolean {
  if (nav.standalone === true) return true;
  try {
    return INSTALLED_MODES.some((m) => Boolean(win?.matchMedia?.(`(display-mode: ${m})`).matches));
  } catch {
    return false;
  }
}

/**
 * Calls `listener` when the page moves between a browser tab and an installed app window,
 * for example when Chrome opens the tab in the app right after an install.
 */
export function onDisplayModeChange(
  listener: () => void,
  win: Pick<Window, 'matchMedia'> | undefined = window,
): () => void {
  const lists = INSTALLED_MODES.flatMap((m) => {
    try {
      const q = win?.matchMedia?.(`(display-mode: ${m})`);
      return q && typeof q.addEventListener === 'function' ? [q] : [];
    } catch {
      return [];
    }
  });
  lists.forEach((q) => q.addEventListener('change', listener));
  return () => lists.forEach((q) => q.removeEventListener('change', listener));
}
