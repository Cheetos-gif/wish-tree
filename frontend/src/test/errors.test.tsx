import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { apiError, makeSession, renderApp } from './render';

const notFound = () => apiError(404, 'not_found');

describe('an error that retrying can never fix (403, 404)', () => {
  it.each([
    ['review page', '/ngo/wishes/w9/review'],
    ['wish details', '/ngo/wishes/w9'],
  ])(
    'NGO staff on the %s get a way back to the letters, not "Try again" (403)',
    async (_name, path) => {
      renderApp(path, {
        session: makeSession('ngo'),
        routes: { 'GET /ngo/wishes/:wishId': () => apiError(403, 'forbidden') },
      });
      expect(await screen.findByText("You don't have access to this.")).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(screen.getByRole('link', { name: 'Back to letters' })).toHaveAttribute(
        'href',
        '/ngo/wishes',
      );
    },
  );

  it('says the wish is gone, with a way back to the letters (404)', async () => {
    renderApp('/ngo/wishes/w9/review', {
      session: makeSession('ngo'),
      routes: { 'GET /ngo/wishes/:wishId': notFound },
    });
    expect(
      await screen.findByText("We couldn't find this. It may have been removed."),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to letters' })).toHaveAttribute(
      'href',
      '/ngo/wishes',
    );
  });

  it.each([
    ['progress page', '/wishes/w9/status'],
    ['claim confirmation', '/wishes/w9/claimed'],
  ])('a donor on the %s gets a way back to their wishes (404)', async (_name, path) => {
    renderApp(path, {
      session: makeSession('donor'),
      routes: { 'GET /me/wishes/:wishId': notFound },
    });
    expect(
      await screen.findByText("We couldn't find this. It may have been removed."),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(
      within(screen.getByRole('alert')).getByRole('link', { name: 'My wishes' }),
    ).toHaveAttribute('href', '/my-wishes');
  });

  it('a wish that is gone sends a visitor back to the board', async () => {
    renderApp('/wishes/w9', { routes: { 'GET /wishes/:wishId': notFound } });
    expect(
      await screen.findByText("We couldn't find this. It may have been removed."),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to all wishes' })).toHaveAttribute('href', '/');
  });
});

describe('an error that may pass (server trouble)', () => {
  it('still offers "Try again", and trying again asks the API again', async () => {
    const { user, calls } = renderApp('/ngo/wishes/w1', {
      session: makeSession('ngo'),
      routes: { 'GET /ngo/wishes/:wishId': () => apiError(500, 'internal_error') },
    });
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.queryByRole('link', { name: 'Back to letters' })).toBeNull();
    const before = calls.filter((c) => c.path === '/ngo/wishes/w1').length;
    await user.click(retry);
    await screen.findByRole('button', { name: 'Try again' });
    expect(calls.filter((c) => c.path === '/ngo/wishes/w1').length).toBeGreaterThan(before);
  });
});
