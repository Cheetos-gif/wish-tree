import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLogger } from '../logger';
import { createStorage, loadConfig, normalizeCity } from '../storage';
import {
  createCaptureSink,
  createMockDynamoDocClient,
  createMockS3Client,
  makeTestConfig,
  makeTestNgo,
} from './_helpers';

describe('normalizeCity', () => {
  it('matches Go wish.NormalizeCity formatting across whitespace and casing', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['  new   delhi  ', 'New Delhi'],
      ['BENGALURU', 'Bengaluru'],
      ['mumbai', 'Mumbai'],
      ['  kolkata\t west  bengal ', 'Kolkata West Bengal'],
      ['   ', ''],
      ['', ''],
    ];

    for (const [input, expected] of cases) {
      assert.equal(normalizeCity(input), expected);
    }
  });
});

describe('loadConfig', () => {
  it('loads required env vars, trims trailing slashes from CDN_URL, and falls back BEDROCK_REGION to AWS_REGION', () => {
    const cfg = loadConfig({
      WISHES_TABLE: 'WishesTbl',
      NGOS_TABLE: 'NgosTbl',
      DONORS_TABLE: 'DonorsTbl',
      LETTERS_BUCKET: 'letters-bkt',
      REDACTED_BUCKET: 'redacted-bkt',
      CDN_URL: 'https://cdn.example.net///',
      BEDROCK_MODEL_ID: 'apac.amazon.nova-pro-v1:0',
      AWS_REGION: 'ap-south-1',
    });

    assert.deepEqual(cfg, {
      wishesTable: 'WishesTbl',
      ngosTable: 'NgosTbl',
      donorsTable: 'DonorsTbl',
      lettersBucket: 'letters-bkt',
      redactedBucket: 'redacted-bkt',
      cdnUrl: 'https://cdn.example.net',
      bedrockModelId: 'apac.amazon.nova-pro-v1:0',
      bedrockRegion: 'ap-south-1',
      awsRegion: 'ap-south-1',
    });
  });

  it('reads the optional Gemini fallback settings', () => {
    const base = {
      WISHES_TABLE: 'W',
      NGOS_TABLE: 'N',
      LETTERS_BUCKET: 'L',
      REDACTED_BUCKET: 'R',
      CDN_URL: 'https://cdn.example.net',
      BEDROCK_MODEL_ID: 'm',
      AWS_REGION: 'ap-southeast-2',
    };
    const off = loadConfig(base);
    assert.equal('geminiApiKeyParam' in off, false);
    assert.equal('geminiModelId' in off, false);
    const on = loadConfig({
      ...base,
      GEMINI_API_KEY_PARAM: '/wish-tree/dev/gemini-api-key',
      GEMINI_MODEL_ID: 'gemini-x',
    });
    assert.equal(on.geminiApiKeyParam, '/wish-tree/dev/gemini-api-key');
    assert.equal(on.geminiModelId, 'gemini-x');
  });

  it('reads PUSH_QUEUE_URL only when push is on (VAPID_PUBLIC_KEY set)', () => {
    const env = {
      WISHES_TABLE: 'W',
      NGOS_TABLE: 'N',
      LETTERS_BUCKET: 'L',
      REDACTED_BUCKET: 'R',
      CDN_URL: 'https://cdn.example.net',
      BEDROCK_MODEL_ID: 'm',
      AWS_REGION: 'ap-south-1',
      PUSH_QUEUE_URL: 'https://sqs.example.com/push',
    };
    assert.equal(loadConfig(env).pushQueueUrl, undefined);
    assert.equal(
      loadConfig({ ...env, VAPID_PUBLIC_KEY: 'BKey' }).pushQueueUrl,
      'https://sqs.example.com/push',
    );
  });

  it('throws a descriptive error naming missing env vars', () => {
    assert.throws(
      () =>
        loadConfig({
          WISHES_TABLE: 'WishesTbl',
        }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /NGOS_TABLE/);
        assert.match(err.message, /LETTERS_BUCKET/);
        assert.match(err.message, /CDN_URL/);
        return true;
      },
    );
  });
});

