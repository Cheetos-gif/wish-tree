import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { GetParameterCommand } from '@aws-sdk/client-ssm';
import { createHandler } from '../../pipeline';
import { createLogger } from '../logger';
import type { FetchLike, SsmLikeClient } from '../types';
import {
  createCaptureSink,
  createMockBedrockClient,
  createMockDynamoDocClient,
  createMockRekognitionClient,
  createMockS3Client,
  createRgbaBuffer,
  encodeJpeg,
  makeLambdaContext,
  makeS3Event,
  makeTestConfig,
  makeTestNgo,
} from './_helpers';

const KEY_PARAM = '/wish-tree/dev/gemini-api-key';
const FAKE_KEY = 'fake-gemini-key-NEVER-LOG';

function setup(uploadId: string) {
  const letterJpeg = encodeJpeg(40, 40, createRgbaBuffer(40, 40, [240, 240, 240, 255]));
  const key = `letters/ngo-hope/${uploadId}.jpg`;
  const s3 = createMockS3Client({ objects: { [`wish-tree-letters/${key}`]: letterJpeg } });
  // The account block from issue #36.
  const bedrock = createMockBedrockClient([
    {
      type: 'error',
      error: Object.assign(new Error('Operation not allowed'), {
        name: 'ValidationException',
        $metadata: { httpStatusCode: 400 },
      }),
    },
  ]);
  const ddb = createMockDynamoDocClient({
    ngos: { 'ngo-hope': makeTestNgo({ ngoId: 'ngo-hope', city: 'Pune' }) },
  });
  return { key, s3, bedrock, ddb, rekognition: createMockRekognitionClient([]) };
}

function fakeSsm(value: string | undefined): { client: SsmLikeClient; names: string[] } {
  const names: string[] = [];
  return {
    names,
    client: {
      async send(command: GetParameterCommand) {
        names.push(String(command.input.Name));
        if (value === undefined) {
          throw Object.assign(new Error('missing'), { name: 'ParameterNotFound' });
        }
        return { Parameter: { Value: value } };
      },
    },
  };
}

function fakeFetch(): { fetch: FetchLike; calls: number } {
  const state = { calls: 0 };
  const fetch: FetchLike = async () => {
    state.calls += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    wishText: 'I wish for a cricket bat.',
                    childAge: 11,
                    giftIdea: 'Cricket bat',
                    giftPrice: 900,
                    language: 'en',
                    detectedPiiCategories: ['child_name'],
                  }),
                },
              ],
            },
          },
        ],
      }),
    };
  };
  return {
    fetch,
    get calls() {
      return state.calls;
    },
  };
}

describe('pipeline Gemini fallback (issue #36)', () => {
  it('reads the letter with Gemini when Bedrock refuses and the key parameter exists', async () => {
    const uploadId = '550e8400-e29b-41d4-a716-446655440090';
    const { key, s3, bedrock, ddb, rekognition } = setup(uploadId);
    const ssm = fakeSsm(FAKE_KEY);
    const http = fakeFetch();
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig({ geminiApiKeyParam: KEY_PARAM }),
      logger: createLogger(capture.sink),
      now: () => new Date('2026-12-19T12:00:00.000Z'),
      clients: {
        s3: s3.client,
        bedrock: bedrock.client,
        rekognition: rekognition.client,
        dynamodbDoc: ddb.client,
        ssm: ssm.client,
      },
      fetch: http.fetch,
    });

    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});

    const wish = ddb.wishes.get(uploadId);
    assert.ok(wish);
    assert.equal(wish.status, 'PendingReview');
    assert.equal(wish.wishText, 'I wish for a cricket bat.');
    assert.equal(wish.giftIdea, 'Cricket bat');
    assert.equal(bedrock.commands.length, 1);
    assert.equal(http.calls, 1);
    assert.deepEqual(ssm.names, [KEY_PARAM]);
    const logged = capture.allLines.join('\n');
    assert.ok(!logged.includes(FAKE_KEY));
    assert.ok(!logged.includes('cricket bat'));
    assert.ok(!logged.includes('manual entry'));
  });

  it('saves the wish for manual entry when the key parameter does not exist', async () => {
    const uploadId = '550e8400-e29b-41d4-a716-446655440091';
    const { key, s3, bedrock, ddb, rekognition } = setup(uploadId);
    const ssm = fakeSsm(undefined);
    const http = fakeFetch();
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig({ geminiApiKeyParam: KEY_PARAM }),
      logger: createLogger(capture.sink),
      clients: {
        s3: s3.client,
        bedrock: bedrock.client,
        rekognition: rekognition.client,
        dynamodbDoc: ddb.client,
        ssm: ssm.client,
      },
      fetch: http.fetch,
    });

    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});

    assert.equal(ddb.wishes.get(uploadId)?.wishText, '');
    assert.equal(http.calls, 0);
    assert.ok(capture.allLines.join('\n').includes('manual entry'));
  });

  it('never reads SSM or calls Gemini when Bedrock works or no parameter is configured', async () => {
    const uploadId = '550e8400-e29b-41d4-a716-446655440092';
    const { key, s3, ddb, rekognition } = setup(uploadId);
    const ssm = fakeSsm(FAKE_KEY);
    const http = fakeFetch();

    const run = createHandler({
      config: makeTestConfig(),
      logger: createLogger(createCaptureSink().sink),
      clients: {
        s3: s3.client,
        bedrock: createMockBedrockClient([
          {
            type: 'text',
            text: JSON.stringify({
              wishText: 'A football',
              language: 'en',
              detectedPiiCategories: [],
            }),
          },
        ]).client,
        rekognition: rekognition.client,
        dynamodbDoc: ddb.client,
        ssm: ssm.client,
      },
      fetch: http.fetch,
    });
    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});

    assert.equal(ddb.wishes.get(uploadId)?.wishText, 'A football');
    assert.equal(ssm.names.length, 0);
    assert.equal(http.calls, 0);
  });
});
