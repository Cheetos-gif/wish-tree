import { createStore } from './store';

/** True when a new version of the app is installed and waits for the page to reload. */
export const updateReady = createStore(false);

let waiting: ServiceWorker | null = null;
let reloadOnChange = false;

const HOUR = 60 * 60 * 1000;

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
