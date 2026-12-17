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

/**
 * Only images from our own CDN (the redacted bucket) are shown. Anything else, including
 * a URL that merely starts with the CDN host, is dropped.
 */
export function cdnImageUrl(raw: string | undefined | null, cdnUrl = config.cdnUrl): string | null {
  const u = httpsUrl(raw);
  const cdn = httpsUrl(cdnUrl);
  if (!u || !cdn || u.origin !== cdn.origin) return null;
  return u.href;
}

/** The original letter is a presigned S3 URL. Only accept an https S3 host. */
export function letterImageUrl(raw: string | undefined | null): string | null {
  const u = httpsUrl(raw);
  if (!u || !/^[a-z0-9.-]+\.s3[.-]([a-z0-9-]+\.)?amazonaws\.com$/.test(u.hostname)) return null;
  return u.href;
}

/** Where to go after sign-in. Only same-site paths, never "//host" or a full URL. */
export function safeNextPath(raw: string | null | undefined): string | null {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return null;
  return raw;
}
