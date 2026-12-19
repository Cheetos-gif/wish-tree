import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { expectNoAxeViolations, json, makeSession, renderApp, apiError } from './render';

const KEY = 'B' + 'A'.repeat(86);
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-1';
const SUB_ID = 'a'.repeat(32);

/** A browser with Web Push: Notification, PushManager and a registered service worker. */
function fakeBrowserPush(permission: NotificationPermission = 'default') {
  let current: PushSubscription | null = null;
  const make = (key: BufferSource) =>
    ({
      endpoint: ENDPOINT,
      options: { applicationServerKey: key, userVisibleOnly: true },
      toJSON: () => ({ endpoint: ENDPOINT, keys: { p256dh: KEY, auth: 'A'.repeat(22) } }),
      unsubscribe: vi.fn(async () => {
        current = null;
        return true;
      }),
    }) as unknown as PushSubscription;
  const pushManager = {
    getSubscription: vi.fn(async () => current),
    subscribe: vi.fn(async (o: PushSubscriptionOptionsInit) => {
      current = make(o.applicationServerKey as BufferSource);
      return current;
    }),
  };
  const N = {
    permission,
    requestPermission: vi.fn(async () => {
      if (N.permission === 'default') N.permission = 'granted';
      return N.permission;
    }),
  };
  vi.stubGlobal('Notification', N);
  vi.stubGlobal('PushManager', function PushManager() {});
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: vi.fn(async () => ({ pushManager })) },
  });
  return { pushManager, N, current: () => current };
}

const donor = makeSession('donor');
const ngo = makeSession('ngo');

const routes = (enabled = true) => ({
  'GET /push/config': () => ({ data: enabled ? { enabled, publicKey: KEY } : { enabled } }),
  'PUT /push/subscriptions': ({ body }: { body: unknown }) => {
    const b = body as { kinds: string[]; language: string };
    return { data: { subscriptionId: SUB_ID, kinds: b.kinds, language: b.language } };
  },
  'DELETE /push/subscriptions/:subscriptionId': () => new Response(null, { status: 204 }),
  'POST /push/test': () => new Response(null, { status: 204 }),
  'GET /wishes': () => json({ data: [], meta: { hasNext: false } }),
});

