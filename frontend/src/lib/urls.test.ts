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
    ['/wishes/w1#top', '/wishes/w1#top'],
    // An encoded tab is just text in the path: it stays on this site.
    ['/%09/evil.com', '/%09/evil.com'],
    ['//evil.com', null],
    ['/\\evil.com', null],
    ['https://evil.com', null],
    ['javascript:alert(1)', null],
    ['wishes', null],
    [null, null],
    [undefined, null],
    ['', null],
  ])('%s -> %s', (raw, want) => {
    expect(safeNextPath(raw)).toBe(want);
  });

  // Browsers drop tab, newline and carriage return from a URL, so "/\t/evil.com" is read as
  // "//evil.com" and leaves the site.
  it.each([
    ['tab', '/\t/evil.com'],
    ['newline', '/\n/evil.com'],
    ['carriage return', '/\r/evil.com'],
    ['tab after a slash', '//\tevil.com'],
    ['NUL', '/\u0000/evil.com'],
    ['unit separator', '/a\u001fb'],
    ['DEL', '/a\u007fb'],
  ])('rejects a %s', (_name, raw) => {
    expect(safeNextPath(raw)).toBeNull();
  });

  it('rejects a path that the browser turns into another site', () => {
    // "/./" is removed, leaving "//evil.com".
    expect(safeNextPath('/.//evil.com')).toBeNull();
  });

  it('never returns a value that leaves this site', () => {
    const here = window.location.origin;
    for (const raw of ['/a', '/a/../b', '/a?next=//evil.com', '/#//evil.com']) {
      const path = safeNextPath(raw);
      expect(path).not.toBeNull();
      expect(new URL(path as string, here).origin).toBe(here);
    }
  });
});
