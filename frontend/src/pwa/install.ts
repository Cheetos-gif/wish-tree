import { isIos, isStandalone, onDisplayModeChange } from './device';
import { createStore } from './store';

/** Chrome's install event. Not in the DOM types yet. */
export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** What the install banner shows: the browser's prompt, iOS help, or nothing. */
export type InstallOffer = 'none' | 'prompt' | 'ios';

const DISMISSED_KEY = 'wishtree.installDismissed';
/** A dismissed banner stays away this long. */
const QUIET_DAYS = 30;

let deferred: BeforeInstallPromptEvent | null = null;
export const installOffer = createStore<InstallOffer>('none');

function dismissedRecently(now = Date.now()): boolean {
  try {
    const at = Number(localStorage.getItem(DISMISSED_KEY));
    return Number.isFinite(at) && at > 0 && now - at < QUIET_DAYS * 24 * 60 * 60 * 1000;
  } catch {
    return false;
  }
}

/**
 * The banner offers the browser's dialog only after the browser fired `beforeinstallprompt`,
 * which it does only when the app can be installed and is not installed yet. It shows nothing
 * inside the installed app, and the iOS steps only in Safari's tab.
 */
function refresh() {
  if (dismissedRecently() || isStandalone()) installOffer.set('none');
  else if (deferred) installOffer.set('prompt');
  else if (isIos()) installOffer.set('ios');
  else installOffer.set('none');
}

/**
 * Listens for the browser's install event. Call it before React mounts: Chrome may fire the
 * event early, and it fires once.
 */
export function captureInstallPrompt(win: Window = window) {
  win.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    refresh();
  });
  win.addEventListener('appinstalled', () => {
    deferred = null;
    refresh();
  });
  onDisplayModeChange(refresh, win);
  refresh();
}

/** Shows the browser's install dialog. The event can only be used once. */
export async function promptInstall(): Promise<void> {
  const e = deferred;
  if (!e) return;
  deferred = null;
  await e.prompt();
  const { outcome } = await e.userChoice;
  if (outcome === 'dismissed') dismissInstall();
  else refresh();
}

/** Hides the banner and remembers it for a while. */
export function dismissInstall(now = Date.now()) {
  try {
    localStorage.setItem(DISMISSED_KEY, String(now));
  } catch {
    // Private mode: the banner just comes back next visit.
  }
  installOffer.set('none');
}

/** For tests: forget the captured event. */
export function resetInstallForTests() {
  deferred = null;
  refresh();
}
