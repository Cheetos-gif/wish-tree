import { describe, expect, it } from 'vitest';
import { MAX_UPLOAD_BYTES, checkPhoto } from './upload';

const file = (type: string, size: number) => {
  const f = new File(['x'], 'f', { type });
  Object.defineProperty(f, 'size', { value: size });
  return f;
};

describe('checkPhoto', () => {
  it.each([
    ['image/jpeg', 1000, null],
    ['image/png', MAX_UPLOAD_BYTES, null],
    ['image/png', MAX_UPLOAD_BYTES + 1, 'tooBig'],
    ['image/heic', 1000, 'wrongType'],
    ['image/svg+xml', 1000, 'wrongType'],
    ['', 1000, 'wrongType'],
  ])('%s, %d bytes -> %s', (type, size, want) => {
    expect(checkPhoto(file(type, size))).toBe(want);
  });
});