describe('createStorage', () => {
  it('downloads non-empty S3 objects and rejects empty S3 object bodies', async () => {
    const payload = Buffer.from([1, 2, 3, 4]);
    const s3 = createMockS3Client({
      objects: {
        'wish-tree-letters/letters/ngo-1/u1.jpg': payload,
        'wish-tree-letters/letters/ngo-1/empty.jpg': Buffer.alloc(0),
      },
    });
    const ddb = createMockDynamoDocClient();
    const capture = createCaptureSink();
    const storage = createStorage({
      s3Client: s3.client,
      dynamoDocClient: ddb.client,
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
    });

    const fetched = await storage.getLetterObject('wish-tree-letters', 'letters/ngo-1/u1.jpg');
    assert.deepEqual(fetched, payload);

    await assert.rejects(
      () => storage.getLetterObject('wish-tree-letters', 'letters/ngo-1/empty.jpg'),
      /empty/i,
    );
  });

  it('uploads redacted objects with ContentType and immutable CacheControl', async () => {
    const s3 = createMockS3Client();
    const ddb = createMockDynamoDocClient();
    const capture = createCaptureSink();
    const storage = createStorage({
      s3Client: s3.client,
      dynamoDocClient: ddb.client,
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
    });

    const body = Buffer.from('redacted-image');
    await storage.putRedactedObject({
      bucket: 'wish-tree-redacted',
      key: 'wishes/ngo-1/u1.png',
      body,
      contentType: 'image/png',
    });

    const stored = s3.storedObjects.get('wish-tree-redacted/wishes/ngo-1/u1.png');
    assert.ok(stored);
    assert.deepEqual(stored.body, body);
    assert.equal(stored.contentType, 'image/png');
    assert.equal(stored.cacheControl, 'public, max-age=31536000, immutable');
  });

  it('reads NGO records or returns null, and writes PendingReview Wish idempotently', async () => {
    const ngo = makeTestNgo({ ngoId: 'ngo-hope', city: '  new   delhi ' });
    const s3 = createMockS3Client();
    const ddb = createMockDynamoDocClient({ ngos: { 'ngo-hope': ngo } });
    const capture = createCaptureSink();
    const storage = createStorage({
      s3Client: s3.client,
      dynamoDocClient: ddb.client,
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
    });

    const foundNgo = await storage.getNgo('ngo-hope');
    assert.equal(foundNgo?.ngoId, 'ngo-hope');
    assert.equal(await storage.getNgo('missing-ngo'), null);

    const firstPut = await storage.putWishIfAbsent({
      wishId: 'wish-1',
      ngoId: 'ngo-hope',
      city: '  new   delhi ',
      originalImageKey: 'letters/ngo-hope/wish-1.jpg',
      redactedImageUrl: 'https://cdn.example.net/wishes/ngo-hope/wish-1.jpg',
      extracted: {
        wishText: 'I would love a school backpack',
        language: 'en',
        detectedPiiCategories: ['child_name'],
      },
      nowIso: '2026-06-01T10:00:00.000Z',
    });
    assert.deepEqual(firstPut, { wishId: 'wish-1', created: true });

    const storedWish = ddb.wishes.get('wish-1');
    assert.ok(storedWish);
    assert.equal(storedWish.status, 'PendingReview');
    assert.equal(storedWish.city, 'New Delhi');
    assert.equal('childAge' in storedWish, false);
    assert.equal('giftIdea' in storedWish, false);
    assert.equal('giftPrice' in storedWish, false);

    // Duplicate put triggers ConditionalCheckFailedException -> created: false
    const secondPut = await storage.putWishIfAbsent({
      wishId: 'wish-1',
      ngoId: 'ngo-hope',
      city: 'Mumbai',
      originalImageKey: 'letters/ngo-hope/wish-1.jpg',
      redactedImageUrl: 'https://cdn.example.net/wishes/ngo-hope/wish-1.jpg',
      extracted: {
        wishText: 'Different text that must not overwrite',
        language: 'en',
        detectedPiiCategories: [],
      },
      nowIso: '2026-06-01T11:00:00.000Z',
    });
    assert.deepEqual(secondPut, { wishId: 'wish-1', created: false });
    assert.equal(ddb.wishes.get('wish-1')?.wishText, 'I would love a school backpack');

    // Empty city falls back to 'Unknown'
    await storage.putWishIfAbsent({
      wishId: 'wish-2',
      ngoId: 'ngo-unknown',
      city: '   ',
      originalImageKey: 'letters/ngo-unknown/wish-2.jpg',
      redactedImageUrl: 'https://cdn.example.net/wishes/ngo-unknown/wish-2.jpg',
      extracted: {
        wishText: 'Drawing colors and sketchpad',
        childAge: 9,
        giftIdea: 'Sketchbook set',
        giftPrice: 450,
        language: 'en',
        detectedPiiCategories: [],
      },
      nowIso: '2026-06-01T10:05:00.000Z',
    });
    const storedWish2 = ddb.wishes.get('wish-2');
    assert.equal(storedWish2?.city, 'Unknown');
    assert.equal(storedWish2?.childAge, 9);
    assert.equal(storedWish2?.giftIdea, 'Sketchbook set');
    assert.equal(storedWish2?.giftPrice, 450);
  });
});
