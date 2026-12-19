import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createGeminiExtractor,
  GeminiApiError,
  GeminiDisabledError,
  withFallbackExtractor,
} from '../gemini';
import { createLogger } from '../logger';
import type { FetchLike } from '../types';
import { createCaptureSink } from './_helpers';

const FAKE_KEY = 'fake-gemini-key-NEVER-LOG';
const SECRET_WISH = 'Please send a red bicycle to Aarav at Sunshine School';

interface FakeCall {
  url: string;
  init: Parameters<FetchLike>[1];
}

type FakeStep =
  | { status: number; body: unknown }
  | { throws: Error }
  /** Never answers; rejects with the abort reason once the request is cancelled. */
  | { hang: true }
  /** Answers once the test calls release(). */
  | { deferred: Deferred };

interface Deferred {
  release: (step: { status: number; body: unknown }) => void;
  wait: Promise<{ status: number; body: unknown }>;
}

function deferred(): Deferred {
  let release!: Deferred['release'];
  const wait = new Promise<{ status: number; body: unknown }>((resolve) => {
    release = resolve;
  });
  return { release, wait };
}

/** A fake HTTP client: answers each call with the next step, repeating the last one. */
function fakeFetch(steps: FakeStep[]): { fetch: FetchLike; calls: FakeCall[] } {
  const calls: FakeCall[] = [];
  let index = 0;
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const step = steps[Math.min(index, steps.length - 1)];
    index += 1;
    if (!step) throw new Error('no fake response');
    if ('throws' in step) throw step.throws;
    const aborted = new Promise<never>((_, reject) => {
      const signal = init.signal;
      if (!signal) return;
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    // Steps that answer at once never wait on this, so a later abort must not go unhandled.
    aborted.catch(() => undefined);
    let reply: { status: number; body: unknown };
    if ('hang' in step) {
      reply = await aborted;
    } else if ('deferred' in step) {
      reply = await Promise.race([step.deferred.wait, aborted]);
    } else {
      reply = step;
    }
    return {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      json: async () => reply.body,
    };
  };
  return { fetch, calls };
}

/**
 * A fake clock for the extractor's sleep and now. settle() runs the promise to the end,
 * moving the clock to the next timer whenever nothing else can happen.
 */
function fakeClock() {
  let time = 0;
  const timers: Array<{ at: number; resolve: () => void }> = [];
  const sleeps: number[] = [];
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      sleeps.push(ms);
      if (signal?.aborted) {
        resolve();
        return;
      }
      const timer = { at: time + ms, resolve };
      timers.push(timer);
      signal?.addEventListener(
        'abort',
        () => {
          const at = timers.indexOf(timer);
          if (at >= 0) timers.splice(at, 1);
          resolve();
        },
        { once: true },
      );
    });

  /** Moves the clock forward by ms, firing every timer due on the way. */
  const advance = async (ms: number): Promise<void> => {
    const target = time + ms;
    await flush();
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > target) break;
      timers.shift();
      time = next.at;
      next.resolve();
      await flush();
    }
    time = target;
    await flush();
  };

  const settle = async <T>(promise: Promise<T>): Promise<T> => {
    const status = { done: false };
    const tracked = promise.finally(() => {
      status.done = true;
    });
    tracked.catch(() => undefined);
    for (let guard = 0; guard < 100; guard += 1) {
      await flush();
      if (status.done) break;
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next) break;
      await advance(next.at - time);
    }
    return tracked;
  };

  return { sleep, now: () => time, advance, settle, sleeps, elapsed: () => time };
}

function answer(text: string, extraParts: unknown[] = []): { status: number; body: unknown } {
  return {
    status: 200,
    body: { candidates: [{ content: { role: 'model', parts: [...extraParts, { text }] } }] },
  };
}

