import { describe, expect, it } from 'vitest';
import { keyBytes, kindsFor, readRecord, subscriptionInput, writeRecord } from './push';

describe('keyBytes', () => {
  it('decodes a base64url VAPID key', () => {
    // 0xfb 0xff 0xbf: "+/+/" in base64, "-_-_" in base64url.
    expect(Array.from(keyBytes('-_-_'))).toEqual([0xfb, 0xff, 0xbf]);
    expect(keyBytes('B' + 'A'.repeat(86))).toHaveLength(65);
  });
});

describe('kindsFor', () => {
  it('gives each group its own kinds', () => {
    expect(kindsFor(['donor'])).toEqual(['giftReceived', 'delivered']);
    expect(kindsFor(['ngo'], 'ngo-1')).toEqual(['letterReady', 'wishClaimed']);
  });

  it('gives NGO staff without an NGO nothing, as the API does', () => {
    expect(kindsFor(['ngo'])).toEqual([]);
  });
});

describe('subscriptionInput', () => {
  it('sends only the endpoint, keys, kinds and language', () => {
    const json = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      expirationTime: null,
      keys: { p256dh: 'p', auth: 'a' },
    };
    expect(subscriptionInput(json, ['delivered'], 'hi')).toEqual({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { p256dh: 'p', auth: 'a' },
      kinds: ['delivered'],
      language: 'hi',
    });
  });

  it('refuses a subscription without keys', () => {
    expect(() => subscriptionInput({ endpoint: 'https://x' }, [], 'en')).toThrow();
  });
});

describe('device record', () => {
  it('round-trips and ignores junk', () => {
    expect(readRecord()).toBeNull();
    writeRecord({
      owner: 'u1',
      subscriptionId: 'a'.repeat(32),
      kinds: ['delivered'],
      language: 'en',
    });
    expect(readRecord()?.owner).toBe('u1');
    localStorage.setItem('wishtree.push', '{"owner":1}');
    expect(readRecord()).toBeNull();
    localStorage.setItem('wishtree.push', 'not json');
    expect(readRecord()).toBeNull();
    writeRecord(null);
    expect(localStorage.getItem('wishtree.push')).toBeNull();
  });
});
