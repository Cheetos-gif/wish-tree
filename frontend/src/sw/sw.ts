/// <reference lib="webworker" />
/**
 * The service worker, served as /sw.js. vite.sw.ts bundles it into one classic script and
 * fills in the build's file list.
 *
 * What it does:
 * - Keeps this build's scripts and styles and the app shell, so the app opens offline. Nothing
 *   per user is ever cached: no API answers, no letter photos, no presigned links (rules.ts).
 * - Shows Web Push notifications and opens the right page when one is clicked.
 * - Waits to take over until the page asks (the "new version" banner), so a running page never
 *   mixes old and new files.
 */
import { fetchPlan, parsePush, safeAppPath } from './rules';

declare const self: ServiceWorkerGlobalScope;
/** Paths to keep for offline use. Empty in the dev server, where nothing is cached. */
declare const __SW_PRECACHE__: string[];
/** Changes with every build that changes a file, so old caches are dropped. */
declare const __SW_VERSION__: string;

const PREFIX = 'wish-tree-';
const CACHE = `${PREFIX}${__SW_VERSION__}`;
const PRECACHE = __SW_PRECACHE__;
const ORIGIN = self.location.origin;
const ICON = '/icons/icon-192.png';

self.addEventListener('install', (event) => {
  if (PRECACHE.length === 0) return;
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => n.startsWith(PREFIX) && n !== CACHE).map((n) => caches.delete(n)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const data: unknown = event.data;
  if (
    typeof data === 'object' &&
    data !== null &&
    (data as { type?: unknown }).type === 'SKIP_WAITING'
  )
    void self.skipWaiting();
});

if (PRECACHE.length > 0) {
  self.addEventListener('fetch', (event) => {
    const req = event.request;
    switch (fetchPlan(req, ORIGIN, PRECACHE)) {
      case 'asset':
        event.respondWith(
          caches.open(CACHE).then(async (c) => (await c.match(req.url)) ?? fetch(req)),
        );
        return;
      case 'page':
        event.respondWith(
          fetch(req).catch(async () => {
            const shell = await caches.open(CACHE).then((c) => c.match('/'));
            return shell ?? Response.error();
          }),
        );
        return;
      default:
        return;
    }
  });
}

self.addEventListener('push', (event) => {
  const msg = parsePush(event.data?.text(), ORIGIN);
  event.waitUntil(
    self.registration.showNotification(msg.title, {
      body: msg.body,
      icon: ICON,
      badge: ICON,
      data: { url: msg.url },
      ...(msg.tag ? { tag: msg.tag } : {}),
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data: unknown = event.notification.data;
  const path = safeAppPath(
    typeof data === 'object' && data !== null ? (data as { url?: unknown }).url : '/',
    ORIGIN,
  );
  const target = new URL(path, ORIGIN).href;
  event.waitUntil(
    (async () => {
      // Reuse an open tab of the app when there is one.
      const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const win = wins.find((w) => new URL(w.url).origin === ORIGIN);
      if (win) {
        const focused = await win.focus();
        if (focused.url === target) return;
        // navigate() only works on a tab this worker controls.
        const moved = await focused.navigate(target).catch(() => null);
        if (moved) return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});

export {};