const goodJson = JSON.stringify({
  wishText: SECRET_WISH,
  childAge: 8,
  giftIdea: 'Red bicycle',
  giftPrice: 3500,
  language: 'en',
  detectedPiiCategories: ['child_name', 'school'],
});

describe('createGeminiExtractor', () => {
  it('sends the image and prompt with the key in a header, and logs no text or key', async () => {
    const capture = createCaptureSink();
    const http = fakeFetch([answer(goodJson, [{ text: 'thinking about it', thought: true }])]);
    const extract = createGeminiExtractor({
      fetch: http.fetch,
      getApiKey: async () => FAKE_KEY,
      modelId: 'gemini-test-flash',
      logger: createLogger(capture.sink),
    });

    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const result = await extract({ imageBytes: bytes, contentType: 'image/png' });

    assert.equal(result.wishText, SECRET_WISH);
    assert.equal(result.childAge, 8);
    assert.equal(result.language, 'en');
    assert.equal(http.calls.length, 1);
    const call = http.calls[0]!;
    assert.equal(
      call.url,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-test-flash:generateContent',
    );
    assert.ok(!call.url.includes(FAKE_KEY));
    assert.equal(call.init.method, 'POST');
    assert.equal(call.init.headers['x-goog-api-key'], FAKE_KEY);
    assert.ok(call.init.signal);

    const sent = JSON.parse(call.init.body) as {
      systemInstruction: { parts: Array<{ text: string }> };
      contents: Array<{ parts: Array<{ inlineData?: { mimeType: string; data: string } }> }>;
      generationConfig: { responseMimeType: string };
    };
    assert.ok(sent.systemInstruction.parts[0]?.text.includes('PII'));
    assert.deepEqual(sent.contents[0]?.parts[0]?.inlineData, {
      mimeType: 'image/png',
      data: Buffer.from(bytes).toString('base64'),
    });
    assert.equal(sent.generationConfig.responseMimeType, 'application/json');

    const logged = capture.allLines.join('\n');
    assert.ok(logged.includes('gemini extraction succeeded'));
    assert.ok(!logged.includes(FAKE_KEY));
    assert.ok(!logged.includes('Aarav'));
    assert.ok(!logged.includes('Sunshine'));
    assert.ok(!logged.includes('thinking about it'));
  });

  it('is off without a key and makes no HTTP call', async () => {
    const http = fakeFetch([answer(goodJson)]);
    const extract = createGeminiExtractor({
      fetch: http.fetch,
      getApiKey: async () => undefined,
      modelId: 'gemini-test-flash',
      logger: createLogger(createCaptureSink().sink),
    });
    await assert.rejects(
      extract({ imageBytes: new Uint8Array([1]), contentType: 'image/jpeg' }),
      (err: unknown) => err instanceof GeminiDisabledError,
    );
    assert.equal(http.calls.length, 0);
  });

  it('fails on a client error without retrying and keeps the response text out of logs and errors', async () => {
    const capture = createCaptureSink();
    const clock = fakeClock();
    const http = fakeFetch([
      {
        status: 403,
        body: { error: { code: 403, status: 'PERMISSION_DENIED', message: `bad ${SECRET_WISH}` } },
      },
    ]);
    const extract = createGeminiExtractor({
      fetch: http.fetch,
      getApiKey: async () => FAKE_KEY,
      modelId: 'gemini-test-flash',
      logger: createLogger(capture.sink),
      sleep: clock.sleep,
      now: clock.now,
    });
    await assert.rejects(
      clock.settle(extract({ imageBytes: new Uint8Array([1]), contentType: 'image/jpeg' })),
      (err: unknown) => {
        assert.ok(err instanceof GeminiApiError);
        assert.equal(err.code, 'PERMISSION_DENIED');
        assert.equal(err.httpStatusCode, 403);
        assert.ok(!err.message.includes('Aarav'));
        return true;
      },
    );
    assert.equal(http.calls.length, 1);
    const logged = capture.allLines.join('\n');
    assert.ok(logged.includes('PERMISSION_DENIED'));
    assert.ok(!logged.includes('Aarav'));
    assert.ok(!logged.includes(FAKE_KEY));
  });

  it('retries once on 503 and on a network error', async () => {
    for (const first of [
      { status: 503, body: { error: { status: 'UNAVAILABLE' } } },
      { throws: Object.assign(new Error('fetch failed'), { name: 'TypeError' }) },
    ] satisfies FakeStep[]) {
      const http = fakeFetch([first, answer(goodJson)]);
      const clock = fakeClock();
      const extract = createGeminiExtractor({
        fetch: http.fetch,
        getApiKey: async () => FAKE_KEY,
        modelId: 'gemini-test-flash',
        logger: createLogger(createCaptureSink().sink),
        sleep: clock.sleep,
        now: clock.now,
      });
      const result = await clock.settle(
        extract({ imageBytes: new Uint8Array([1]), contentType: 'image/jpeg' }),
      );
      assert.equal(result.wishText, SECRET_WISH);
      assert.equal(http.calls.length, 2);
      // Only the short backoff passed, not a hedge or a timeout.
      assert.equal(clock.elapsed(), 500);
    }
  });

  it('starts a second request when the first is slow, and returns its answer', async () => {
    const capture = createCaptureSink();
    const http = fakeFetch([{ hang: true }, answer(goodJson)]);
    const clock = fakeClock();
    const extract = createGeminiExtractor({
      fetch: http.fetch,
      getApiKey: async () => FAKE_KEY,
      modelId: 'gemini-test-flash',
      logger: createLogger(capture.sink),
      sleep: clock.sleep,
      now: clock.now,
    });
    const result = await clock.settle(
      extract({ imageBytes: new Uint8Array([1]), contentType: 'image/jpeg' }),
    );
    assert.equal(result.wishText, SECRET_WISH);
    assert.equal(http.calls.length, 2);
    // The answer came at the 12 s hedge, not after a 30 s timeout and a retry.
    assert.equal(clock.elapsed(), 12_000);
    assert.equal(http.calls[0]?.init.body, http.calls[1]?.init.body);
    // The slow first request is cancelled once the second one answers.
    assert.equal(http.calls[0]?.init.signal?.aborted, true);
    const logged = capture.allLines.join('\n');
    assert.ok(logged.includes('gemini starting another request'));
    assert.ok(logged.includes('"elapsedMs":12000'));
    assert.ok(!logged.includes(FAKE_KEY));
    assert.ok(!logged.includes('Aarav'));
  });

  it('keeps the first request running and uses it when it answers before the second', async () => {
    const slow = deferred();
    const http = fakeFetch([{ deferred: slow }, { hang: true }]);
    const clock = fakeClock();
    const extract = createGeminiExtractor({
      fetch: http.fetch,
      getApiKey: async () => FAKE_KEY,
      modelId: 'gemini-test-flash',
      logger: createLogger(createCaptureSink().sink),
      sleep: clock.sleep,
      now: clock.now,
    });
    const running = extract({ imageBytes: new Uint8Array([1]), contentType: 'image/jpeg' });
    await clock.advance(15_000);
    assert.equal(http.calls.length, 2);
    assert.equal(http.calls[0]?.init.signal?.aborted, false);
    slow.release(answer(goodJson));
    const result = await clock.settle(running);
    assert.equal(result.wishText, SECRET_WISH);
    assert.equal(http.calls.length, 2);
    assert.equal(http.calls[1]?.init.signal?.aborted, true);
  });

  it('stays within the attempt limit and the total budget when Gemini never answers', async () => {
    const capture = createCaptureSink();
    const http = fakeFetch([{ hang: true }]);
    const clock = fakeClock();
    const extract = createGeminiExtractor({
      fetch: http.fetch,
      getApiKey: async () => FAKE_KEY,
      modelId: 'gemini-test-flash',
      logger: createLogger(capture.sink),
      sleep: clock.sleep,
      now: clock.now,
    });
    await assert.rejects(
      clock.settle(extract({ imageBytes: new Uint8Array([1]), contentType: 'image/jpeg' })),
      (err: unknown) => err instanceof Error && err.name === 'TimeoutError',
    );
    // The first request, a hedge at 12 s and one more at 24 s, each capped at 45 s.
    assert.equal(http.calls.length, 3);
    assert.ok(clock.elapsed() <= 80_000, `took ${clock.elapsed()} ms`);
    assert.equal(clock.elapsed(), 24_000 + 45_000);
    assert.ok(http.calls.every((call) => call.init.signal?.aborted));
  });

  it('cuts the last request short so the whole read ends inside the total budget', async () => {
    const http = fakeFetch([{ hang: true }]);
    const clock = fakeClock();
    const extract = createGeminiExtractor({
      fetch: http.fetch,
      getApiKey: async () => FAKE_KEY,
      modelId: 'gemini-test-flash',
      logger: createLogger(createCaptureSink().sink),
      sleep: clock.sleep,
      now: clock.now,
      timeoutMs: 45_000,
      hedgeAfterMs: 12_000,
      totalBudgetMs: 50_000,
    });
    await assert.rejects(
      clock.settle(extract({ imageBytes: new Uint8Array([1]), contentType: 'image/jpeg' })),
    );
    assert.equal(clock.elapsed(), 50_000);
  });

  it('rejects a blocked prompt and an answer that is not the wish JSON', async () => {
    for (const step of [
      { status: 200, body: { promptFeedback: { blockReason: 'SAFETY' } } },
      answer('not json at all'),
    ]) {
      const extract = createGeminiExtractor({
        fetch: fakeFetch([step]).fetch,
        getApiKey: async () => FAKE_KEY,
        modelId: 'gemini-test-flash',
        logger: createLogger(createCaptureSink().sink),
      });
      await assert.rejects(extract({ imageBytes: new Uint8Array([1]), contentType: 'image/jpeg' }));
    }
  });
});

