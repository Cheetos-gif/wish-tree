import type { UploadPurpose, UploadUrl } from '@wish-tree/shared';
import type { ApiClient } from './client';
import { ApiFailure, call } from './errors';
import { PREPARED_TYPE, prepareImage, type PreparePhoto } from './imagePrep';

/**
 * Same cap as the backend's presigned POST policy (MaxUploadBytes). Checked on the picked file,
 * so the browser never decodes a huge one, and again on the prepared JPEG that is sent.
 */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** What staff may pick. Every photo is sent as a JPEG after it is prepared. */
export const ACCEPTED_TYPES = ['image/jpeg', 'image/png'] as const;

export type PhotoProblem = 'wrongType' | 'tooBig';

export function checkPhoto(file: File): PhotoProblem | null {
  if (!(ACCEPTED_TYPES as readonly string[]).includes(file.type)) return 'wrongType';
  if (file.size > MAX_UPLOAD_BYTES) return 'tooBig';
  return null;
}

export type Transport = (
  form: UploadUrl,
  file: Blob,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
) => Promise<void>;

/**
 * Sends the presigned POST form to S3 with XHR, because fetch has no upload progress.
 * The file goes last, as S3 requires.
 */
export const xhrTransport: Transport = (form, file, onProgress, signal) =>
  new Promise((resolve, reject) => {
    const body = new FormData();
    for (const [k, v] of Object.entries(form.fields)) body.append(k, v);
    body.append('file', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', form.uploadUrl);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? (onProgress(1), resolve())
        : reject(new ApiFailure(xhr.status, 'internal_error', `Upload failed (${xhr.status})`));
    xhr.onerror = () => reject(new ApiFailure(0, 'network', 'Upload failed'));
    xhr.onabort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(body);
  });

interface UploadOptions {
  purpose?: UploadPurpose;
  wishId?: string;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
  transport?: Transport;
  /** Decodes, orients, resizes and re-encodes the photo. Tests pass a fake. */
  prepare?: PreparePhoto;
}

/**
 * Prepares one photo in the browser (upright JPEG, no EXIF, at most 2048 px), then gets a
 * presigned form from the API and uploads it to the private bucket. A photo that cannot be
 * prepared throws ImagePrepError before any form is asked for.
 */
export async function uploadPhoto(
  api: ApiClient,
  file: File,
  {
    purpose = 'letter',
    wishId,
    onProgress = () => {},
    signal,
    transport = xhrTransport,
    prepare = prepareImage,
  }: UploadOptions = {},
): Promise<UploadUrl> {
  const photo = await prepare(file);
  const form = await call(
    api.POST('/upload-url', {
      // The policy pins this type, so it must be the prepared photo's, not the picked file's.
      body: { contentType: PREPARED_TYPE, purpose, wishId },
      signal,
    }),
  ).then((r) => r.data);
  if (photo.size > form.maxBytes) throw new ApiFailure(400, 'validation_error', 'File too large');
  await transport(form, photo, onProgress, signal);
  return form;
}
