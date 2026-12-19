import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import jpegJs from 'jpeg-js';
import { PNG } from 'pngjs';
import { createHandler, handler } from '../../pipeline';
import { deriveWishId } from '../keys';
import { createLogger } from '../logger';
import {
  createCaptureSink,
  createMockBedrockClient,
  createMockDynamoDocClient,
  createMockRekognitionClient,
  createMockS3Client,
  createRgbaBuffer,
  encodeJpeg,
  encodePngWithText,
  encodeUprightAsOrientation6Raw,
  getPixel,
  hasJpegApp1,
  hasPngMetadataChunks,
  injectExifOrientation,
  lumaStdDevInRect,
  makeLambdaContext,
  makeS3Event,
  makeTestConfig,
  makeTestNgo,
  paintHighContrastPattern,
  paintRect,
} from './_helpers';

describe('pipeline handler integration', () => {
  it('exports default Lambda handler function without requiring env vars at module import time', () => {
    assert.equal(typeof handler, 'function');
  });

  it('Scenario 1: processes English handwritten letter into PendingReview with normalized city and concurrent steps', async () => {
    const width = 100;
    const height = 100;
    const rgba = createRgbaBuffer(width, height, [240, 240, 240, 255]);
    paintHighContrastPattern(rgba, width, 30, 30, 60, 60);
    const letterJpeg = injectExifOrientation(encodeJpeg(width, height, rgba), 1, 'MM');

    const uploadId = '550e8400-e29b-41d4-a716-446655440010';
    const key = `letters/ngo-hope/${uploadId}.jpg`;
    const s3 = createMockS3Client({
      objects: { [`wish-tree-letters/${key}`]: letterJpeg },
    });
    const bedrock = createMockBedrockClient([
      {
        type: 'text',
        text: JSON.stringify({
          wishText: 'I would like a red bicycle to ride to school.',
          childAge: 9,
          giftIdea: 'Red bicycle',
          giftPrice: 3200,
          language: 'en',
          detectedPiiCategories: ['child_name', 'school'],
        }),
      },
    ]);
    const rekognition = createMockRekognitionClient([
      { BoundingBox: { Left: 0.3, Top: 0.3, Width: 0.3, Height: 0.3 } },
    ]);
    const ddb = createMockDynamoDocClient({
      ngos: { 'ngo-hope': makeTestNgo({ ngoId: 'ngo-hope', city: '  new   delhi' }) },
    });
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
      now: () => new Date('2026-06-01T12:00:00.000Z'),
      clients: {
        s3: s3.client,
        bedrock: bedrock.client,
        rekognition: rekognition.client,
        dynamodbDoc: ddb.client,
      },
    });

    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});

    const storedImage = s3.storedObjects.get(`wish-tree-redacted/wishes/ngo-hope/${uploadId}.jpg`);
    assert.ok(storedImage);
    assert.equal(storedImage.contentType, 'image/jpeg');
    assert.equal(hasJpegApp1(storedImage.body), false);
    const decoded = jpegJs.decode(storedImage.body, { useTArray: true });
    assert.ok(lumaStdDevInRect(decoded.data, width, 34, 34, 56, 56) < 30);

    const wish = ddb.wishes.get(uploadId);
    assert.ok(wish);
    assert.equal(wish.status, 'PendingReview');
    assert.equal(wish.ngoId, 'ngo-hope');
    assert.equal(wish.city, 'New Delhi');
    assert.equal(wish.wishText, 'I would like a red bicycle to ride to school.');
    assert.equal(wish.childAge, 9);
    assert.equal(wish.giftIdea, 'Red bicycle');
    assert.equal(wish.giftPrice, 3200);
    assert.equal(wish.originalImageKey, key);
    assert.equal(wish.redactedImageUrl, `https://cdn.example.net/wishes/ngo-hope/${uploadId}.jpg`);
    assert.equal(wish.createdAt, '2026-06-01T12:00:00.000Z');
  });

  it('Scenario 1a: creates an empty PendingReview wish for manual entry when the AI extraction fails', async () => {
    const width = 100;
    const height = 100;
    const rgba = createRgbaBuffer(width, height, [240, 240, 240, 255]);
    const letterJpeg = encodeJpeg(width, height, rgba);
    const uploadId = '550e8400-e29b-41d4-a716-446655440011';
    const key = `letters/ngo-hope/${uploadId}.jpg`;
    const s3 = createMockS3Client({
      objects: { [`wish-tree-letters/${key}`]: letterJpeg },
    });
    const rekognition = createMockRekognitionClient([]);
    const ddb = createMockDynamoDocClient({
      ngos: { 'ngo-hope': makeTestNgo({ ngoId: 'ngo-hope', city: 'Pune' }) },
    });
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
      now: () => new Date('2026-06-01T12:00:00.000Z'),
      clients: { s3: s3.client, rekognition: rekognition.client, dynamodbDoc: ddb.client },
      services: {
        extractWish: async () => {
          throw Object.assign(new Error('Operation not allowed'), { name: 'ValidationException' });
        },
      },
    });

    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});

    const wish = ddb.wishes.get(uploadId);
    assert.ok(wish);
    assert.equal(wish.status, 'PendingReview');
    assert.equal(wish.wishText, '');
    assert.equal(wish.city, 'Pune');
    assert.equal(wish.originalImageKey, key);
    assert.ok(s3.storedObjects.get(`wish-tree-redacted/wishes/ngo-hope/${uploadId}.jpg`));
    const logged = capture.allLines.join('\n');
    assert.ok(logged.includes('manual entry'));
    assert.ok(!logged.includes('Operation not allowed'));
  });

  it('Scenario 1b: executes extractWish, redactImage, and getNgo concurrently per letter and supports concurrent handler calls', async () => {
    const started: string[] = [];
    let releaseAll: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      releaseAll = resolve;
    });
    const checkBarrier = (): void => {
      if (started.length === 3 && releaseAll) {
        releaseAll();
      }
    };

    const s3 = createMockS3Client({
      objects: {
        'wish-tree-letters/letters/ngo-1/u1.jpg': Buffer.from('img1'),
        'wish-tree-letters/letters/ngo-1/u2.jpg': Buffer.from('img2'),
      },
    });
    const ddb = createMockDynamoDocClient({
      ngos: { 'ngo-1': makeTestNgo({ ngoId: 'ngo-1', city: 'pune' }) },
    });
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
      clients: { s3: s3.client, dynamodbDoc: ddb.client },
      services: {
        extractWish: async () => {
          started.push('extractWish');
          checkBarrier();
          await gate;
          return {
            wishText: 'Science books',
            language: 'en',
            detectedPiiCategories: [],
          };
        },
        redactImage: async () => {
          started.push('redactImage');
          checkBarrier();
          await gate;
          return {
            buffer: Buffer.from('redacted'),
            contentType: 'image/jpeg',
            facesBlurred: 0,
          };
        },
        getNgo: async (ngoId: string) => {
          started.push('getNgo');
          checkBarrier();
          await gate;
          return makeTestNgo({ ngoId, city: 'pune' });
        },
      },
    });

    await Promise.all([
      run(makeS3Event([{ key: 'letters/ngo-1/u1.jpg' }]), makeLambdaContext(), () => {}),
      run(makeS3Event([{ key: 'letters/ngo-1/u2.jpg' }]), makeLambdaContext(), () => {}),
    ]);

    assert.ok(started.includes('extractWish'));
    assert.ok(started.includes('redactImage'));
    assert.ok(started.includes('getNgo'));
    assert.equal(ddb.wishes.get('u1')?.city, 'Pune');
    assert.equal(ddb.wishes.get('u2')?.city, 'Pune');
  });

  it('Scenario 2: processes Hindi handwritten letter preserving Devanagari/Hinglish wishText', async () => {
    const png = encodePngWithText(48, 48, createRgbaBuffer(48, 48, [255, 255, 255, 255]));
    const key = 'letters/ngo-jaipur/hindi-001.png';
    const s3 = createMockS3Client({
      objects: { [`wish-tree-letters/${key}`]: png },
    });
    const bedrock = createMockBedrockClient([
      {
        type: 'text',
        text: JSON.stringify({
          wishText: 'मुझे चित्रकला के लिए रंग और ड्राइंग कॉपी चाहिए (drawing kit).',
          childAge: 11,
          giftIdea: 'Drawing kit and colors',
          giftPrice: 400,
          language: 'hi',
          detectedPiiCategories: ['child_name', 'address'],
        }),
      },
    ]);
    const rekognition = createMockRekognitionClient([]);
    const ddb = createMockDynamoDocClient({
      ngos: { 'ngo-jaipur': makeTestNgo({ ngoId: 'ngo-jaipur', city: 'jaipur' }) },
    });
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
      clients: {
        s3: s3.client,
        bedrock: bedrock.client,
        rekognition: rekognition.client,
        dynamodbDoc: ddb.client,
      },
    });

    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});

    const wish = ddb.wishes.get('hindi-001');
    assert.ok(wish);
    assert.equal(wish.status, 'PendingReview');
    assert.equal(wish.city, 'Jaipur');
    assert.equal(wish.wishText, 'मुझे चित्रकला के लिए रंग और ड्राइंग कॉपी चाहिए (drawing kit).');
    assert.ok(s3.storedObjects.has('wish-tree-redacted/wishes/ngo-jaipur/hindi-001.png'));
  });

  it('Scenario 3: processes thank-you note with face blur and EXIF strip with zero Bedrock or DynamoDB calls', async () => {
    const width = 100;
    const height = 100;
    const rgba = createRgbaBuffer(width, height, [200, 220, 240, 255]);
    paintHighContrastPattern(rgba, width, 25, 25, 65, 65);
    const pngNote = encodePngWithText(width, height, rgba, {
      Comment: 'Private child photo',
    });

    const key = 'thank-you/ngo-hope/wish-99/note-01.png';
    const s3 = createMockS3Client({
      objects: { [`wish-tree-letters/${key}`]: pngNote },
    });
    const bedrock = createMockBedrockClient([]);
    const rekognition = createMockRekognitionClient([
      { BoundingBox: { Left: 0.25, Top: 0.25, Width: 0.4, Height: 0.4 } },
    ]);
    const ddb = createMockDynamoDocClient();
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
      clients: {
        s3: s3.client,
        bedrock: bedrock.client,
        rekognition: rekognition.client,
        dynamodbDoc: ddb.client,
      },
    });

    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});

    assert.equal(bedrock.commands.length, 0);
    assert.equal(ddb.getCommands.length, 0);
    assert.equal(ddb.putCommands.length, 0);
    assert.equal(rekognition.commands.length, 1);

    const outObj = s3.storedObjects.get('wish-tree-redacted/thank-you/wish-99/note-01.png');
    assert.ok(outObj);
    assert.equal(outObj.contentType, 'image/png');
    assert.equal(hasPngMetadataChunks(outObj.body), false);
    const decoded = PNG.sync.read(outObj.body);
    assert.ok(lumaStdDevInRect(decoded.data, width, 30, 30, 60, 60) < 25);
  });

  it('Scenario 4: skips demo-* uploads, unknown prefixes/extensions, and empty uploadId with zero AWS calls', async () => {
    const s3 = createMockS3Client();
    const bedrock = createMockBedrockClient([]);
    const rekognition = createMockRekognitionClient([]);
    const ddb = createMockDynamoDocClient();
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
      clients: {
        s3: s3.client,
        bedrock: bedrock.client,
        rekognition: rekognition.client,
        dynamodbDoc: ddb.client,
      },
    });

    await run(
      makeS3Event([
        { key: 'letters/ngo-hope/demo-001.jpg' },
        { key: 'thank-you/ngo-hope/wish-1/demo-note.png' },
        { key: 'letters/ngo-hope/.jpg' },
        { key: 'letters/ngo-hope/doc.pdf' },
        { key: 'other-prefix/ngo-hope/u1.jpg' },
      ]),
      makeLambdaContext(),
      () => {},
    );

    assert.equal(s3.getCommands.length, 0);
    assert.equal(s3.putCommands.length, 0);
    assert.equal(bedrock.commands.length, 0);
    assert.equal(rekognition.commands.length, 0);
    assert.equal(ddb.getCommands.length, 0);
    assert.equal(ddb.putCommands.length, 0);
  });

  it('Scenario 5: decodes URL-encoded S3 keys (+ and %20) properly', async () => {
    const img = encodePngWithText(32, 32, createRgbaBuffer(32, 32, [10, 20, 30, 255]));
    const rawKey = 'letters/ngo%20alpha/wish+upload%2007.png';
    const decodedKey = 'letters/ngo alpha/wish upload 07.png';
    const expectedWishId = deriveWishId('wish upload 07', 'ngo alpha');

    const s3 = createMockS3Client({
      objects: { [`wish-tree-letters/${decodedKey}`]: img },
    });
    const bedrock = createMockBedrockClient([
      {
        type: 'text',
        text: JSON.stringify({
          wishText: 'Color pencils set',
          language: 'en',
          detectedPiiCategories: [],
        }),
      },
    ]);
    const rekognition = createMockRekognitionClient([]);
    const ddb = createMockDynamoDocClient({
      ngos: { 'ngo alpha': makeTestNgo({ ngoId: 'ngo alpha', city: 'chennai' }) },
    });
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
      clients: {
        s3: s3.client,
        bedrock: bedrock.client,
        rekognition: rekognition.client,
        dynamodbDoc: ddb.client,
      },
    });

    await run(makeS3Event([{ key: rawKey }]), makeLambdaContext(), () => {});

    assert.equal(s3.getCommands[0]?.input.Key, decodedKey);
    assert.ok(s3.storedObjects.has('wish-tree-redacted/wishes/ngo alpha/wish upload 07.png'));
    const wish = ddb.wishes.get(expectedWishId);
    assert.ok(wish);
    assert.equal(wish.originalImageKey, decodedKey);
    assert.equal(wish.city, 'Chennai');
  });

  it('Scenario 6: handles rotated EXIF JPEG end-to-end and outputs upright face-blurred image with EXIF stripped', async () => {
    const uprightW = 120;
    const uprightH = 80;
    const upright = createRgbaBuffer(uprightW, uprightH, [40, 150, 210, 255]);
    paintHighContrastPattern(upright, uprightW, 76, 16, 108, 48);
    paintRect(upright, uprightW, 8, 8, 24, 24, [220, 30, 30, 255]);
    const coded = encodeUprightAsOrientation6Raw(upright, uprightW, uprightH);
    const rotatedJpeg = injectExifOrientation(
      encodeJpeg(coded.width, coded.height, coded.data, 95),
      6,
      'MM',
    );

    const key = 'letters/ngo-hope/rotated-01.jpg';
    const s3 = createMockS3Client({
      objects: { [`wish-tree-letters/${key}`]: rotatedJpeg },
    });
    const bedrock = createMockBedrockClient([
      {
        type: 'text',
        text: JSON.stringify({
          wishText: 'Winter sweater',
          language: 'en',
          detectedPiiCategories: [],
        }),
      },
    ]);
    const rekognition = createMockRekognitionClient([
      {
        BoundingBox: {
          Left: 76 / uprightW,
          Top: 16 / uprightH,
          Width: 32 / uprightW,
          Height: 32 / uprightH,
        },
      },
    ]);
    const ddb = createMockDynamoDocClient({
      ngos: { 'ngo-hope': makeTestNgo({ ngoId: 'ngo-hope', city: 'shimla' }) },
    });
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
      clients: {
        s3: s3.client,
        bedrock: bedrock.client,
        rekognition: rekognition.client,
        dynamodbDoc: ddb.client,
      },
    });

    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});

    const stored = s3.storedObjects.get('wish-tree-redacted/wishes/ngo-hope/rotated-01.jpg');
    assert.ok(stored);
    assert.equal(hasJpegApp1(stored.body), false);
    const decoded = jpegJs.decode(stored.body, { useTArray: true });
    assert.equal(decoded.width, uprightW);
    assert.equal(decoded.height, uprightH);
    assert.ok(lumaStdDevInRect(decoded.data, uprightW, 80, 20, 104, 44) < 30);
    const [r, g, b] = getPixel(decoded.data, uprightW, 16, 16);
    assert.ok(r > 170 && g < 80 && b < 80);
  });

  it('Scenario 7: strips Bedrock markdown fences and omits missing optional fields from DynamoDB item', async () => {
    const png = encodePngWithText(32, 32, createRgbaBuffer(32, 32, [200, 200, 200, 255]));
    const key = 'letters/ngo-hope/fenced-01.png';
    const s3 = createMockS3Client({
      objects: { [`wish-tree-letters/${key}`]: png },
    });
    const bedrock = createMockBedrockClient([
      {
        type: 'text',
        text: '```json\n{"wishText":"Warm blanket","childAge":null,"giftIdea":null,"giftPrice":null,"language":"en","detectedPiiCategories":[]}\n```',
      },
    ]);
    const rekognition = createMockRekognitionClient([]);
    const ddb = createMockDynamoDocClient({
      ngos: { 'ngo-hope': makeTestNgo({ ngoId: 'ngo-hope', city: 'delhi' }) },
    });
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
      clients: {
        s3: s3.client,
        bedrock: bedrock.client,
        rekognition: rekognition.client,
        dynamodbDoc: ddb.client,
      },
    });

    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});

    const wish = ddb.wishes.get('fenced-01');
    assert.ok(wish);
    assert.equal(wish.wishText, 'Warm blanket');
    assert.equal('childAge' in wish, false);
    assert.equal('giftIdea' in wish, false);
    assert.equal('giftPrice' in wish, false);
  });

  it('Scenario 8: handles duplicate S3 trigger idempotently without overwriting existing wish', async () => {
    const png = encodePngWithText(32, 32, createRgbaBuffer(32, 32, [100, 120, 140, 255]));
    const key = 'letters/ngo-hope/dup-001.png';
    const s3 = createMockS3Client({
      objects: { [`wish-tree-letters/${key}`]: png },
    });
    const bedrock = createMockBedrockClient([
      {
        type: 'text',
        text: JSON.stringify({
          wishText: 'First extracted wish',
          language: 'en',
          detectedPiiCategories: [],
        }),
      },
      {
        type: 'text',
        text: JSON.stringify({
          wishText: 'Second trigger must not overwrite',
          language: 'en',
          detectedPiiCategories: [],
        }),
      },
    ]);
    const rekognition = createMockRekognitionClient([]);
    const ddb = createMockDynamoDocClient({
      ngos: { 'ngo-hope': makeTestNgo({ ngoId: 'ngo-hope', city: 'kochi' }) },
    });
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
      clients: {
        s3: s3.client,
        bedrock: bedrock.client,
        rekognition: rekognition.client,
        dynamodbDoc: ddb.client,
      },
    });

    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});
    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});

    assert.equal(ddb.putCommands.length, 2);
    assert.equal(ddb.wishes.get('dup-001')?.wishText, 'First extracted wish');
  });

  it('Scenario 9: never logs PII, raw wish text, emails, or presigned URL signatures across happy and error paths', async () => {
    const pii = {
      childName: 'Aarav Sharma',
      school: 'Sunshine Public School',
      address: '42 Lotus Lane',
      email: 'parent@example.org',
      wishText: 'Please buy me a red bicycle for Diwali',
      signature: 'secretSignatureToken987',
    };

    const png = encodePngWithText(32, 32, createRgbaBuffer(32, 32, [150, 160, 170, 255]));
    const s3 = createMockS3Client({
      objects: {
        'wish-tree-letters/letters/ngo-hope/ok-1.png': png,
        'wish-tree-letters/letters/ngo-hope/fail-bedrock.png': png,
      },
      onGet: async (_bucket, key) => {
        if (key.endsWith('fail-s3.png')) {
          throw new Error(
            `Access denied for https://bucket.s3.amazonaws.com/x?X-Amz-Signature=${pii.signature} contact ${pii.email}`,
          );
        }
        return undefined;
      },
    });

    const bedrock = createMockBedrockClient((cmd) => {
      void cmd;
      if (bedrock.commands.length === 1) {
        return JSON.stringify({
          wishText: pii.wishText,
          language: 'en',
          detectedPiiCategories: ['child_name', 'school', 'address'],
        });
      }
      throw Object.assign(
        new Error(`Bad request mentioning ${pii.childName} at ${pii.school}, ${pii.address}`),
        { name: 'ValidationException' },
      );
    });

    const rekognition = createMockRekognitionClient([]);
    const ddb = createMockDynamoDocClient({
      ngos: {
        'ngo-hope': makeTestNgo({
          ngoId: 'ngo-hope',
          name: 'Hope Foundation',
          address: pii.address,
          contactEmail: pii.email,
        }),
      },
    });
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
      clients: {
        s3: s3.client,
        bedrock: bedrock.client,
        rekognition: rekognition.client,
        dynamodbDoc: ddb.client,
      },
    });

    await run(makeS3Event([{ key: 'letters/ngo-hope/ok-1.png' }]), makeLambdaContext(), () => {});

    await assert.rejects(() =>
      run(
        makeS3Event([
          { key: 'letters/ngo-hope/fail-bedrock.png' },
          { key: 'letters/ngo-hope/fail-s3.png' },
        ]),
        makeLambdaContext(),
        () => {},
      ),
    );

    assert.ok(capture.allLines.length > 0);
    const parsedLogs = capture.parseAllJson();
    assert.equal(parsedLogs.length, capture.allLines.length);

    const joined = capture.allLines.join('\n');
    for (const secret of Object.values(pii)) {
      assert.ok(!joined.includes(secret), `PII leaked into logs: ${secret}`);
    }
    assert.ok(!joined.includes('X-Amz-Signature'));
  });

  it('Scenario 10: completes valid records in a partial-failure batch and throws a batch error', async () => {
    const png = encodePngWithText(40, 40, createRgbaBuffer(40, 40, [80, 180, 90, 255]));
    const s3 = createMockS3Client({
      objects: {
        'wish-tree-letters/letters/ngo-hope/good-letter.png': png,
        'wish-tree-letters/thank-you/ngo-hope/wish-77/good-note.png': png,
        'wish-tree-letters/letters/ngo-hope/corrupt-letter.jpg': Buffer.from('corrupt-bytes'),
      },
    });
    const bedrock = createMockBedrockClient([
      {
        type: 'text',
        text: JSON.stringify({
          wishText: 'Geometry box and geometry compass',
          language: 'en',
          detectedPiiCategories: [],
        }),
      },
      {
        type: 'text',
        text: JSON.stringify({
          wishText: 'Should not persist because image redaction fails',
          language: 'en',
          detectedPiiCategories: [],
        }),
      },
    ]);
    const rekognition = createMockRekognitionClient([]);
    const ddb = createMockDynamoDocClient({
      ngos: { 'ngo-hope': makeTestNgo({ ngoId: 'ngo-hope', city: 'bhopal' }) },
    });
    const capture = createCaptureSink();

    const run = createHandler({
      config: makeTestConfig(),
      logger: createLogger(capture.sink),
      clients: {
        s3: s3.client,
        bedrock: bedrock.client,
        rekognition: rekognition.client,
        dynamodbDoc: ddb.client,
      },
    });

    await assert.rejects(
      () =>
        run(
          makeS3Event([
            { key: 'letters/ngo-hope/good-letter.png' },
            { key: 'letters/ngo-hope/corrupt-letter.jpg' },
            { key: 'thank-you/ngo-hope/wish-77/good-note.png' },
          ]),
          makeLambdaContext(),
          () => {},
        ),
      /fail|batch|1/i,
    );

    assert.equal(ddb.wishes.get('good-letter')?.city, 'Bhopal');
    assert.ok(s3.storedObjects.has('wish-tree-redacted/wishes/ngo-hope/good-letter.png'));
    assert.ok(s3.storedObjects.has('wish-tree-redacted/thank-you/wish-77/good-note.png'));
    assert.equal(ddb.wishes.has('corrupt-letter'), false);
    assert.ok(capture.errorLines.length >= 1);
  });

  it('queues one letter-ready push event for a new wish, never for a repeat, and survives a queue failure', async () => {
    const uploadId = '550e8400-e29b-41d4-a716-446655440099';
    const key = `letters/ngo-hope/${uploadId}.jpg`;
    const letterJpeg = encodeJpeg(10, 10, createRgbaBuffer(10, 10, [240, 240, 240, 255]));
    const sent: unknown[] = [];
    let fail = false;
    const sqs = {
      send: async (command: { input: unknown }) => {
        if (fail) throw Object.assign(new Error('queue down'), { name: 'QueueDoesNotExist' });
        sent.push(command.input);
        return {};
      },
    };
    const ddb = createMockDynamoDocClient({
      ngos: { 'ngo-hope': makeTestNgo({ ngoId: 'ngo-hope', city: 'Pune' }) },
    });
    const capture = createCaptureSink();
    const makeRun = (pushQueueUrl?: string) =>
      createHandler({
        config: makeTestConfig(pushQueueUrl ? { pushQueueUrl } : {}),
        logger: createLogger(capture.sink),
        clients: {
          s3: createMockS3Client({ objects: { [`wish-tree-letters/${key}`]: letterJpeg } }).client,
          rekognition: createMockRekognitionClient([]).client,
          dynamodbDoc: ddb.client,
          sqs,
        },
        services: { extractWish: async () => Promise.reject(new Error('skip AI')) },
      });

    await makeRun()(makeS3Event([{ key }]), makeLambdaContext(), () => {});
    assert.equal(sent.length, 0, 'push off: nothing queued');
    ddb.wishes.clear();

    const run = makeRun('https://sqs.example.com/push');
    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});
    assert.deepEqual(sent, [
      {
        QueueUrl: 'https://sqs.example.com/push',
        MessageBody: JSON.stringify({ kind: 'letterReady', ngoId: 'ngo-hope', wishId: uploadId }),
      },
    ]);

    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});
    assert.equal(sent.length, 1, 'a repeat event does not notify again');

    ddb.wishes.clear();
    fail = true;
    await run(makeS3Event([{ key }]), makeLambdaContext(), () => {});
    assert.ok(ddb.wishes.get(uploadId), 'the wish is saved even when the queue fails');
    assert.ok(capture.allLines.join('\n').includes('letter-ready notification'));
    assert.equal(capture.errorLines.length, 0);
  });
});
