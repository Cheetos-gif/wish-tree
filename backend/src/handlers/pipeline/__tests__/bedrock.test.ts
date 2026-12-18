import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createBedrockExtractor, parseExtractedWishJson } from '../bedrock';
import { createLogger } from '../logger';
import { createCaptureSink, createMockBedrockClient } from './_helpers';

describe('parseExtractedWishJson', () => {
  it('parses fenced JSON, strips fences, and preserves Hindi Devanagari wishText', () => {
    const raw = [
      '```json',
      JSON.stringify({
        wishText: '  मुझे स्कूल जाने के लिए एक नीला बैग और किताबें चाहिए।  ',
        childAge: 10,
        giftIdea: 'School backpack and books',
        giftPrice: 650,
        language: 'hi',
        detectedPiiCategories: ['child_name', 'school', 'child_name', 'unknown_tag'],
      }),
      '```',
    ].join('\n');

    const parsed = parseExtractedWishJson(raw);
    assert.deepEqual(parsed, {
      wishText: 'मुझे स्कूल जाने के लिए एक नीला बैग और किताबें चाहिए।',
      childAge: 10,
      giftIdea: 'School backpack and books',
      giftPrice: 650,
      language: 'hi',
      detectedPiiCategories: ['child_name', 'school', 'other'],
    });
  });

  it('omits null, absent, or out-of-range optional fields cleanly', () => {
    const parsed = parseExtractedWishJson(
      JSON.stringify({
        wishText: 'I wish for warm winter shoes',
        childAge: null,
        giftIdea: '   ',
        giftPrice: -50,
        language: 'en',
        detectedPiiCategories: [],
      }),
    );

    assert.equal(parsed.wishText, 'I wish for warm winter shoes');
    assert.equal('childAge' in parsed, false);
    assert.equal('giftIdea' in parsed, false);
    assert.equal('giftPrice' in parsed, false);
    assert.equal(parsed.language, 'en');
    assert.deepEqual(parsed.detectedPiiCategories, []);

    const outOfRange = parseExtractedWishJson(
      JSON.stringify({
        wishText: 'Football for practice',
        childAge: 25,
        giftIdea: 'Football',
        giftPrice: 2_000_000,
        language: 'klingon',
        detectedPiiCategories: ['phone'],
      }),
    );
    assert.equal('childAge' in outOfRange, false);
    assert.equal('giftPrice' in outOfRange, false);
    assert.equal(outOfRange.giftIdea, 'Football');
    assert.equal(outOfRange.language, 'other');
    assert.deepEqual(outOfRange.detectedPiiCategories, ['phone']);
  });

  it('truncates oversized wishText (2000) and giftIdea (200) to spec limits', () => {
    const longWish = 'a'.repeat(2500);
    const longIdea = 'b'.repeat(300);
    const parsed = parseExtractedWishJson(
      JSON.stringify({
        wishText: longWish,
        giftIdea: longIdea,
        language: 'en',
        detectedPiiCategories: [],
      }),
    );
    assert.equal(parsed.wishText.length, 2000);
    assert.equal(parsed.giftIdea?.length, 200);
  });

  it('rejects malformed JSON and empty wishText with sanitized errors (no raw text leaked)', () => {
    const secretSnippet = 'SECRET_CHILD_NAME_DO_NOT_LEAK';
    assert.throws(
      () => parseExtractedWishJson(`not json ${secretSnippet}`),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.ok(!err.message.includes(secretSnippet));
        return true;
      },
    );

    assert.throws(
      () =>
        parseExtractedWishJson(
          JSON.stringify({
            wishText: '   ',
            language: 'en',
            detectedPiiCategories: [],
          }),
        ),
      /wishText/i,
    );
  });
});

