import type { UploadPurpose, UploadUrl } from '@wish-tree/shared';
import type { ApiClient } from './client';
import { ApiFailure, call } from './errors';

/** Same cap as the backend's presigned POST policy (MaxUploadBytes). */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const ACCEPTED_TYPES = ['image/jpeg', 'image/png'] as const;
type AcceptedType = (typeof ACCEPTED_TYPES)[number];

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
}

/** Gets a presigned form from the API and uploads one photo to the private bucket. */
export async function uploadPhoto(
  api: ApiClient,
  file: File,
  {
    purpose = 'letter',
    wishId,
    onProgress = () => {},
    signal,
    transport = xhrTransport,
  }: UploadOptions = {},
): Promise<UploadUrl> {
  const form = await call(
    api.POST('/upload-url', {
      body: { contentType: file.type as AcceptedType, purpose, wishId },
      signal,
    }),
  ).then((r) => r.data);
  if (file.size > form.maxBytes) throw new ApiFailure(400, 'validation_error', 'File too large');
  await transport(form, file, onProgress, signal);
  return form;
}