describe('withFallbackExtractor', () => {
  const input = { imageBytes: new Uint8Array([1]), contentType: 'image/jpeg' as const };
  const extracted = { wishText: 'A football', language: 'en' as const, detectedPiiCategories: [] };
  const bedrockError = Object.assign(new Error('Operation not allowed'), {
    name: 'ValidationException',
  });

  it('does not call the fallback when the primary works', async () => {
    let fallbackCalls = 0;
    const extract = withFallbackExtractor(
      async () => extracted,
      async () => {
        fallbackCalls += 1;
        return extracted;
      },
      createLogger(createCaptureSink().sink),
    );
    assert.deepEqual(await extract(input), extracted);
    assert.equal(fallbackCalls, 0);
  });

  it('uses the fallback when the primary fails', async () => {
    const capture = createCaptureSink();
    const extract = withFallbackExtractor(
      async () => {
        throw bedrockError;
      },
      async () => extracted,
      createLogger(capture.sink),
    );
    assert.deepEqual(await extract(input), extracted);
    assert.ok(capture.allLines.join('\n').includes('fallback reader'));
  });

  it('throws the primary error when the fallback is off or fails', async () => {
    for (const fallbackError of [
      new GeminiDisabledError(),
      new GeminiApiError({ httpStatusCode: 500 }),
    ]) {
      const capture = createCaptureSink();
      const extract = withFallbackExtractor(
        async () => {
          throw bedrockError;
        },
        async () => {
          throw fallbackError;
        },
        createLogger(capture.sink),
      );
      await assert.rejects(extract(input), (err: unknown) => err === bedrockError);
      const warned = capture.allLines.join('\n').includes('fallback reader failed too');
      assert.equal(warned, !(fallbackError instanceof GeminiDisabledError));
    }
  });
});
