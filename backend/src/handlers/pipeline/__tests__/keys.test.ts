import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { deriveWishId, parseS3Key } from '../keys';

describe('parseS3Key', () => {
  it('parses standard letters/{ngoId}/{uploadId}.{ext} keys', () => {
    const parsedJpg = parseS3Key('letters/ngo-hope/550e8400-e29b-41d4-a716-446655440000.jpg');
    assert.deepEqual(parsedJpg, {
      type: 'letter',
      key: 'letters/ngo-hope/550e8400-e29b-41d4-a716-446655440000.jpg',
      ngoId: 'ngo-hope',
      uploadId: '550e8400-e29b-41d4-a716-446655440000',
      ext: 'jpg',
      contentType: 'image/jpeg',
      redactedKey: 'wishes/ngo-hope/550e8400-e29b-41d4-a716-446655440000.jpg',
    });

    const parsedJpeg = parseS3Key('letters/ngo-1/letter-1.JPEG');
    assert.equal(parsedJpeg.type, 'letter');
    if (parsedJpeg.type === 'letter') {
      assert.equal(parsedJpeg.ext, 'jpeg');
      assert.equal(parsedJpeg.contentType, 'image/jpeg');
      assert.equal(parsedJpeg.redactedKey, 'wishes/ngo-1/letter-1.jpeg');
    }

    const parsedPng = parseS3Key('letters/ngo-1/letter_2.png');
    assert.equal(parsedPng.type, 'letter');
    if (parsedPng.type === 'letter') {
      assert.equal(parsedPng.ext, 'png');
      assert.equal(parsedPng.contentType, 'image/png');
      assert.equal(parsedPng.redactedKey, 'wishes/ngo-1/letter_2.png');
    }
  });

  it('parses thank-you/{ngoId}/{wishId}/{uploadId}.{ext} keys into thank-you/{wishId}/{uploadId}.{ext}', () => {
    const parsed = parseS3Key('thank-you/ngo-hope/wish-123/note_456.png');
    assert.deepEqual(parsed, {
      type: 'thankYou',
      key: 'thank-you/ngo-hope/wish-123/note_456.png',
      ngoId: 'ngo-hope',
      wishId: 'wish-123',
      uploadId: 'note_456',
      ext: 'png',
      contentType: 'image/png',
      redactedKey: 'thank-you/wish-123/note_456.png',
    });
  });

  it('decodes URL-encoded S3 keys (+ and %20)', () => {
    const parsed = parseS3Key('letters/ngo%20one/my+wish%20letter.jpg');
    assert.deepEqual(parsed, {
      type: 'letter',
      key: 'letters/ngo one/my wish letter.jpg',
      ngoId: 'ngo one',
      uploadId: 'my wish letter',
      ext: 'jpg',
      contentType: 'image/jpeg',
      redactedKey: 'wishes/ngo one/my wish letter.jpg',
    });
  });

  it('skips demo-* uploads in both letters/ and thank-you/', () => {
    assert.deepEqual(parseS3Key('letters/ngo-hope/demo-001.jpg'), {
      type: 'skip',
      key: 'letters/ngo-hope/demo-001.jpg',
      reason: 'demo_upload',
    });

    assert.deepEqual(parseS3Key('thank-you/ngo-hope/wish-1/demo-note.png'), {
      type: 'skip',
      key: 'thank-you/ngo-hope/wish-1/demo-note.png',
      reason: 'demo_upload',
    });

    assert.deepEqual(parseS3Key('thank-you/ngo-hope/demo-wish-1/note-1.jpg'), {
      type: 'skip',
      key: 'thank-you/ngo-hope/demo-wish-1/note-1.jpg',
      reason: 'demo_upload',
    });
  });

  it('skips unknown prefixes, unsupported extensions, malformed keys, and invalid thank-you IDs', () => {
    const cases: ReadonlyArray<{ raw: string; reason: string }> = [
      { raw: 'wishes/ngo-hope/u1.jpg', reason: 'unsupported_prefix' },
      { raw: 'uploads/ngo-hope/u1.jpg', reason: 'unsupported_prefix' },
      { raw: 'letters/ngo-hope/nested/u1.jpg', reason: 'unsupported_prefix' },
      { raw: 'just-a-file.jpg', reason: 'unsupported_prefix' },
      { raw: 'letters/ngo-hope/u1.gif', reason: 'unsupported_extension' },
      { raw: 'letters/ngo-hope/u1.webp', reason: 'unsupported_extension' },
      { raw: 'thank-you/ngo-hope/w1/u1.pdf', reason: 'unsupported_extension' },
      { raw: 'letters/ngo-hope/.jpg', reason: 'malformed_key' },
      { raw: 'letters/ngo-hope/noextension', reason: 'malformed_key' },
      { raw: 'letters//u1.jpg', reason: 'malformed_key' },
      { raw: 'letters/../u1.jpg', reason: 'malformed_key' },
      { raw: 'thank-you/ngo-hope/w1/.png', reason: 'malformed_key' },
      { raw: 'letters/ngo-hope/%E0%A4%A.jpg', reason: 'malformed_key' },
      { raw: 'thank-you/ngo-hope/bad$wish/u1.jpg', reason: 'invalid_identifier' },
      { raw: 'thank-you/ngo-hope/w1/bad$upload.jpg', reason: 'invalid_identifier' },
    ];

    for (const tc of cases) {
      const result = parseS3Key(tc.raw);
      assert.equal(result.type, 'skip', `Expected skip for ${tc.raw}`);
      if (result.type === 'skip') {
        assert.equal(result.reason, tc.reason, `Wrong skip reason for ${tc.raw}`);
      }
    }
  });
});

describe('deriveWishId', () => {
  it('returns valid identifier uploadIds directly', () => {
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    assert.equal(deriveWishId(uuid, 'ngo-hope'), uuid);
    assert.equal(deriveWishId('upload_123-ABC', 'ngo-hope'), 'upload_123-ABC');
  });

  it('hashes non-identifier uploadIds (such as spaces from URL decoding) deterministically', () => {
    const derived = deriveWishId('my wish letter', 'ngo one');
    const expected = createHash('sha256')
      .update('ngo one/my wish letter')
      .digest('hex')
      .slice(0, 32);
    assert.equal(derived, expected);
    assert.match(derived, /^[A-Za-z0-9_-]{1,64}$/);
    assert.equal(deriveWishId('my wish letter', 'ngo one'), derived);
  });
});
