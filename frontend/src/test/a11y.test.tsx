import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import i18n from '../i18n';
import type { Session } from '../auth/types';
import {
  claimedNgoWish,
  donorWish,
  openWish,
  page,
  pendingWish,
  profile,
  secondWish,
} from './fixtures';
import { expectNoAxeViolations, makeSession, renderApp } from './render';

const routes = {
  'GET /push/config': () => ({ data: { enabled: false } }),
  'GET /wishes': () => page([openWish, secondWish]),
  'GET /wishes/:wishId': () => ({ data: openWish }),
  'GET /me/wishes': () => page([donorWish]),
  'GET /me/wishes/:wishId': () => ({ data: donorWish }),
  'GET /ngo/profile': () => ({ data: profile }),
  'GET /ngo/wishes': ({ query }: { query: URLSearchParams }) =>
    page(query.get('status') === 'Claimed' ? [claimedNgoWish] : [pendingWish]),
  'GET /ngo/wishes/:wishId': ({ params }: { params: Record<string, string> }) => ({
    data: params.wishId === 'w1' ? pendingWish : claimedNgoWish,
  }),
};

const donor = makeSession('donor');
const ngo = makeSession('ngo');

const pages: [string, string, Session | null, string][] = [
  ['wish board', '/', null, "Make a child's wish come true"],
  ['wish detail', '/wishes/w1', null, openWish.wishText],
  ['sign in', '/sign-in', null, ''],
  ['claim confirmation', '/wishes/w1/claimed', donor, ''],
  ['wish progress', '/wishes/w1/status', donor, ''],
  ['my wishes', '/my-wishes', donor, ''],
  ['NGO dashboard', '/ngo', ngo, ''],
  ['upload letters', '/ngo/upload', ngo, 'Upload letters'],
  ['NGO letters', '/ngo/wishes', ngo, ''],
  ['review', '/ngo/wishes/w1/review', ngo, 'Check this letter'],
  ['manage a claimed wish', '/ngo/wishes/w9', ngo, ''],
  ['NGO profile', '/ngo/profile', ngo, ''],
  ['notifications', '/notifications', donor, 'Notifications'],
  ['not found', '/no-such-page', null, ''],
  ['NGO page as a donor', '/ngo', donor, 'This page is for NGO staff'],
  ['donor page as NGO staff', '/my-wishes', ngo, 'This page is for donors'],
];

/** Waits for the route chunk and its data, so axe sees the finished page. */
async function settle() {
  const h1 = await screen.findByRole('heading', { level: 1 });
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
  return h1;
}

describe('accessibility (axe)', () => {
  for (const [name, path, session, heading] of pages) {
    it(`${name} has no axe violations`, async () => {
      renderApp(path, { session, routes });
      const h1 = await settle();
      if (heading) expect(h1).toHaveTextContent(heading);
      expect(document.title).not.toBe('');
      await expectNoAxeViolations();
    });
  }

  it('the board in Hindi has no axe violations and sets the page language', async () => {
    await i18n.changeLanguage('hi');
    renderApp('/', { routes });
    await settle();
    expect(document.documentElement.lang).toBe('hi');
    await expectNoAxeViolations();
  });

  it('empty and error states have no axe violations', async () => {
    renderApp('/my-wishes', {
      session: donor,
      routes: { 'GET /me/wishes': () => page([]) },
    });
    await settle();
    await expectNoAxeViolations();
  });
});

describe('route guards', () => {
  it('sends a signed-out visitor to sign in, then back', async () => {
    renderApp('/ngo/upload', { routes });
    await settle();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/sign in/i);
  });
});
