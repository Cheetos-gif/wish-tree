import { createStore } from './store';

/** True when a new version of the app is installed and waits for the page to reload. */
export const updateReady = createStore(false);

let waiting: ServiceWorker | null = null;
let reloadOnChange = false;

const HOUR = 60 * 60 * 1000;
/** The longest the worker waits for the first screen before it registers anyway. */
const SETTLE_TIMEOUT_MS = 10_000;

/**
 * Calls `run` once, after the page has loaded, `busy` has turned false (the first screen's API
 * calls are done) and the browser is idle, or after SETTLE_TIMEOUT_MS at the latest. On a first
 * visit the new worker downloads every file of the app to work offline; started any earlier,
 * that competes with the first screen on a slow phone network.
 */
export function whenFirstScreenSettled(
  run: () => void,
  busy: { now: () => boolean; subscribe: (onChange: () => void) => () => void },
  win: Window = window,
) {
  let done = false;
  let unsubscribe: (() => void) | null = null;
  const finish = () => {
    if (done) return;
    done = true;
    unsubscribe?.();
    win.clearTimeout(timer);
    run();
  };
  const timer = win.setTimeout(finish, SETTLE_TIMEOUT_MS);
  const idle = (then: () => void) =>
    typeof win.requestIdleCallback === 'function'
      ? win.requestIdleCallback(then, { timeout: 2000 })
      : win.setTimeout(then, 0);
  // Wait for an idle moment with no API call running; a call that starts meanwhile (the app
  // rendered its first screen) means waiting again.
  const check = () => {
    if (done || busy.now()) return;
    idle(() => {
      if (!busy.now()) finish();
    });
  };
  const afterLoad = () => {
    unsubscribe = busy.subscribe(check);
    check();
  };
  if (win.document.readyState === 'complete') afterLoad();
  else win.addEventListener('load', afterLoad, { once: true });
}

/**
 * Registers /sw.js. A new worker waits (it doesn't take over a running page) and the update
 * banner offers a reload; applyUpdate() then lets it take over and reloads once.
 */
export function registerServiceWorker(
  sw: ServiceWorkerContainer | undefined = navigator.serviceWorker,
) {
  if (!sw) return;
  const offer = (w: ServiceWorker | null) => {
    // With no controller this is the first install, not an update: nothing to offer.
    if (!w || !sw.controller) return;
    waiting = w;
    updateReady.set(true);
  };
  sw.addEventListener('controllerchange', () => {
    if (!reloadOnChange) return;
    reloadOnChange = false;
    window.location.reload();
  });
  sw.register('/sw.js', { scope: '/' }).then(
    (reg) => {
      offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => {
          if (w.state === 'installed') offer(w);
        });
      });
      // People keep the app open for days on a phone; look for a new version now and then.
      setInterval(() => void reg.update().catch(() => undefined), HOUR);
    },
    () => undefined,
  );
}

/** Lets the waiting worker take over; the page reloads when it has. */
export function applyUpdate() {
  if (!waiting) return;
  reloadOnChange = true;
  waiting.postMessage({ type: 'SKIP_WAITING' });
}
