import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { page, pendingWish } from './fixtures';
import { makeSession, renderApp } from './render';

const routes = {
  'GET /ngo/wishes/:wishId': () => ({ data: pendingWish }),
  'PUT /wishes/:wishId/review': ({ body }: { body: unknown }) => ({
    data: { ...pendingWish, ...(body as object) },
  }),
  'POST /wishes/:wishId/approve': () => ({ data: { ...pendingWish, status: 'Open' } }),
  'POST /wishes/:wishId/reject': () => ({ data: { ...pendingWish, status: 'Rejected' } }),
};

describe('reviewing a letter', () => {
  it('shows the original letter next to the redacted card', async () => {
    renderApp('/ngo/wishes/w1/review', { session: makeSession('ngo'), routes });
    const original = await screen.findByRole('img', {
      name: "Original photo of the child's letter",
    });
    expect(original).toHaveAttribute('src', pendingWish.originalLetterUrl);
    expect(screen.getByRole('img', { name: /names and faces hidden/ })).toHaveAttribute(
      'src',
      pendingWish.redactedImageUrl,
    );
    expect(screen.getByText(/Only your NGO can see this photo/)).toBeInTheDocument();
  });

  it('saves edits before publishing', async () => {
    const { user, calls } = renderApp('/ngo/wishes/w1/review', {
      session: makeSession('ngo'),
      routes,
    });
    const city = await screen.findByLabelText('City');
    await user.clear(city);
    await user.type(city, 'Darjeeling');
    await user.click(screen.getByRole('button', { name: 'Publish wish' }));

    expect(await screen.findByText('Published. Donors can see this wish now.')).toBeInTheDocument();
    const writes = calls.filter((c) => c.method !== 'GET');
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([
      'PUT /wishes/w1/review',
      'POST /wishes/w1/approve',
    ]);
    expect(writes[0]?.body).toMatchObject({ city: 'Darjeeling' });
    expect(writes.every((c) => c.auth === 'token-ngo')).toBe(true);
  });

  it('publishes straight away when nothing changed', async () => {
    const { user, calls } = renderApp('/ngo/wishes/w1/review', {
      session: makeSession('ngo'),
      routes,
    });
    await user.click(await screen.findByRole('button', { name: 'Publish wish' }));
    await screen.findByText('Published. Donors can see this wish now.');
    expect(calls.filter((c) => c.method !== 'GET').map((c) => c.path)).toEqual([
      '/wishes/w1/approve',
    ]);
  });

  it('turns a letter down only after a reason and a warning', async () => {
    const { user, calls } = renderApp('/ngo/wishes/w1/review', {
      session: makeSession('ngo'),
      routes,
    });
    await user.click(await screen.findByRole('button', { name: 'Turn down this letter' }));
    const group = screen.getByRole('group', { name: 'Why are you turning it down?' });
    expect(
      screen.getByText("The letter photo will be deleted. You can't undo this."),
    ).toBeVisible();
    const confirm = screen.getByRole('button', { name: 'Turn down' });
    expect(confirm).toBeDisabled();

    await user.click(within(group).getByLabelText("Can't read the letter"));
    await user.click(confirm);

    expect(await screen.findByText('Turned down. The photo has been deleted.')).toBeInTheDocument();
    const reject = calls.find((c) => c.path === '/wishes/w1/reject');
    expect(reject?.body).toEqual({ reason: 'unreadable' });
  });

  it('blocks publishing a wish with no text', async () => {
    const { user, calls } = renderApp('/ngo/wishes/w1/review', {
      session: makeSession('ngo'),
      routes,
    });
    await user.clear(await screen.findByLabelText('Wish, with names removed'));
    await user.click(screen.getByRole('button', { name: 'Publish wish' }));
    expect(screen.getByLabelText('Wish, with names removed')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
  });

  it('asks staff to type the wish when the computer could not read the letter', async () => {
    // What the pipeline writes when AI extraction fails: no text, age, idea or price.
    const unread = {
      ...pendingWish,
      wishText: '',
      childAge: undefined,
      giftIdea: undefined,
      giftPrice: undefined,
    };
    const { user, calls } = renderApp('/ngo/wishes/w1/review', {
      session: makeSession('ngo'),
      routes: { ...routes, 'GET /ngo/wishes/:wishId': () => ({ data: unread }) },
    });

    expect(await screen.findByText(/The computer could not read this letter/)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Wish, with names removed'), 'I would like a football.');
    await user.click(screen.getByRole('button', { name: 'Publish wish' }));

    expect(await screen.findByText('Published. Donors can see this wish now.')).toBeInTheDocument();
    const writes = calls.filter((c) => c.method !== 'GET');
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([
      'PUT /wishes/w1/review',
      'POST /wishes/w1/approve',
    ]);
    expect(writes[0]?.body).toMatchObject({ wishText: 'I would like a football.' });
  });

  it('does not show the manual-entry notice when the computer read the letter', async () => {
    renderApp('/ngo/wishes/w1/review', { session: makeSession('ngo'), routes });
    await screen.findByLabelText('Wish, with names removed');
    expect(screen.queryByText(/The computer could not read this letter/)).not.toBeInTheDocument();
  });

  describe('when the letter is done', () => {
    const second = { ...pendingWish, wishId: 'w2' };
    const withQueue = (queue: (typeof pendingWish)[]) => ({
      ...routes,
      'GET /ngo/wishes': () => page(queue),
    });

    it('"Next letter" opens the next letter waiting for review, not the list', async () => {
      const { user } = renderApp('/ngo/wishes/w1/review', {
        session: makeSession('ngo'),
        // The letter just published may still be in the list; it is never offered again.
        routes: withQueue([pendingWish, second]),
      });
      await user.click(await screen.findByRole('button', { name: 'Publish wish' }));
      const next = await screen.findByRole('link', { name: 'Next letter' });
      expect(next).toHaveAttribute('href', '/ngo/wishes/w2/review');
    });

    it('says so, and goes back to the list, when no other letter is waiting', async () => {
      const { user } = renderApp('/ngo/wishes/w1/review', {
        session: makeSession('ngo'),
        routes: withQueue([pendingWish]),
      });
      await user.click(await screen.findByRole('button', { name: 'Publish wish' }));
      expect(
        await screen.findByText('No more letters are waiting for review.'),
      ).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Next letter' })).toBeNull();
      expect(screen.getByRole('link', { name: 'Back to letters' })).toHaveAttribute(
        'href',
        '/ngo/wishes?status=PendingReview',
      );
    });

    it('offers the next letter after turning a letter down too', async () => {
      const { user } = renderApp('/ngo/wishes/w1/review', {
        session: makeSession('ngo'),
        routes: withQueue([pendingWish, second]),
      });
      await user.click(await screen.findByRole('button', { name: 'Turn down this letter' }));
      await user.click(screen.getByLabelText("Can't read the letter"));
      await user.click(screen.getByRole('button', { name: 'Turn down' }));
      const next = await screen.findByRole('link', { name: 'Next letter' });
      expect(next).toHaveAttribute('href', '/ngo/wishes/w2/review');
    });

    it('falls back to the list when the waiting letters cannot be loaded', async () => {
      const { user } = renderApp('/ngo/wishes/w1/review', {
        session: makeSession('ngo'),
        routes, // no 'GET /ngo/wishes': the fake API answers 500
      });
      await user.click(await screen.findByRole('button', { name: 'Publish wish' }));
      expect(await screen.findByRole('link', { name: 'Back to letters' })).toHaveAttribute(
        'href',
        '/ngo/wishes?status=PendingReview',
      );
    });
  });
});
