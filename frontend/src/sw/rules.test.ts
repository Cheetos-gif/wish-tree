import { describe, expect, it } from 'vitest';
import { fetchPlan, parsePush, precacheList, safeAppPath } from './rules';

const ORIGIN = 'https://wish-tree.example';
const PRECACHE = ['/', '/assets/index-abc.js', '/assets/index-abc.css'];
const get = (url: string, mode = 'cors') => ({ method: 'GET', url, mode });

describe('fetchPlan', () => {
  it.each([
    ['a built script', get(`${ORIGIN}/assets/index-abc.js`), 'asset'],
    ['a page load', get(`${ORIGIN}/ngo/wishes`, 'navigate'), 'page'],
    ['the API on another origin', get('https://api.example/me/wishes'), 'pass'],
    ['the offline API proxy', get(`${ORIGIN}/api/me/wishes`), 'pass'],
    ['a redacted image', get('https://cdn.example/redacted/w1.jpg', 'no-cors'), 'pass'],
    [
      'a presigned original letter',
      get('https://letters.s3.amazonaws.com/u/1.jpg?X-Amz-Signature=x', 'no-cors'),
      'pass',
    ],
    ['an asset with a query', get(`${ORIGIN}/assets/index-abc.js?v=1`), 'pass'],
    ['a file not in this build', get(`${ORIGIN}/assets/old-123.js`), 'pass'],
    ['a POST', { method: 'POST', url: `${ORIGIN}/assets/index-abc.js`, mode: 'cors' }, 'pass'],
    ['a page load on another site', get('https://evil.example/', 'navigate'), 'pass'],
  ])('%s: %s', (_name, req, plan) => {
    expect(fetchPlan(req, ORIGIN, PRECACHE)).toBe(plan);
  });
});

describe('precacheList', () => {
  it('keeps the shell and built scripts and styles, nothing else', () => {
    expect(
      precacheList([
        'index.html',
        'sw.js',
        'assets/index-abc.js',
        'assets/index-abc.css',
        'assets/inter-latin.woff2',
        'assets/index-abc.js.map',
        'favicon.svg',
      ]),
    ).toEqual(['/', '/assets/index-abc.css', '/assets/index-abc.js']);
  });
});

describe('safeAppPath', () => {
  it.each([
    ['/ngo/wishes/w1/review', '/ngo/wishes/w1/review'],
    ['/wishes/w1/status?x=1#top', '/wishes/w1/status?x=1#top'],
    ['https://evil.example/', '/'],
    ['//evil.example/', '/'],
    ['/\t/evil.example', '/'],
    ['/\\evil.example', '/'],
    ['javascript:alert(1)', '/'],
    ['', '/'],
    [42, '/'],
    [undefined, '/'],
  ])('%j -> %s', (raw, want) => {
    expect(safeAppPath(raw, ORIGIN)).toBe(want);
  });
});

describe('parsePush', () => {
  it('reads the backend payload', () => {
    const raw = JSON.stringify({
      title: 'A letter is ready to check',
      body: 'Open Wish Tree to review it.',
      url: '/ngo/wishes/w1/review',
      tag: 'letterReady:w1',
    });
    expect(parsePush(raw, ORIGIN)).toEqual({
      title: 'A letter is ready to check',
      body: 'Open Wish Tree to review it.',
      url: '/ngo/wishes/w1/review',
      tag: 'letterReady:w1',
    });
  });

  it('never links off the site', () => {
    const raw = JSON.stringify({ title: 'x', body: 'y', url: 'https://evil.example/' });
    expect(parsePush(raw, ORIGIN).url).toBe('/');
  });

  it.each([null, '', 'not json', '"a string"', 'null', '{}'])(
    'still shows a plain notification for %j',
    (raw) => {
      const msg = parsePush(raw, ORIGIN);
      expect(msg.title).toBe('Wish Tree');
      expect(msg.url).toBe('/');
    },
  );
});
