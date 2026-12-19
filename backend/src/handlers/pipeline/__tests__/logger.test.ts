import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLogger, scrubPii } from '../logger';
import { createCaptureSink } from './_helpers';

describe('scrubPii', () => {
  it('replaces sensitive keys recursively regardless of casing, underscores, or hyphens', () => {
    const scrubbed = scrubPii({
      wishId: 'wish-1',
      childName: 'Aarav Sharma',
      child_name: 'Riya Verma',
      'wish-text': 'Please send me a bicycle',
      wishText: 'Secret wish text',
      nested: {
        schoolName: 'Sunshine Public School',
        home_address: '42 Lotus Lane',
        phoneNumber: '+91-9876543210',
        presigned_url: 'https://bucket.s3.amazonaws.com/a.jpg?X-Amz-Signature=secret',
        safeCount: 3,
      },
      items: [{ donorName: 'Jane', ok: true }],
    }) as Record<string, unknown>;

    assert.equal(scrubbed.wishId, 'wish-1');
    assert.equal(scrubbed.childName, '[redacted]');
    assert.equal(scrubbed.child_name, '[redacted]');
    assert.equal(scrubbed['wish-text'], '[redacted]');
    assert.equal(scrubbed.wishText, '[redacted]');

    const nested = scrubbed.nested as Record<string, unknown>;
    assert.equal(nested.schoolName, '[redacted]');
    assert.equal(nested.home_address, '[redacted]');
    assert.equal(nested.phoneNumber, '[redacted]');
    assert.equal(nested.presigned_url, '[redacted]');
    assert.equal(nested.safeCount, 3);

    const items = scrubbed.items as Array<Record<string, unknown>>;
    assert.equal(items[0]?.donorName, '[redacted]');
    assert.equal(items[0]?.ok, true);
  });

  it('scrubs email addresses and AWS presigned query strings from strings and Errors', () => {
    const rawUrl =
      'Failed fetching https://bucket.s3.ap-south-1.amazonaws.com/letters/a.jpg?foo=1&X-Amz-Algorithm=AWS4&X-Amz-Signature=deadbeef123 for parent@example.org';
    const scrubbedStr = scrubPii(rawUrl);
    assert.equal(typeof scrubbedStr, 'string');
    assert.ok(!String(scrubbedStr).includes('deadbeef123'));
    assert.ok(!String(scrubbedStr).includes('X-Amz-Signature'));
    assert.ok(!String(scrubbedStr).includes('parent@example.org'));
    assert.ok(String(scrubbedStr).includes('[email]'));
    assert.ok(String(scrubbedStr).includes('?[redacted-query]'));

    const err = Object.assign(new Error(rawUrl), { code: 'AccessDenied' });
    const scrubbedErr = scrubPii(err) as Record<string, unknown>;
    assert.equal(scrubbedErr.name, 'Error');
    assert.equal(scrubbedErr.code, 'AccessDenied');
    assert.ok(!String(scrubbedErr.message).includes('deadbeef123'));
    assert.ok(!String(scrubbedErr.message).includes('parent@example.org'));
  });
});

describe('createLogger', () => {
  it('emits single-line valid JSON to log/error sinks with all PII scrubbed', () => {
    const capture = createCaptureSink();
    const logger = createLogger(capture.sink);

    logger.info('Processed letter for ngo-1', {
      ngoId: 'ngo-1',
      wishText: 'I want a red bicycle from Santa',
      childName: 'Aarav',
      note: 'Contact parent@example.org',
    });

    logger.warn('Skipped upload', {
      key: 'letters/ngo-1/demo-1.jpg',
      presignedUrl: 'https://s3.amazonaws.com/x?X-Amz-Signature=topsecret',
    });

    logger.error('Failed request for ngo-1', {
      error: new Error(
        'Upload failed for child@example.org at https://s3.amazonaws.com/obj?X-Amz-Signature=sig999',
      ),
      rawResponse: '{"wishText":"raw leaked wish"}',
    });

    assert.equal(capture.logLines.length, 2);
    assert.equal(capture.errorLines.length, 1);

    for (const line of capture.allLines) {
      assert.ok(!line.includes('\n'), 'Log line must be single-line JSON');
      const parsed = JSON.parse(line) as Record<string, unknown>;
      assert.ok(typeof parsed.level === 'string');
      assert.ok(typeof parsed.timestamp === 'string');
      assert.ok(typeof parsed.message === 'string');
    }

    const joined = capture.allLines.join('\n');
    for (const forbidden of [
      'Aarav',
      'I want a red bicycle',
      'parent@example.org',
      'child@example.org',
      'topsecret',
      'sig999',
      'X-Amz-Signature',
      'raw leaked wish',
    ]) {
      assert.ok(!joined.includes(forbidden), `Forbidden string leaked into logs: ${forbidden}`);
    }
  });
});
