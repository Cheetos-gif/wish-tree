/**
 * The service worker's decisions, as plain functions so they can be tested in jsdom.
 * sw.ts wires them to the worker's events. Nothing here touches the network or caches.
 */

/** How the worker treats one request. */
export type FetchPlan =
  /** A file from this build (hashed, the same for every user): from the cache, else the network. */
  | 'asset'
  /** A page load: the network, else the cached app shell when offline. */
  | 'page'
  /** Everything else, the API and images included: the browser handles it, nothing is cached. */
  | 'pass';

/**
 * Only same-origin GETs are ever answered by the worker. API calls (another origin, or /api in
 * the offline stack), letter photos and presigned links are never cached, so nothing one user
 * saw can be shown to the next user of the same device.
 */
export function fetchPlan(
  req: { method: string; url: string; mode: string },
  origin: string,
  precache: readonly string[],
): FetchPlan {
  if (req.method !== 'GET') return 'pass';
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return 'pass';
  }
  if (url.origin !== origin) return 'pass';
  if (req.mode === 'navigate') return 'page';
  if (url.search === '' && precache.includes(url.pathname)) return 'asset';
  return 'pass';
}

/** Which built files the worker keeps: scripts and styles, so every route opens offline. */
export function precacheList(fileNames: readonly string[]): string[] {
  const files = fileNames
    .filter((f) => f.startsWith('assets/') && /\.(js|css)$/.test(f))
    .map((f) => `/${f}`)
    .sort();
  return ['/', ...files];
}

export interface PushMessage {
  title: string;
  body: string;
  /** A path on this site. */
  url: string;
  tag?: string;
}

const FALLBACK: PushMessage = { title: 'Wish Tree', body: '', url: '/' };

/**
 * A path on this site, or "/". A push message could in theory carry any text, so a click
 * never opens another site.
 */
export function safeAppPath(raw: unknown, origin: string): string {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//')) return '/';
  // Browsers drop tabs and newlines from a URL, so "/\t/evil.com" would leave the site.
  if ([...raw].some((c) => c <= ' ' || c === '\u007f' || c === '\\')) return '/';
  try {
    const u = new URL(raw, origin);
    if (u.origin !== origin) return '/';
    return u.pathname + u.search + u.hash;
  } catch {
    return '/';
  }
}

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

/**
 * Reads the backend's payload ({title, body, url, tag}). A browser must show a notification
 * for every push, so anything unreadable still becomes a plain "Wish Tree" one.
 */
export function parsePush(raw: string | null | undefined, origin: string): PushMessage {
  if (!raw) return FALLBACK;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return FALLBACK;
  }
  if (typeof data !== 'object' || data === null) return FALLBACK;
  const d = data as Record<string, unknown>;
  const title = text(d.title, 120) || FALLBACK.title;
  const tag = text(d.tag, 100);
  return {
    title,
    body: text(d.body, 300),
    url: safeAppPath(d.url, origin),
    ...(tag ? { tag } : {}),
  };
}