describe('createBedrockExtractor', () => {
  it('calls ConverseCommand with expected image format and inferenceConfig without logging PII', async () => {
    const capture = createCaptureSink();
    const secretWish = 'Please send a red bicycle to Aarav at Sunshine School';
    const mockBedrock = createMockBedrockClient([
      {
        type: 'text',
        text: JSON.stringify({
          wishText: secretWish,
          childAge: 8,
          giftIdea: 'Red bicycle',
          giftPrice: 3500,
          language: 'en',
          detectedPiiCategories: ['child_name', 'school'],
        }),
      },
    ]);

    const extract = createBedrockExtractor({
      client: mockBedrock.client,
      modelId: 'apac.amazon.nova-pro-v1:0',
      region: 'ap-south-1',
      logger: createLogger(capture.sink),
      sleep: async () => {},
    });

    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    const result = await extract({ imageBytes: bytes, contentType: 'image/png' });

    assert.equal(result.wishText, secretWish);
    assert.equal(mockBedrock.commands.length, 1);

    const cmdInput = mockBedrock.commands[0]?.input;
    assert.equal(cmdInput?.modelId, 'apac.amazon.nova-pro-v1:0');
    assert.equal(cmdInput?.inferenceConfig?.temperature, 0);
    assert.equal(cmdInput?.inferenceConfig?.maxTokens, 1024);

    const firstContent = cmdInput?.messages?.[0]?.content ?? [];
    const imageBlock = firstContent.find((block) => 'image' in block && block.image !== undefined);
    assert.equal(imageBlock?.image?.format, 'png');
    assert.deepEqual(imageBlock?.image?.source?.bytes, bytes);

    const joinedLogs = capture.allLines.join('\n');
    assert.ok(!joinedLogs.includes(secretWish));
    assert.ok(!joinedLogs.includes('Aarav'));
    assert.ok(!joinedLogs.includes('Sunshine School'));
  });

  it('retries transient ThrottlingException via injectable sleep and succeeds on later attempt', async () => {
    const capture = createCaptureSink();
    const throttleErr = Object.assign(new Error('Rate exceeded'), {
      name: 'ThrottlingException',
      $metadata: { httpStatusCode: 429 },
    });

    const mockBedrock = createMockBedrockClient([
      { type: 'error', error: throttleErr },
      { type: 'error', error: throttleErr },
      {
        type: 'text',
        text: JSON.stringify({
          wishText: 'Science experiment kit for school project',
          language: 'en',
          detectedPiiCategories: [],
        }),
      },
    ]);

    const sleepCalls: number[] = [];
    const extract = createBedrockExtractor({
      client: mockBedrock.client,
      modelId: 'apac.amazon.nova-pro-v1:0',
      region: 'ap-south-1',
      logger: createLogger(capture.sink),
      sleep: async (ms: number) => {
        sleepCalls.push(ms);
      },
      maxAttempts: 3,
    });

    const result = await extract({
      imageBytes: new Uint8Array([0xff, 0xd8, 0xff]),
      contentType: 'image/jpeg',
    });

    assert.equal(result.wishText, 'Science experiment kit for school project');
    assert.equal(mockBedrock.commands.length, 3);
    assert.equal(sleepCalls.length, 2);
  });

  it('does not retry permanent ValidationException', async () => {
    const capture = createCaptureSink();
    const validationErr = Object.assign(new Error('Invalid model input'), {
      name: 'ValidationException',
      $metadata: { httpStatusCode: 400 },
    });

    const mockBedrock = createMockBedrockClient([{ type: 'error', error: validationErr }]);
    let slept = 0;

    const extract = createBedrockExtractor({
      client: mockBedrock.client,
      modelId: 'apac.amazon.nova-pro-v1:0',
      region: 'ap-south-1',
      logger: createLogger(capture.sink),
      sleep: async () => {
        slept += 1;
      },
      maxAttempts: 3,
    });

    await assert.rejects(
      () =>
        extract({
          imageBytes: new Uint8Array([0xff, 0xd8, 0xff]),
          contentType: 'image/jpeg',
        }),
      /ValidationException|Invalid/i,
    );
    assert.equal(mockBedrock.commands.length, 1);
    assert.equal(slept, 0);
  });
});
