import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createLocalAuth } from '../auth/local';
import i18n from '../i18n';
import { page, profile } from '../test/fixtures';
import { apiError, expectNoAxeViolations, renderApp } from '../test/render';
import { LOCAL_IDENTITIES } from './LocalSignIn';

const exp = () => Math.floor(Date.now() / 1000) + 3600;
const SESSIONS: Record<string, object> = {
  'donor@local.test': { sub: 'demo-donor-0000', groups: ['donor'] },
  'donor2@local.test': { sub: 'demo-donor-0001', groups: ['donor'] },
  'ngo1@local.test': { sub: 'local-ngo-staff-1', groups: ['ngo'], ngoId: 'demo-ngo-1' },
  'ngo2@local.test': { sub: 'local-ngo-staff-2', groups: ['ngo'], ngoId: 'demo-ngo-2' },
  'ngo3@local.test': { sub: 'local-ngo-staff-3', groups: ['ngo'], ngoId: 'demo-ngo-3' },
};

/** The local API's /__local/session, accepting `accept` identities. */
function localApiFetch(accept = Object.keys(SESSIONS)) {
  return vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get('Authorization');
    if ((init?.method ?? 'GET') === 'GET') {
      return auth === 'opaque-donor@local.test'
        ? new Response(JSON.stringify(sessionFor('donor@local.test')), { status: 200 })
        : new Response('{}', { status: 401 });
    }
    const { email = '' } = JSON.parse(String(init?.body ?? '{}')) as { email?: string };
    return accept.includes(email)
      ? new Response(JSON.stringify(sessionFor(email)), { status: 200 })
      : new Response('{}', { status: 401 });
  }) as unknown as typeof globalThis.fetch;
}
const sessionFor = (email: string) => ({
  ...SESSIONS[email],
  email,
  idToken: `opaque-${email}`,
  expiresAt: exp(),
});

const routes = {
  'GET /wishes': () => page([]),
  'GET /me/wishes': () => page([]),
  'GET /ngo/profile': () => ({ data: profile }),
  'GET /ngo/wishes': () => page([]),
};

describe('local sign-in page', () => {
  it('offers the five sample accounts and no Cognito steps', async () => {
    renderApp('/sign-in', { auth: createLocalAuth({ fetch: localApiFetch() }) });
    expect(
      await screen.findByRole('heading', { name: 'Sign in with a sample account' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(LOCAL_IDENTITIES.length);
    expect(screen.getByText(/not production sign-in/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(screen.queryByText('Create a donor account')).toBeNull();
    expect(screen.queryByText('Forgot your password?')).toBeNull();
    await expectNoAxeViolations();
  });

  it.each([
    ['Demo donor', 'donor@local.test', 'My wishes'],
    ['Second demo donor', 'donor2@local.test', 'My wishes'],
    ['Staff at Demo NGO 1', 'ngo1@local.test', 'Upload letters'],
    ['Staff at Demo NGO 2', 'ngo2@local.test', 'Upload letters'],
    ['Staff at Demo NGO 3', 'ngo3@local.test', 'Upload letters'],
  ])('signs in as %s', async (label, email, navLink) => {
    const auth = createLocalAuth({ fetch: localApiFetch() });
    const { user } = renderApp('/sign-in', { auth, routes });
    await user.click(await screen.findByRole('radio', { name: new RegExp(`^${label}`) }));
    await user.click(screen.getByRole('button', { name: 'Sign in as this account' }));
    const nav = screen.getByRole('navigation');
    await waitFor(() => expect(within(nav).getByRole('link', { name: navLink })).toBeVisible());
    expect(await auth.getSession()).toMatchObject({ email, ...SESSIONS[email] });
    expect(screen.getByText(`Signed in as ${email}`)).toBeInTheDocument();
  });

  it('returns to the page that asked for sign-in', async () => {
    const auth = createLocalAuth({ fetch: localApiFetch() });
    const { user } = renderApp('/sign-in?next=%2Fmy-wishes', { auth, routes });
    await user.click(await screen.findByRole('button', { name: 'Sign in as this account' }));
    expect(await screen.findByRole('heading', { name: 'My wishes' })).toBeInTheDocument();
  });

  it('shows an error when the local API refuses', async () => {
    const auth = createLocalAuth({ fetch: localApiFetch([]) });
    const { user } = renderApp('/sign-in', { auth });
    await user.click(await screen.findByRole('button', { name: 'Sign in as this account' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('make up');
    expect(await auth.getSession()).toBeNull();
  });

  it('restores a stored session and signs out when the API answers 401', async () => {
    sessionStorage.setItem('wishtree.localSession', JSON.stringify(sessionFor('donor@local.test')));
    const auth = createLocalAuth({ fetch: localApiFetch() });
    renderApp('/my-wishes', {
      auth,
      onUnauthorized: () => auth.invalidate(),
      routes: { ...routes, 'GET /me/wishes': () => apiError(401, 'unauthorized') },
    });
    // Restored first (the nav shows the donor's links), then the 401 signs out everywhere.
    await waitFor(() => expect(screen.getByRole('link', { name: 'Sign in' })).toBeVisible());
    expect(screen.queryByText(/Signed in as/)).toBeNull();
    expect(sessionStorage.getItem('wishtree.localSession')).toBeNull();
  });

  it('signs out through the header button', async () => {
    const auth = createLocalAuth({ fetch: localApiFetch() });
    const { user } = renderApp('/sign-in', { auth, routes });
    await user.click(await screen.findByRole('button', { name: 'Sign in as this account' }));
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeVisible();
    expect(await auth.getSession()).toBeNull();
  });

  it('shows the local development notice on every page, in English and Hindi', async () => {
    renderApp('/', { routes });
    expect(
      await screen.findByText(/these are sample accounts, not real sign-in/),
    ).toBeInTheDocument();
    expect(screen.getByText(/AI pipeline does not run/)).toBeInTheDocument();
    await i18n.changeLanguage('hi');
    expect(await screen.findByText(/ये नमूना खाते हैं, असली साइन इन नहीं/)).toBeInTheDocument();
    expect(screen.getByText(/AI पाइपलाइन नहीं चलती/)).toBeInTheDocument();
  });
});
