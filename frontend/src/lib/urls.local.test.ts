import { describe, expect, it } from 'vitest';
import { cdnImageUrl, letterImageUrl } from './urls';

// The local-unit project sets __LOCAL_WEB_ORIGIN__ to http://localhost:5173 and
// __LOCAL_S3_PUBLIC_ENDPOINT__ to http://localhost:8333.

describe('cdnImageUrl in the offline dev server', () => {
  it.each([
    ['http://localhost:5173/cdn/wishes/demo-01.png', true],
    ['http://localhost:5173/cdn/thank-you/demo-wish-02/note.png', true],
    ['http://localhost:5174/cdn/wishes/a.png', false],
    ['http://127.0.0.1:5173/cdn/wishes/a.png', false],
    ['https://localhost:5173/cdn/wishes/a.png', false],
    ['http://localhost:5173/api/wishes', false],
    ['http://localhost:5173/cdn/', false],
    ['http://localhost:5173/cdn/../api/wishes', false],
    ['http://localhost:5173/cdn/%2e%2e/api', false],
    ['http://localhost:5173/cdn/a%2fb.png', false],
    ['http://user:pw@localhost:5173/cdn/wishes/a.png', false],
    ['http://localhost:8333/wish-tree-local-redacted/wishes/a.png', false],
    ['https://d111.cloudfront.net/wishes/a.png', false],
    ['javascript:alert(1)', false],
    [undefined, false],
  ])('%s allowed: %s', (raw, ok) => {
    expect(cdnImageUrl(raw) !== null).toBe(ok);
  });
});

describe('letterImageUrl in the offline dev server', () => {
  const signed = 'X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=abc';
  it.each([
    [`http://localhost:8333/wish-tree-local-letters/letters/demo-ngo-1/a.jpg?${signed}`, true],
    ['http://localhost:8333/wish-tree-local-letters/letters/demo-ngo-1/a.jpg', false],
    [`http://localhost:8334/wish-tree-local-letters/letters/a.jpg?${signed}`, false],
    [`http://localhost:8333/wish-tree-local-redacted/wishes/a.jpg?${signed}`, false],
    [`http://localhost:8333/wish-tree-local-letters/other/a.jpg?${signed}`, false],
    [`http://localhost:8333/wish-tree-local-letters/letters/../x?${signed}`, false],
    [`http://a:b@localhost:8333/wish-tree-local-letters/letters/a.jpg?${signed}`, false],
    [`http://localhost:5173/wish-tree-local-letters/letters/a.jpg?${signed}`, false],
    [`https://b.s3.amazonaws.com/letters/x.jpg?${signed}`, false],
  ])('%s allowed: %s', (raw, ok) => {
    expect(letterImageUrl(raw) !== null).toBe(ok);
  });
});
