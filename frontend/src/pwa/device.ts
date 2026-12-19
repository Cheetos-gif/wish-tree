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

/** Opened from the home screen (installed), not in a browser tab. */
export function isStandalone(
  win: Pick<Window, 'matchMedia'> | undefined = window,
  nav: NavigatorWithStandalone = navigator,
): boolean {
  if (nav.standalone === true) return true;
  try {
    return Boolean(win?.matchMedia?.('(display-mode: standalone)').matches);
  } catch {
    return false;
  }
}
