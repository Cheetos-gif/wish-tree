import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLazyCognitoAuth } from './lazyCognito';
import type { AuthService, Session } from './types';

const SESSION: Session = {
  sub: 'u1',
  email: 'donor@example.org',
  groups: ['donor'],
  idToken: 'token',
  expiresAt: 2_000_000_000,
};

function fakeService(): AuthService {
  return {
    getSession: vi.fn(async () => SESSION),
    signIn: vi.fn(async () => ({ kind: 'done' as const, session: SESSION })),
    completeNewPassword: vi.fn(),
    sendMfaCode: vi.fn(),
    signUp: vi.fn(),
    confirmSignUp: vi.fn(),
    resendCode: vi.fn(),
    forgotPassword: vi.fn(),
    confirmPassword: vi.fn(),
    signOut: vi.fn(async () => {}),
  };
}

const LAST_USER = 'CognitoIdentityServiceProvider.client.LastAuthUser';

afterEach(() => window.sessionStorage.clear());

describe('the lazily loaded Cognito service', () => {
  it('answers signed out without loading Cognito when the tab holds no session', async () => {
    const load = vi.fn(async () => fakeService());
    const auth = createLazyCognitoAuth('client', load);
    expect(await auth.getSession()).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it('loads Cognito and asks it when the tab holds a session', async () => {
    window.sessionStorage.setItem(LAST_USER, 'donor@example.org');
    const service = fakeService();
    const load = vi.fn(async () => service);
    const auth = createLazyCognitoAuth('client', load);
    expect(await auth.getSession()).toEqual(SESSION);
    expect(service.getSession).toHaveBeenCalledOnce();
  });

  it('loads Cognito once for a sign-in, then asks it for every session', async () => {
    const service = fakeService();
    const load = vi.fn(async () => service);
    const auth = createLazyCognitoAuth('client', load);
    await auth.signIn('donor@example.org', 'pw');
    expect(service.signIn).toHaveBeenCalledWith('donor@example.org', 'pw');
    // Signed in now, though the test storage holds no key: the loaded service decides.
    expect(await auth.getSession()).toEqual(SESSION);
    await auth.signOut();
    expect(service.signOut).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledOnce();
  });

  it('tries the download again after a failed one', async () => {
    const service = fakeService();
    const load = vi
      .fn<() => Promise<AuthService>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(service);
    const auth = createLazyCognitoAuth('client', load);
    await expect(auth.signIn('a@example.org', 'pw')).rejects.toThrow('offline');
    await auth.signIn('a@example.org', 'pw');
    expect(load).toHaveBeenCalledTimes(2);
  });
});
