import { config } from '../config';

const httpsUrl = (raw: string | undefined | null): URL | null => {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' ? u : null;
  } catch {
    return null;
  }
};

/** The private letters bucket of the offline stack. Its objects are only reached presigned. */
const LOCAL_LETTERS_PATH = '/wish-tree-local-letters/letters/';

/**
 * Offline dev server only: an http URL on exactly `origin` under `prefix`, with no user info,
 * no dot segments (raw or encoded) and no backslashes. Never a general http or localhost rule.
 */
function localUrl(raw: string | undefined | null, origin: string, prefix: string): URL | null {
  if (!raw || !origin) return null;
  let u: URL;
  let base: URL;
  try {
    u = new URL(raw);
    base = new URL(origin);
  } catch {
    return null;
  }
  const path = raw.slice(u.origin.length).split(/[?#]/)[0] ?? '';
  if (
    u.protocol !== 'http:' ||
    u.origin !== base.origin ||
    u.username ||
    u.password ||
    /\.\.|%2e|%2f|%5c|\\/i.test(path) ||
    !u.pathname.startsWith(prefix) ||
    u.pathname.length === prefix.length
  ) {
    return null;
  }
  return u;
}

/**
 * Only images from our own CDN (the redacted bucket) are shown. Anything else, including
 * a URL that merely starts with the CDN host, is dropped.
 */
export function cdnImageUrl(raw: string | undefined | null, cdnUrl = config.cdnUrl): string | null {
  if (__LOCAL_DEV__) {
    // The local /cdn route on the configured web origin (served through the Vite proxy).
    return localUrl(raw, __LOCAL_WEB_ORIGIN__, '/cdn/')?.href ?? null;
  }
  const u = httpsUrl(raw);
  const cdn = httpsUrl(cdnUrl);
  if (!u || !cdn || u.origin !== cdn.origin) return null;
  return u.href;
}

/** The original letter is a presigned S3 URL. Only accept an https S3 host. */
export function letterImageUrl(raw: string | undefined | null): string | null {
  if (__LOCAL_DEV__) {
    // A presigned GET on the local S3 address, for the private letters bucket only.
    const u = localUrl(raw, __LOCAL_S3_PUBLIC_ENDPOINT__, LOCAL_LETTERS_PATH);
    return u && u.searchParams.has('X-Amz-Signature') ? u.href : null;
  }
  const u = httpsUrl(raw);
  if (!u || !/^[a-z0-9.-]+\.s3[.-]([a-z0-9-]+\.)?amazonaws\.com$/.test(u.hostname)) return null;
  return u.href;
}

/**
 * Where to go after sign-in: a path on this site, and nothing else. Browsers drop a tab,
 * newline or carriage return from a URL, so "/\t/evil.com" is read as "//evil.com" and leaves
 * the site. So a control character is refused, and the value is then resolved the way the
 * browser will resolve it: the result must stay on this origin and must not be "//host".
 * Returns that resolved path, query and fragment.
 */
export function safeNextPath(raw: string | null | undefined): string | null {
  if (!raw || !raw.startsWith('/')) return null;
  if ([...raw].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return null;
  const here = window.location.origin;
  let resolved: URL;
  try {
    resolved = new URL(raw, here);
  } catch {
    return null;
  }
  const path = resolved.pathname + resolved.search + resolved.hash;
  return resolved.origin === here && !path.startsWith('//') ? path : null;
}
