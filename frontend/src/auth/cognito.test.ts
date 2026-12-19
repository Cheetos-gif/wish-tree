import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCognitoAuth } from './cognito';

// The real library talks to Cognito. Only sign-out is under test, so the pool hands back a user
// whose signOut we control.
const cognito = vi.hoisted(() => ({
  user: null as null | { signOut: (callback?: (error?: Error) => void) => void },
}));
vi.mock('amazon-cognito-identity-js', () => ({
  AuthenticationDetails: class {},
  CognitoUser: class {},
  CognitoUserAttribute: class {},
  CognitoUserPool: class {
    getCurrentUser() {
      return cognito.user;
    }
  },
}));

const TOKEN_KEYS = [
  'CognitoIdentityServiceProvider.client.user.idToken',
  'CognitoIdentityServiceProvider.client.user.refreshToken',
];

beforeEach(() => {
  for (const key of TOKEN_KEYS) window.sessionStorage.setItem(key, 'secret');
});

afterEach(() => {
  cognito.user = null;
  window.sessionStorage.clear();
  vi.useRealTimers();
});

describe('signing out of Cognito', () => {
  it('revokes the tokens at Cognito, and only then forgets them here', async () => {
    let storedWhenRevoked: number | undefined;
    const signOut = vi.fn((callback?: (error?: Error) => void) => {
      // The library only revokes the refresh token when it is given a callback. Without one it
      // just clears local data and a copied token stays valid.
      storedWhenRevoked = window.sessionStorage.length;
      queueMicrotask(() => callback?.());
    });
    cognito.user = { signOut };

    await createCognitoAuth().signOut();

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(signOut.mock.calls[0]?.[0]).toBeTypeOf('function');
    expect(storedWhenRevoked).toBe(TOKEN_KEYS.length);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('still signs out here when Cognito cannot be reached', async () => {
    cognito.user = { signOut: (callback) => callback?.(new Error('network down')) };

    await expect(createCognitoAuth().signOut()).resolves.toBeUndefined();

    expect(window.sessionStorage.length).toBe(0);
  });

  it('does not hang when Cognito never answers', async () => {
    vi.useFakeTimers();
    cognito.user = { signOut: () => undefined };

    const done = createCognitoAuth().signOut();
    await vi.advanceTimersByTimeAsync(10_000);
    await done;

    expect(window.sessionStorage.length).toBe(0);
  });

  it('clears the stored tokens even when nobody is signed in', async () => {
    cognito.user = null;

    await createCognitoAuth().signOut();

    expect(window.sessionStorage.length).toBe(0);
  });
});
