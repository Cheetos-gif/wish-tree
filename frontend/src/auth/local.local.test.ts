import { describe, expect, it, vi } from 'vitest';
import { createLocalAuth, parseSession } from './local';
import type { Session } from './types';

const NOW = 1_900_000_000;
const session = (extra: Partial<Session> = {}): Session => ({
  sub: 'demo-donor-0000',
  email: 'donor@local.test',
  name: 'Demo Donor',
  groups: ['donor'],
  idToken: 'opaque-token-1',
  expiresAt: NOW + 8 * 3600,
  ...extra,
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** A fake local API. `known` is the set of tokens it still accepts. */
function fakeLocalApi(known = new Set<string>(['opaque-token-1'])) {
  const calls: { method: string; url: string; auth: string | null; body: unknown }[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url: String(input), auth: headers.get('Authorization'), body });
    const auth = headers.get('Authorization') ?? '';
    if (method === 'POST') {
      return (body as { email: string }).email === 'donor@local.test'
        ? json(session())
        : json({ error: { code: 'unauthorized' } }, 401);
    }
    if (method === 'DELETE') {
      known.delete(auth);
      return new Response(null, { status: 204 });
    }
    return known.has(auth) ? json(session({ idToken: auth })) : json({}, 401);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

const stored = () => sessionStorage.getItem('wishtree.localSession');

describe('local auth', () => {
  it('signs in as a fixture identity and keeps the session in sessionStorage', async () => {
    const api = fakeLocalApi();
    const auth = createLocalAuth({ fetch: api.fetch, now: () => NOW });
    const seen: (Session | null)[] = [];
    auth.subscribe((s) => seen.push(s));

    const r = await auth.signIn('donor@local.test', '');
    expect(r).toEqual({ kind: 'done', session: session() });
    expect(api.calls).toEqual([
      { method: 'POST', url: '/__local/session', auth: null, body: { email: 'donor@local.test' } },
    ]);
    expect(JSON.parse(stored()!)).toEqual(session());
    expect(seen).toEqual([session()]);
    // Cached: no request per API call.
    await auth.getSession();
    await auth.getSession();
    expect(api.calls).toHaveLength(1);
  });

  it('rejects an unknown identity as a wrong sign-in', async () => {
    const auth = createLocalAuth({ fetch: fakeLocalApi().fetch, now: () => NOW });
    await expect(auth.signIn('someone@example.com', '')).rejects.toMatchObject({
      code: 'NotAuthorizedException',
    });
    expect(stored()).toBeNull();
  });

  it('checks a restored token once, even for concurrent callers', async () => {
    sessionStorage.setItem('wishtree.localSession', JSON.stringify(session()));
    const api = fakeLocalApi();
    const auth = createLocalAuth({ fetch: api.fetch, now: () => NOW });
    const [a, b, c] = await Promise.all([auth.getSession(), auth.getSession(), auth.getSession()]);
    expect(a).toEqual(session());
    expect(b).toBe(a);
    expect(c).toBe(a);
    expect(api.calls).toEqual([
      { method: 'GET', url: '/__local/session', auth: 'opaque-token-1', body: undefined },
    ]);
    await auth.getSession();
    expect(api.calls).toHaveLength(1);
  });

  it('drops a restored token the API no longer knows', async () => {
    sessionStorage.setItem('wishtree.localSession', JSON.stringify(session()));
    const api = fakeLocalApi(new Set());
    const auth = createLocalAuth({ fetch: api.fetch, now: () => NOW });
    expect(await auth.getSession()).toBeNull();
    expect(stored()).toBeNull();
  });

  it('does not call the API for an expired stored session', async () => {
    sessionStorage.setItem('wishtree.localSession', JSON.stringify(session({ expiresAt: NOW })));
    const api = fakeLocalApi();
    const auth = createLocalAuth({ fetch: api.fetch, now: () => NOW });
    expect(await auth.getSession()).toBeNull();
    expect(api.calls).toHaveLength(0);
    expect(stored()).toBeNull();
  });

  it('ends a cached session when it expires', async () => {
    let now = NOW;
    const auth = createLocalAuth({ fetch: fakeLocalApi().fetch, now: () => now });
    await auth.signIn('donor@local.test', '');
    const seen: (Session | null)[] = [];
    auth.subscribe((s) => seen.push(s));
    now = NOW + 8 * 3600;
    expect(await auth.getSession()).toBeNull();
    expect(seen).toEqual([null]);
  });

  it('keeps a restored session while the API is unreachable', async () => {
    sessionStorage.setItem('wishtree.localSession', JSON.stringify(session()));
    const fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof globalThis.fetch;
    const auth = createLocalAuth({ fetch, now: () => NOW });
    expect(await auth.getSession()).toEqual(session());
  });

  it('invalidate forgets the session and tells subscribers', async () => {
    const auth = createLocalAuth({ fetch: fakeLocalApi().fetch, now: () => NOW });
    await auth.signIn('donor@local.test', '');
    const seen: (Session | null)[] = [];
    const stop = auth.subscribe((s) => seen.push(s));
    auth.invalidate();
    expect(await auth.getSession()).toBeNull();
    expect(stored()).toBeNull();
    expect(seen).toEqual([null]);
    stop();
    await auth.signIn('donor@local.test', '');
    expect(seen).toEqual([null]);
  });

  it('signs out on the API too', async () => {
    const known = new Set(['opaque-token-1']);
    const api = fakeLocalApi(known);
    const auth = createLocalAuth({ fetch: api.fetch, now: () => NOW });
    await auth.signIn('donor@local.test', '');
    await auth.signOut();
    expect(api.calls.at(-1)).toEqual({
      method: 'DELETE',
      url: '/__local/session',
      auth: 'opaque-token-1',
      body: undefined,
    });
    expect(known.size).toBe(0);
    expect(await auth.getSession()).toBeNull();
  });

  it('keeps the session in memory when storage is blocked', async () => {
    const blocked = {
      setItem: () => {
        throw new DOMException('blocked', 'SecurityError');
      },
    } as unknown as Storage;
    const auth = createLocalAuth({ fetch: fakeLocalApi().fetch, storage: blocked, now: () => NOW });
    await auth.signIn('donor@local.test', '');
    expect(await auth.getSession()).toEqual(session());
    expect(stored()).toBeNull();
  });

  it('leaves Cognito account steps as explicit errors', async () => {
    const auth = createLocalAuth({ fetch: fakeLocalApi().fetch, now: () => NOW });
    for (const step of [
      () => auth.signUp('a@b.c', 'x', 'n'),
      () => auth.confirmSignUp('a@b.c', '1'),
      () => auth.resendCode('a@b.c'),
      () => auth.forgotPassword('a@b.c'),
      () => auth.confirmPassword('a@b.c', '1', 'x'),
      () => auth.completeNewPassword('x'),
      () => auth.sendMfaCode('1'),
    ]) {
      await expect(step()).rejects.toMatchObject({ code: 'NotConfigured' });
    }
  });

  it('accepts only the session shape', () => {
    expect(parseSession(session())).toEqual(session());
    expect(parseSession({ ...session(), groups: ['admin', 'ngo'] })?.groups).toEqual(['ngo']);
    expect(parseSession({ ...session(), idToken: '' })).toBeNull();
    expect(parseSession({ ...session(), expiresAt: '1' })).toBeNull();
    expect(parseSession(null)).toBeNull();
  });
});
