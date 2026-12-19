import { describe, expect, it } from 'vitest';
import { cdnImageUrl, letterImageUrl, safeNextPath } from './urls';

const CDN = 'https://d111.cloudfront.net';

describe('cdnImageUrl', () => {
  it.each([
    ['https://d111.cloudfront.net/wishes/a.png', 'https://d111.cloudfront.net/wishes/a.png'],
    ['http://d111.cloudfront.net/wishes/a.png', null],
    ['https://d111.cloudfront.net.evil.com/a.png', null],
    ['https://evil.com/?u=https://d111.cloudfront.net/a.png', null],
    ['javascript:alert(1)', null],
    ['data:image/png;base64,AAAA', null],
    ['//d111.cloudfront.net/a.png', null],
    // The offline dev server's local CDN is never accepted outside it.
    ['http://localhost:5173/cdn/wishes/a.png', null],
    ['', null],
    [undefined, null],
  ])('%s -> %s', (raw, want) => {
    expect(cdnImageUrl(raw, CDN)).toBe(want);
  });

  it('shows nothing when no CDN is configured', () => {
    expect(cdnImageUrl('https://d111.cloudfront.net/a.png', '')).toBeNull();
  });
});

describe('letterImageUrl', () => {
  it.each([
    ['https://b.s3.ap-south-1.amazonaws.com/letters/x.jpg?X-Amz-Signature=1', true],
    ['https://b.s3.amazonaws.com/letters/x.jpg', true],
    ['https://b.s3-ap-south-1.amazonaws.com/letters/x.jpg', true],
    ['http://b.s3.ap-south-1.amazonaws.com/x.jpg', false],
    ['https://b.s3.ap-south-1.amazonaws.com.evil.com/x.jpg', false],
    ['https://evil.com/b.s3.amazonaws.com/x.jpg', false],
    ['https://d111.cloudfront.net/x.jpg', false],
    ['http://localhost:8333/wish-tree-local-letters/letters/a.jpg?X-Amz-Signature=1', false],
  ])('%s allowed: %s', (raw, ok) => {
    expect(letterImageUrl(raw) !== null).toBe(ok);
  });
});

describe('safeNextPath', () => {
  it.each([
    ['/wishes/w1', '/wishes/w1'],
    ['/ngo?status=Open', '/ngo?status=Open'],
    ['//evil.com', null],
    ['/\\evil.com', null],
    ['https://evil.com', null],
    ['javascript:alert(1)', null],
    ['wishes', null],
    [null, null],
  ])('%s -> %s', (raw, want) => {
    expect(safeNextPath(raw)).toBe(want);
  });
});
