import { describe, expect, it, vi } from 'vitest';
import { uploadForm } from '../test/fixtures';
import { API, fakeApi } from '../test/render';
import { createApiClient } from './client';
import { ApiFailure, errorKey } from './errors';
import { ImagePrepError, fitWithin, type PreparePhoto } from './imagePrep';
import { MAX_UPLOAD_BYTES, checkPhoto, uploadPhoto, type Transport } from './upload';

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

describe('fitWithin', () => {
  it.each([
    [3000, 2000, 2048, 1365],
    [2000, 3000, 1365, 2048],
    [4032, 3024, 2048, 1536],
    [2048, 2048, 2048, 2048],
    [300, 200, 300, 200],
    [9000, 1, 2048, 1],
  ])('%d x %d -> %d x %d', (w, h, ww, wh) => {
    expect(fitWithin(w, h)).toEqual({ width: ww, height: wh });
  });
});

describe('uploadPhoto', () => {
  const setup = (maxBytes = MAX_UPLOAD_BYTES) => {
    const api = fakeApi({ 'POST /upload-url': () => ({ data: { ...uploadForm(1), maxBytes } }) });
    const client = createApiClient({ baseUrl: API, getToken: async () => 't', fetch: api.fetch });
    const transport = vi.fn<Transport>(async () => undefined);
    return { client, calls: api.calls, transport };
  };
  const prepared = new Blob(['prepared jpeg'], { type: 'image/jpeg' });

  it('sends the prepared JPEG, and asks for a JPEG form even when a PNG was picked', async () => {
    const { client, calls, transport } = setup();
    const prepare = vi.fn<PreparePhoto>(async () => prepared);
    const png = file('image/png', 5000);

    await uploadPhoto(client, png, { transport, prepare });

    expect(prepare).toHaveBeenCalledWith(png);
    expect(calls.map((c) => c.body)).toEqual([{ contentType: 'image/jpeg', purpose: 'letter' }]);
    expect(transport.mock.calls[0]?.[1]).toBe(prepared);
  });

  it('asks for no form and sends nothing when the photo cannot be prepared', async () => {
    const { client, calls, transport } = setup();
    const prepare: PreparePhoto = async () => {
      throw new ImagePrepError('The photo could not be decoded');
    };

    const err = await uploadPhoto(client, file('image/jpeg', 10), { transport, prepare }).catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(ImagePrepError);
    expect(errorKey(err)).toBe('errors.photoUnreadable');
    expect(calls).toHaveLength(0);
    expect(transport).not.toHaveBeenCalled();
  });

  it('checks the prepared photo, not the picked file, against the form cap', async () => {
    const { client, transport } = setup(prepared.size - 1);

    const err = await uploadPhoto(client, file('image/jpeg', 10), {
      transport,
      prepare: async () => prepared,
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiFailure);
    expect(transport).not.toHaveBeenCalled();
  });
});
