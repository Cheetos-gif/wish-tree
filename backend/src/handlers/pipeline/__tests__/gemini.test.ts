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

type FakeStep = { status: number; body: unknown } | { throws: Error };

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
    return {
      ok: step.status >= 200 && step.status < 300,
      status: step.status,
      json: async () => step.body,
    };
  };
  return { fetch, calls };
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
      sleep: async () => {},
    });
    await assert.rejects(
      extract({ imageBytes: new Uint8Array([1]), contentType: 'image/jpeg' }),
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
      const sleeps: number[] = [];
      const extract = createGeminiExtractor({
        fetch: http.fetch,
        getApiKey: async () => FAKE_KEY,
        modelId: 'gemini-test-flash',
        logger: createLogger(createCaptureSink().sink),
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      });
      const result = await extract({ imageBytes: new Uint8Array([1]), contentType: 'image/jpeg' });
      assert.equal(result.wishText, SECRET_WISH);
      assert.equal(http.calls.length, 2);
      assert.equal(sleeps.length, 1);
    }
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
