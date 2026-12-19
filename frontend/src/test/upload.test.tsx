import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ImagePrepError, type PreparePhoto } from '../api/imagePrep';
import type { Transport } from '../api/upload';
import i18n from '../i18n';
import { claimedNgoWish, photo, uploadForm } from './fixtures';
import { expectNoAxeViolations, fakePrepare, makeSession, renderApp } from './render';

const routes = () => {
  let n = 0;
  return { 'POST /upload-url': () => ({ data: uploadForm(++n) }) };
};

describe('uploading letters', () => {
  it('uploads each photo through a presigned form and shows progress', async () => {
    const transport = vi.fn<Transport>(async (_form, _file, onProgress) => {
      onProgress(0.5);
      onProgress(1);
    });
    const { user, calls } = renderApp('/ngo/upload', {
      session: makeSession('ngo'),
      routes: routes(),
      transport,
    });
    const input = await screen.findByLabelText(/Choose photos/);
    await user.upload(input, [photo('letter-a.jpg'), photo('letter-b.png', 'image/png')]);
    expect(screen.getByRole('button', { name: 'Remove letter-a.jpg' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Upload 2 photos' }));

    expect(
      await screen.findByRole('heading', { name: 'All letters uploaded' }),
    ).toBeInTheDocument();
    const forms = calls.filter((c) => c.path === '/upload-url');
    // Both go up as the prepared JPEG, so the PNG asks for a JPEG form too.
    expect(forms.map((c) => c.body)).toEqual([
      { contentType: 'image/jpeg', purpose: 'letter' },
      { contentType: 'image/jpeg', purpose: 'letter' },
    ]);
    expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls[0]?.[0]).toMatchObject({ uploadId: 'u1' });
  });

  it('refuses files that are not photos or are too big, before uploading', async () => {
    const { calls } = renderApp('/ngo/upload', { session: makeSession('ngo'), routes: routes() });
    const input = await screen.findByLabelText(/Choose photos/);
    fireEvent.change(input, {
      target: {
        files: [photo('notes.pdf', 'application/pdf'), photo('huge.jpg', 'image/jpeg', 11e6)],
      },
    });
    expect(await screen.findByText('notes.pdf is not a JPEG or PNG photo.')).toBeInTheDocument();
    expect(screen.getByText(/huge\.jpg is too big/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Upload/ })).toBeNull();
    // Only the menu's push settings check, which every signed-in page makes.
    expect(calls.filter((c) => c.path !== '/push/config')).toHaveLength(0);
  });

  it('keeps a failed photo so it can be tried again', async () => {
    let fail = true;
    const transport: Transport = async () => {
      if (fail) throw new Error('offline');
    };
    const { user } = renderApp('/ngo/upload', {
      session: makeSession('ngo'),
      routes: routes(),
      transport,
    });
    await user.upload(await screen.findByLabelText(/Choose photos/), [photo('letter-a.jpg')]);
    await user.click(screen.getByRole('button', { name: 'Upload 1 photo' }));

    const retry = await screen.findByRole('button', { name: 'Try the failed photos again' });
    expect(screen.getByText(/^Failed/)).toBeInTheDocument();
    fail = false;
    await user.click(retry);
    expect(
      await screen.findByRole('heading', { name: 'All letters uploaded' }),
    ).toBeInTheDocument();
  });

  it('shows a damaged photo as failed, uploads nothing for it, and goes on with the rest', async () => {
    const prepare: PreparePhoto = async (file) => {
      if (file instanceof File && file.name === 'damaged.jpg')
        throw new ImagePrepError('The photo could not be decoded');
      return fakePrepare(file);
    };
    const transport = vi.fn<Transport>(async (_form, _file, onProgress) => onProgress(1));
    const { user, calls } = renderApp('/ngo/upload', {
      session: makeSession('ngo'),
      routes: routes(),
      transport,
      prepare,
    });
    await user.upload(await screen.findByLabelText(/Choose photos/), [
      photo('damaged.jpg'),
      photo('letter-b.jpg'),
    ]);
    await user.click(screen.getByRole('button', { name: 'Upload 2 photos' }));

    expect(
      await screen.findByText(/This photo could not be read\. It may be damaged\./),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'All letters uploaded' })).toBeNull();
    expect(calls.filter((c) => c.path === '/upload-url')).toHaveLength(1);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Try the failed photos again' })).toBeEnabled();
    await expectNoAxeViolations();

    expect(i18n.getFixedT('hi')('errors.photoUnreadable')).toMatch(/^यह फ़ोटो पढ़ी नहीं जा सकी/);
  });
});

describe('uploading a thank-you note', () => {
  it('shows an error for a damaged note photo and uploads nothing', async () => {
    const giftReceived = { ...claimedNgoWish, status: 'GiftReceived' as const };
    const { user, calls } = renderApp(`/ngo/wishes/${giftReceived.wishId}`, {
      session: makeSession('ngo'),
      routes: {
        'GET /ngo/wishes/:wishId': () => ({ data: giftReceived }),
        'POST /upload-url': () => ({ data: uploadForm(1) }),
      },
      prepare: async () => {
        throw new ImagePrepError('The photo could not be decoded');
      },
    });
    await user.upload(await screen.findByLabelText(/Choose note photo/), photo('note.jpg'));

    expect(await screen.findByText(/This photo could not be read/)).toBeInTheDocument();
    expect(calls.filter((c) => c.path === '/upload-url')).toHaveLength(0);
    await expectNoAxeViolations();
  });
});