beforeEach(() => {
  fakeBrowserPush();
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('notification settings', () => {
  it('turns push on after a click, with the kinds and language, then sends a test', async () => {
    const { pushManager, N } = fakeBrowserPush();
    const { user, calls } = renderApp('/notifications', { session: donor, routes: routes() });
    const sw = await screen.findByRole('switch', { name: 'Notifications on this device' });
    expect(N.requestPermission).not.toHaveBeenCalled(); // never on page load
    expect(sw).toHaveAttribute('aria-checked', 'false');

    await user.click(screen.getByRole('checkbox', { name: 'Your gift reached the child' }));
    await user.click(sw);

    await waitFor(() => expect(sw).toHaveAttribute('aria-checked', 'true'));
    expect(N.requestPermission).toHaveBeenCalledOnce();
    expect(pushManager.subscribe).toHaveBeenCalledWith(
      expect.objectContaining({ userVisibleOnly: true }),
    );
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.body).toEqual({
      endpoint: ENDPOINT,
      keys: { p256dh: KEY, auth: 'A'.repeat(22) },
      kinds: ['giftReceived'],
      language: 'en',
    });
    expect(put?.auth).toBe(donor.idToken);
    expect(JSON.parse(localStorage.getItem('wishtree.push') ?? '{}')).toMatchObject({
      owner: donor.sub,
      subscriptionId: SUB_ID,
    });

    await user.click(screen.getByRole('button', { name: 'Send a test notification' }));
    expect(await screen.findByText('Sent. It should arrive in a few seconds.')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST' && c.path === '/push/test')).toBe(true);
  });

  it('turns push off: the server forgets the device and the browser unsubscribes', async () => {
    const browser = fakeBrowserPush();
    const { user, calls } = renderApp('/notifications', { session: ngo, routes: routes() });
    const sw = await screen.findByRole('switch');
    expect(screen.getByRole('checkbox', { name: 'A letter is ready to check' })).toBeChecked();
    await user.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute('aria-checked', 'true'));
    expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({
      kinds: ['letterReady', 'wishClaimed'],
    });

    await user.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute('aria-checked', 'false'));
    expect(
      calls.some((c) => c.method === 'DELETE' && c.path === `/push/subscriptions/${SUB_ID}`),
    ).toBe(true);
    expect(browser.current()).toBeNull();
    expect(localStorage.getItem('wishtree.push')).toBeNull();
  });

  it('says so when the browser blocks notifications', async () => {
    fakeBrowserPush('denied');
    const { user, calls } = renderApp('/notifications', { session: donor, routes: routes() });
    expect(await screen.findByRole('alert')).toHaveTextContent('Notifications are blocked');
    await user.click(screen.getByRole('switch'));
    await waitFor(() => expect(screen.getByRole('switch')).not.toBeDisabled());
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('explains the 10-device limit', async () => {
    const { user } = renderApp('/notifications', {
      session: donor,
      routes: { ...routes(), 'PUT /push/subscriptions': () => apiError(409, 'conflict') },
    });
    await user.click(await screen.findByRole('switch'));
    expect(await screen.findByRole('alert')).toHaveTextContent('10 devices');
  });

  it('hides the settings when the server has no push key', async () => {
    renderApp('/notifications', { session: donor, routes: routes(false) });
    expect(await screen.findByText(/not set up on this site yet/)).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('tells iPhone users to add the app to the Home Screen first', async () => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'serviceWorker');
    vi.stubGlobal('navigator', {
      ...navigator,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
    });
    renderApp('/notifications', { session: donor, routes: routes() });
    expect(await screen.findByText(/only work after you add Wish Tree/)).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('is in the navigation only when push is set up', async () => {
    renderApp('/', { session: donor, routes: routes() });
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(await within(nav).findByRole('link', { name: 'Notifications Off' })).toHaveAttribute(
      'href',
      '/notifications',
    );
  });

  it('is not in the navigation when the server has no push key', async () => {
    renderApp('/', { session: donor, routes: routes(false) });
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    await within(nav).findByRole('link', { name: 'My wishes' });
    expect(within(nav).queryByRole('link', { name: /Notifications/ })).toBeNull();
  });

  it('the navigation link follows the switch: Off, then On, then Off', async () => {
    fakeBrowserPush();
    const { user } = renderApp('/notifications', { session: donor, routes: routes() });
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    const link = await within(nav).findByRole('link', { name: 'Notifications Off' });
    expect(link).toHaveAttribute('aria-current', 'page');
    const sw = await screen.findByRole('switch');
    await user.click(sw);
    await waitFor(() => expect(link).toHaveAccessibleName('Notifications On'));
    await user.click(sw);
    await waitFor(() => expect(link).toHaveAccessibleName('Notifications Off'));
  });

  it('the navigation link says On for the account that turned push on here', async () => {
    const browser = fakeBrowserPush('granted');
    await browser.pushManager.subscribe({ applicationServerKey: new Uint8Array(65) });
    localStorage.setItem(
      'wishtree.push',
      JSON.stringify({ owner: donor.sub, subscriptionId: SUB_ID, kinds: [], language: 'en' }),
    );
    renderApp('/', { session: donor, routes: routes() });
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(await within(nav).findByRole('link', { name: 'Notifications On' })).toBeInTheDocument();
  });

  it('the navigation link says Off when the browser lost the subscription', async () => {
    fakeBrowserPush('granted');
    localStorage.setItem(
      'wishtree.push',
      JSON.stringify({ owner: donor.sub, subscriptionId: SUB_ID, kinds: [], language: 'en' }),
    );
    renderApp('/notifications', { session: donor, routes: routes() });
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(await within(nav).findByRole('link', { name: 'Notifications Off' })).toBeInTheDocument();
    expect(localStorage.getItem('wishtree.push')).toBeNull();
  });

  it('the navigation link says Blocked when the browser blocks notifications', async () => {
    fakeBrowserPush('denied');
    renderApp('/', { session: donor, routes: routes() });
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(
      await within(nav).findByRole('link', { name: 'Notifications Blocked' }),
    ).toBeInTheDocument();
  });

  it('the navigation link state is in Hindi too', async () => {
    await i18n.changeLanguage('hi');
    renderApp('/', { session: donor, routes: routes() });
    const nav = await screen.findByRole('navigation', { name: 'मुख्य' });
    expect(await within(nav).findByRole('link', { name: 'सूचनाएँ बंद' })).toBeInTheDocument();
  });

  it('sign-out removes this device from the account', async () => {
    const browser = fakeBrowserPush();
    const { user, calls } = renderApp('/notifications', { session: donor, routes: routes() });
    const sw = await screen.findByRole('switch');
    await user.click(sw);
    await waitFor(() => expect(sw).toHaveAttribute('aria-checked', 'true'));
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'DELETE' && c.auth === donor.idToken)).toBe(true),
    );
    expect(browser.current()).toBeNull();
  });

  it("another account signing in drops the first account's subscription", async () => {
    const browser = fakeBrowserPush('granted');
    await browser.pushManager.subscribe({ applicationServerKey: new Uint8Array(65) });
    localStorage.setItem(
      'wishtree.push',
      JSON.stringify({ owner: 'someone-else', subscriptionId: SUB_ID, kinds: [], language: 'en' }),
    );
    renderApp('/notifications', { session: donor, routes: routes() });
    await waitFor(() => expect(browser.current()).toBeNull());
    expect(localStorage.getItem('wishtree.push')).toBeNull();
    expect(await screen.findByRole('switch')).toHaveAttribute('aria-checked', 'false');
  });

  it('has no axe violations, in English and Hindi', async () => {
    renderApp('/notifications', { session: ngo, routes: routes() });
    await screen.findByRole('switch');
    await expectNoAxeViolations();
    await i18n.changeLanguage('hi');
    await screen.findByRole('switch', { name: 'इस डिवाइस पर सूचनाएँ' });
    await expectNoAxeViolations();
  });
});
