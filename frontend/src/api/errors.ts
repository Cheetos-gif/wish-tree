import type { ErrorCode, FieldError } from '@wish-tree/shared';
import { ImagePrepError } from './imagePrep';

export type FailureCode = ErrorCode | 'network' | 'not_configured';

/** Every failed API call is thrown as an ApiFailure, so screens can show a kind message. */
export class ApiFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: FailureCode,
    message: string,
    readonly details: FieldError[] = [],
  ) {
    super(message);
    this.name = 'ApiFailure';
  }
}

const codeForStatus = (status: number): ErrorCode => {
  if (status === 400) return 'validation_error';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 429) return 'too_many_requests';
  return 'internal_error';
};

interface FetchResult<T> {
  data?: T;
  error?: unknown;
  response: Response;
}

/** Returns the data of an openapi-fetch call, or throws an ApiFailure. */
export async function call<T>(request: Promise<FetchResult<T>>): Promise<T> {
  let result: FetchResult<T>;
  try {
    result = await request;
  } catch (e) {
    if (e instanceof ApiFailure) throw e;
    throw new ApiFailure(0, 'network', e instanceof Error ? e.message : 'Network error');
  }
  const { data, error, response } = result;
  if (response.ok && data !== undefined) return data;
  const body = (error as { error?: { code?: ErrorCode; message?: string; details?: FieldError[] } })
    ?.error;
  throw new ApiFailure(
    response.status,
    body?.code ?? codeForStatus(response.status),
    body?.message ?? response.statusText,
    body?.details ?? [],
  );
}

/** Like call, for answers with no body (204 No Content). */
export async function callEmpty(request: Promise<FetchResult<unknown>>): Promise<void> {
  await call(request.then((r) => (r.response.ok ? { ...r, data: r.data ?? null } : r)));
}

export const isFailure = (e: unknown, code: FailureCode): boolean =>
  e instanceof ApiFailure && e.code === code;

/** The i18n key of a friendly message for any error. */
export function errorKey(e: unknown) {
  if (e instanceof ImagePrepError) return 'errors.photoUnreadable' as const;
  if (!(e instanceof ApiFailure)) return 'errors.generic' as const;
  switch (e.code) {
    case 'network':
      return 'errors.network' as const;
    case 'not_configured':
      return 'errors.notConfigured' as const;
    case 'not_found':
      return 'errors.notFound' as const;
    case 'forbidden':
      return 'errors.forbidden' as const;
    case 'unauthorized':
      return 'errors.unauthorized' as const;
    case 'too_many_requests':
      return 'errors.tooMany' as const;
    case 'conflict':
      return 'errors.conflict' as const;
    case 'validation_error':
      return 'errors.validation' as const;
    default:
      return 'errors.generic' as const;
  }
}

/** Field errors from a 400, keyed by field name (for example `giftPrice`). */
export function fieldErrors(e: unknown): Record<string, string> {
  if (!(e instanceof ApiFailure)) return {};
  return Object.fromEntries(e.details.map((d) => [d.field.replace(/^body\./, ''), d.message]));
}
