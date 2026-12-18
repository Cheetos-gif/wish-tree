import { createHash } from 'node:crypto';
import type { ImageContentType, ImageExtension, ParsedS3Key } from './types';

const SAFE_IDENTIFIER_RE = /^[A-Za-z0-9_-]{1,64}$/;

function parseExtension(ext: string): ImageExtension | null {
  const lower = ext.toLowerCase();
  if (lower === 'jpg' || lower === 'jpeg' || lower === 'png') {
    return lower;
  }
  return null;
}

function getContentType(ext: ImageExtension): ImageContentType {
  return ext === 'png' ? 'image/png' : 'image/jpeg';
}

function splitFilename(filename: string): { uploadId: string; rawExt: string } | null {
  const dotIndex = filename.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === filename.length - 1) {
    return null;
  }
  return {
    uploadId: filename.slice(0, dotIndex),
    rawExt: filename.slice(dotIndex + 1),
  };
}

export function parseS3Key(rawKey: string): ParsedS3Key {
  if (typeof rawKey !== 'string' || rawKey.length === 0) {
    return { type: 'skip', key: rawKey ?? '', reason: 'malformed_key' };
  }

  let decodedKey: string;
  try {
    decodedKey = decodeURIComponent(rawKey.replace(/\+/g, ' '));
  } catch {
    return { type: 'skip', key: rawKey, reason: 'malformed_key' };
  }

  if (decodedKey.length === 0) {
    return { type: 'skip', key: decodedKey, reason: 'malformed_key' };
  }

  const segments = decodedKey.split('/');
  if (segments.some((seg) => seg.length === 0 || seg === '.' || seg === '..')) {
    return { type: 'skip', key: decodedKey, reason: 'malformed_key' };
  }

  if (segments[0] === 'letters' && segments.length === 3) {
    const ngoId = segments[1] ?? '';
    const filename = segments[2] ?? '';
    if (ngoId.length === 0) {
      return { type: 'skip', key: decodedKey, reason: 'malformed_key' };
    }

    const parts = splitFilename(filename);
    if (!parts) {
      return { type: 'skip', key: decodedKey, reason: 'malformed_key' };
    }

    const ext = parseExtension(parts.rawExt);
    if (!ext) {
      return { type: 'skip', key: decodedKey, reason: 'unsupported_extension' };
    }

    if (parts.uploadId.startsWith('demo-')) {
      return { type: 'skip', key: decodedKey, reason: 'demo_upload' };
    }

    return {
      type: 'letter',
      key: decodedKey,
      ngoId,
      uploadId: parts.uploadId,
      ext,
      contentType: getContentType(ext),
      redactedKey: `wishes/${ngoId}/${parts.uploadId}.${ext}`,
    };
  }

  if (segments[0] === 'thank-you' && segments.length === 4) {
    const ngoId = segments[1] ?? '';
    const wishId = segments[2] ?? '';
    const filename = segments[3] ?? '';
    if (ngoId.length === 0 || wishId.length === 0) {
      return { type: 'skip', key: decodedKey, reason: 'malformed_key' };
    }

    const parts = splitFilename(filename);
    if (!parts) {
      return { type: 'skip', key: decodedKey, reason: 'malformed_key' };
    }

    const ext = parseExtension(parts.rawExt);
    if (!ext) {
      return { type: 'skip', key: decodedKey, reason: 'unsupported_extension' };
    }

    if (parts.uploadId.startsWith('demo-') || wishId.startsWith('demo-')) {
      return { type: 'skip', key: decodedKey, reason: 'demo_upload' };
    }

    if (!SAFE_IDENTIFIER_RE.test(wishId) || !SAFE_IDENTIFIER_RE.test(parts.uploadId)) {
      return { type: 'skip', key: decodedKey, reason: 'invalid_identifier' };
    }

    return {
      type: 'thankYou',
      key: decodedKey,
      ngoId,
      wishId,
      uploadId: parts.uploadId,
      ext,
      contentType: getContentType(ext),
      redactedKey: `thank-you/${wishId}/${parts.uploadId}.${ext}`,
    };
  }

  return { type: 'skip', key: decodedKey, reason: 'unsupported_prefix' };
}

export function deriveWishId(uploadId: string, ngoId: string): string {
  if (SAFE_IDENTIFIER_RE.test(uploadId)) {
    return uploadId;
  }
  return createHash('sha256').update(`${ngoId}/${uploadId}`).digest('hex').slice(0, 32);
}
