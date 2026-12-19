import { parseExtractedWishJson, SYSTEM_PROMPT, USER_PROMPT } from './bedrock.js';
import type { ExtractWishInput, ExtractedWishData, FetchLike, Logger } from './types.js';

/**
 * Fallback reader for when Bedrock refuses the call (issue #36). It sends the letter photo to
 * Google's Gemini API, so the photo leaves AWS: keep it off for real children's data (#12).
 * It is off unless the API key parameter exists in SSM.
 */

export const DEFAULT_GEMINI_MODEL_ID = 'gemini-3.6-flash';
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
// A normal answer takes a few seconds, but Gemini sometimes sits on one request far longer.
// So a second request starts if the first has not answered after HEDGE_AFTER_MS, the first one
// keeps running, and whichever answers first wins. The total budget keeps the whole read well
// inside the pipeline Lambda's 2-minute timeout.
const DEFAULT_ATTEMPT_TIMEOUT_MS = 45_000;
const DEFAULT_HEDGE_AFTER_MS = 12_000;
const DEFAULT_TOTAL_BUDGET_MS = 80_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const MIN_ATTEMPT_MS = 2_000;
const BASE_BACKOFF_MS = 500;
const RETRYABLE_HTTP_STATUS_CODES: ReadonlySet<number> = new Set([429, 500, 503, 504]);

export type { FetchLike };

export interface CreateGeminiExtractorOptions {
  fetch: FetchLike;
  /** Resolves the API key, or undefined when the fallback is off. */
  getApiKey: () => Promise<string | undefined>;
  modelId: string;
  logger: Logger;
  /** Longest one request may take. */
  timeoutMs?: number;
  /** Starts another request when none has answered this long after the last one started. */
  hedgeAfterMs?: number;
  /** Longest the whole read may take, all requests together. */
  totalBudgetMs?: number;
  /** Most requests in all, counting the first one and every hedge or retry. */
  maxAttempts?: number;
  /** Waits for ms, or resolves early when the signal aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  now?: () => number;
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

const defaultSleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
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

type AttemptOutcome =
  | { attempt: number; ok: true; value: ExtractedWishData }
  | { attempt: number; ok: false; error: unknown };

const HEDGE = Symbol('hedge');

export function createGeminiExtractor(
  options: CreateGeminiExtractorOptions,
): (input: ExtractWishInput) => Promise<ExtractedWishData> {
  const { logger, modelId } = options;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const attemptTimeoutMs = options.timeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
  const hedgeAfterMs = options.hedgeAfterMs ?? DEFAULT_HEDGE_AFTER_MS;
  const totalBudgetMs = options.totalBudgetMs ?? DEFAULT_TOTAL_BUDGET_MS;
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

    const startedAt = now();
    const deadline = startedAt + totalBudgetMs;
    const remainingMs = (): number => deadline - now();
    // Aborting this one controller cancels every request and timer still running.
    const done = new AbortController();
    const pending = new Map<number, Promise<AttemptOutcome>>();
    let launched = 0;
    let hedgeTimer: Promise<typeof HEDGE> | undefined;
    let hedgeTimerCancel: AbortController | undefined;

    const runAttempt = async (attempt: number, timeoutMs: number): Promise<ExtractedWishData> => {
      // The timeout runs on the same sleep as the hedge and the backoff, so tests can drive it.
      const finished = new AbortController();
      const timeout = new AbortController();
      void sleep(timeoutMs, AbortSignal.any([done.signal, finished.signal])).then(() => {
        if (!finished.signal.aborted && !done.signal.aborted) {
          timeout.abort(new DOMException('Gemini request timed out', 'TimeoutError'));
        }
      });
      let json: unknown;
      let response: Awaited<ReturnType<FetchLike>>;
      try {
        response = await options.fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body,
          signal: AbortSignal.any([done.signal, timeout.signal]),
        });
        json = await response.json().catch(() => undefined);
      } finally {
        finished.abort();
      }
      if (timeout.signal.aborted) {
        throw timeout.signal.reason;
      }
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
        attemptsStarted: launched,
        elapsedMs: now() - startedAt,
        language: extracted.language,
        detectedPiiCategories: extracted.detectedPiiCategories,
        wishTextLength: extracted.wishText.length,
      });
      return extracted;
    };

    const armHedge = (): void => {
      hedgeTimerCancel?.abort();
      hedgeTimer = undefined;
      if (launched >= maxAttempts || remainingMs() - hedgeAfterMs < MIN_ATTEMPT_MS) return;
      hedgeTimerCancel = new AbortController();
      const signal = AbortSignal.any([done.signal, hedgeTimerCancel.signal]);
      hedgeTimer = sleep(hedgeAfterMs, signal).then(() => HEDGE);
    };

    /** Starts one more request, if attempts and time are left. */
    const launch = (reason: 'first' | 'hedge' | 'retry'): boolean => {
      const timeLeft = remainingMs();
      if (launched >= maxAttempts || timeLeft < MIN_ATTEMPT_MS) return false;
      launched += 1;
      const attempt = launched;
      if (reason !== 'first') {
        logger.info('gemini starting another request', { modelId, attempt, reason });
      }
      pending.set(
        attempt,
        runAttempt(attempt, Math.min(attemptTimeoutMs, timeLeft)).then(
          (value): AttemptOutcome => ({ attempt, ok: true, value }),
          (error: unknown): AttemptOutcome => ({ attempt, ok: false, error }),
        ),
      );
      armHedge();
      return true;
    };

    let lastError: unknown = new GeminiApiError({ code: 'ATTEMPTS_EXHAUSTED' });
    try {
      launch('first');
      while (pending.size > 0) {
        const racers: Array<Promise<AttemptOutcome | typeof HEDGE>> = [...pending.values()];
        if (hedgeTimer) racers.push(hedgeTimer);
        const next = await Promise.race(racers);
        if (next === HEDGE) {
          hedgeTimer = undefined;
          launch('hedge');
          continue;
        }
        pending.delete(next.attempt);
        if (next.ok) return next.value;

        lastError = next.error;
        const retryable = isRetryable(next.error);
        // With another request still running, wait for it rather than start a new one.
        const willRetry =
          retryable &&
          pending.size === 0 &&
          launched < maxAttempts &&
          remainingMs() >= MIN_ATTEMPT_MS;
        logger.warn('gemini extraction attempt failed', {
          modelId,
          attempt: next.attempt,
          willRetry,
          stillRunning: pending.size,
          elapsedMs: now() - startedAt,
          ...errorLogFields(next.error),
        });
        if (willRetry) {
          await sleep(BASE_BACKOFF_MS * 2 ** (launched - 1), done.signal);
          launch('retry');
        }
      }
    } finally {
      done.abort();
    }

    throw lastError instanceof Error ? lastError : new GeminiApiError({ code: 'UNKNOWN' });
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
