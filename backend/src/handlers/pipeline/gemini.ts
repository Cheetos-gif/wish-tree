import { parseExtractedWishJson, SYSTEM_PROMPT, USER_PROMPT } from './bedrock.js';
import type { ExtractWishInput, ExtractedWishData, FetchLike, Logger } from './types.js';

/**
 * Fallback reader for when Bedrock refuses the call (issue #36). It sends the letter photo to
 * Google's Gemini API, so the photo leaves AWS: keep it off for real children's data (#12).
 * It is off unless the API key parameter exists in SSM.
 */

export const DEFAULT_GEMINI_MODEL_ID = 'gemini-3.6-flash';
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_ATTEMPTS = 2;
const BASE_BACKOFF_MS = 500;
const RETRYABLE_HTTP_STATUS_CODES: ReadonlySet<number> = new Set([429, 500, 503, 504]);

export type { FetchLike };

export interface CreateGeminiExtractorOptions {
  fetch: FetchLike;
  /** Resolves the API key, or undefined when the fallback is off. */
  getApiKey: () => Promise<string | undefined>;
  modelId: string;
  logger: Logger;
  timeoutMs?: number;
  maxAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
}

/** Thrown when no API key is configured. Not an error in the letter, just a disabled fallback. */
export class GeminiDisabledError extends Error {
  constructor() {
    super('Gemini fallback is off');
    this.name = 'GeminiDisabledError';
  }
}

/** Carries only the HTTP status and Google's status code, never the response text. */
export class GeminiApiError extends Error {
  readonly code?: string;
  readonly httpStatusCode?: number;

  constructor(details: { code?: string; httpStatusCode?: number }) {
    super(`Gemini request failed${details.httpStatusCode ? ` (${details.httpStatusCode})` : ''}`);
    this.name = 'GeminiApiError';
    if (details.code !== undefined) this.code = details.code;
    if (details.httpStatusCode !== undefined) this.httpStatusCode = details.httpStatusCode;
  }
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function readErrorStatus(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const error = (body as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null) return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'string' && /^[A-Z_]{1,64}$/.test(status) ? status : undefined;
}

/** Joins the answer's text parts, skipping thought summaries. */
function readAnswerText(body: unknown): string {
  if (typeof body !== 'object' || body === null) {
    throw new GeminiApiError({ code: 'EMPTY_RESPONSE' });
  }
  const { candidates, promptFeedback } = body as {
    candidates?: unknown;
    promptFeedback?: { blockReason?: unknown };
  };
  if (!Array.isArray(candidates) || candidates.length === 0) {
    const blocked = typeof promptFeedback?.blockReason === 'string';
    throw new GeminiApiError({ code: blocked ? 'PROMPT_BLOCKED' : 'NO_CANDIDATES' });
  }
  const parts = (candidates[0] as { content?: { parts?: unknown } }).content?.parts;
  if (!Array.isArray(parts)) {
    throw new GeminiApiError({ code: 'NO_CONTENT' });
  }
  const texts: string[] = [];
  for (const part of parts) {
    if (typeof part !== 'object' || part === null) continue;
    const { text, thought } = part as { text?: unknown; thought?: unknown };
    if (thought === true) continue;
    if (typeof text === 'string' && text.length > 0) texts.push(text);
  }
  return texts.join('\n');
}

function isRetryable(err: unknown): boolean {
  if (err instanceof GeminiApiError) {
    return err.httpStatusCode !== undefined && RETRYABLE_HTTP_STATUS_CODES.has(err.httpStatusCode);
  }
  // Network errors and timeouts from fetch.
  return err instanceof Error && (err.name === 'TypeError' || err.name === 'TimeoutError');
}

function errorLogFields(err: unknown): Record<string, unknown> {
  if (err instanceof GeminiApiError) {
    return {
      errorName: err.name,
      ...(err.code !== undefined ? { errorCode: err.code } : {}),
      ...(err.httpStatusCode !== undefined ? { httpStatusCode: err.httpStatusCode } : {}),
    };
  }
  return { errorName: err instanceof Error && err.name ? err.name : 'UnknownError' };
}

export function createGeminiExtractor(
  options: CreateGeminiExtractorOptions,
): (input: ExtractWishInput) => Promise<ExtractedWishData> {
  const { logger, modelId } = options;
  const sleep = options.sleep ?? defaultSleep;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS));
  // The key goes in a header, never in the URL, so it cannot end up in a log line.
  const url = `${GEMINI_API_BASE}/${encodeURIComponent(modelId)}:generateContent`;

  return async (input: ExtractWishInput): Promise<ExtractedWishData> => {
    const apiKey = await options.getApiKey();
    if (!apiKey) {
      throw new GeminiDisabledError();
    }

    const body = JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                mimeType: input.contentType,
                data: Buffer.from(input.imageBytes).toString('base64'),
              },
            },
            { text: USER_PROMPT },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        // Thinking counts toward this limit, so leave room above the ~1k-token answer.
        maxOutputTokens: 4096,
        thinkingConfig: { thinkingLevel: 'low' },
      },
    });

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await options.fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body,
          signal: AbortSignal.timeout(timeoutMs),
        });
        const json: unknown = await response.json().catch(() => undefined);
        if (!response.ok) {
          const code = readErrorStatus(json);
          throw new GeminiApiError({
            httpStatusCode: response.status,
            ...(code !== undefined ? { code } : {}),
          });
        }

        const extracted = parseExtractedWishJson(readAnswerText(json));
        logger.info('gemini extraction succeeded', {
          modelId,
          attempt,
          language: extracted.language,
          detectedPiiCategories: extracted.detectedPiiCategories,
          wishTextLength: extracted.wishText.length,
        });
        return extracted;
      } catch (err: unknown) {
        const willRetry = isRetryable(err) && attempt < maxAttempts;
        logger.warn('gemini extraction attempt failed', {
          modelId,
          attempt,
          willRetry,
          ...errorLogFields(err),
        });
        if (!willRetry) {
          throw err instanceof Error ? err : new GeminiApiError({ code: 'UNKNOWN' });
        }
        await sleep(BASE_BACKOFF_MS * 2 ** (attempt - 1));
      }
    }

    throw new GeminiApiError({ code: 'ATTEMPTS_EXHAUSTED' });
  };
}

/**
 * Tries the primary reader (Bedrock) and calls the fallback only when it fails. When the
 * fallback is off or fails too, the primary error is thrown, so the pipeline still saves the
 * wish for manual entry.
 */
export function withFallbackExtractor(
  primary: (input: ExtractWishInput) => Promise<ExtractedWishData>,
  fallback: (input: ExtractWishInput) => Promise<ExtractedWishData>,
  logger: Logger,
): (input: ExtractWishInput) => Promise<ExtractedWishData> {
  return async (input) => {
    try {
      return await primary(input);
    } catch (primaryErr: unknown) {
      try {
        const extracted = await fallback(input);
        logger.info('AI extraction used the fallback reader', { fallback: 'gemini' });
        return extracted;
      } catch (fallbackErr: unknown) {
        if (!(fallbackErr instanceof GeminiDisabledError)) {
          logger.warn('fallback reader failed too', {
            fallback: 'gemini',
            ...errorLogFields(fallbackErr),
          });
        }
        throw primaryErr;
      }
    }
  };
}
