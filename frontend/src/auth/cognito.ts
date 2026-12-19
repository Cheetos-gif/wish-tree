import {
  AuthenticationDetails,
  CognitoUser,
  CognitoUserAttribute,
  CognitoUserPool,
  type CognitoUserSession,
  type IAuthenticationCallback,
  type ICognitoStorage,
} from 'amazon-cognito-identity-js';
import { config } from '../config';
import { sessionFromIdToken, type AuthService, type Session, type SignInResult } from './types';

/** How long sign-out waits for Cognito to revoke the tokens before it signs out here anyway. */
const REVOKE_TIMEOUT_MS = 3000;

/**
 * Tokens live in sessionStorage, not localStorage: they are gone when the tab closes, and a
 * shared phone at an NGO office doesn't keep someone signed in for days. If storage is
 * blocked, they live in memory for the page only.
 */
function tokenStorage(): ICognitoStorage {
  try {
    const s = window.sessionStorage;
    const probe = '__wishtree_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    const mem = new Map<string, string>();
    return {
      setItem: (k, v) => void mem.set(k, v),
      getItem: (k) => mem.get(k) ?? null,
      removeItem: (k) => void mem.delete(k),
      clear: () => mem.clear(),
    };
  }
}

function toSession(s: CognitoUserSession): Session {
  const session = sessionFromIdToken(s.getIdToken().getJwtToken());
  if (!session) throw new Error('Invalid ID token');
  return session;
}

export function createCognitoAuth(): AuthService {
  const storage = tokenStorage();
  const pool = new CognitoUserPool({
    UserPoolId: config.userPoolId,
    ClientId: config.clientId,
    Storage: storage,
  });
  const userFor = (email: string) =>
    new CognitoUser({ Username: email.trim().toLowerCase(), Pool: pool, Storage: storage });

  // The user in the middle of a sign-in challenge (new password or MFA code).
  let pending: CognitoUser | null = null;

  const callbacks = (
    user: CognitoUser,
    resolve: (r: SignInResult) => void,
    reject: (e: unknown) => void,
  ): IAuthenticationCallback => ({
    onSuccess: (s) => {
      pending = null;
      try {
        resolve({ kind: 'done', session: toSession(s) });
      } catch (e) {
        reject(e);
      }
    },
    onFailure: (err: { code?: string }) => {
      if (err?.code === 'UserNotConfirmedException') resolve({ kind: 'notConfirmed' });
      else reject(err);
    },
    newPasswordRequired: () => {
      pending = user;
      resolve({ kind: 'newPasswordRequired' });
    },
    totpRequired: () => {
      pending = user;
      resolve({ kind: 'mfaRequired' });
    },
    mfaRequired: () => {
      pending = user;
      resolve({ kind: 'mfaRequired' });
    },
  });

  const requirePending = () => {
    if (!pending) throw new Error('No sign-in in progress');
    return pending;
  };

  return {
    getSession: () =>
      new Promise((resolve) => {
        const user = pool.getCurrentUser();
        if (!user) return resolve(null);
        // getSession refreshes with the refresh token when the ID token has expired.
        user.getSession((err: Error | null, s: CognitoUserSession | null) => {
          if (err || !s || !s.isValid()) return resolve(null);
          try {
            resolve(toSession(s));
          } catch {
            resolve(null);
          }
        });
      }),

    signIn: (email, password) =>
      new Promise((resolve, reject) => {
        const user = userFor(email);
        user.authenticateUser(
          new AuthenticationDetails({ Username: email.trim().toLowerCase(), Password: password }),
          callbacks(user, resolve, reject),
        );
      }),

    completeNewPassword: (newPassword) =>
      new Promise((resolve, reject) => {
        const user = requirePending();
        user.completeNewPasswordChallenge(newPassword, {}, callbacks(user, resolve, reject));
      }),

    sendMfaCode: (code) =>
      new Promise((resolve, reject) => {
        const user = requirePending();
        user.sendMFACode(
          code.trim(),
          {
            onSuccess: (s) => {
              pending = null;
              resolve({ kind: 'done', session: toSession(s) });
            },
            onFailure: reject,
          },
          'SOFTWARE_TOKEN_MFA',
        );
      }),

    signUp: (email, password, name) =>
      new Promise((resolve, reject) => {
        const attrs = [new CognitoUserAttribute({ Name: 'email', Value: email.trim() })];
        if (name.trim()) attrs.push(new CognitoUserAttribute({ Name: 'name', Value: name.trim() }));
        pool.signUp(email.trim().toLowerCase(), password, attrs, [], (err) =>
          err ? reject(err) : resolve(),
        );
      }),

    confirmSignUp: (email, code) =>
      new Promise((resolve, reject) => {
        userFor(email).confirmRegistration(code.trim(), true, (err) =>
          err ? reject(err) : resolve(),
        );
      }),

    resendCode: (email) =>
      new Promise((resolve, reject) => {
        userFor(email).resendConfirmationCode((err) => (err ? reject(err) : resolve()));
      }),

    forgotPassword: (email) =>
      new Promise((resolve, reject) => {
        userFor(email).forgotPassword({
          onSuccess: () => resolve(),
          inputVerificationCode: () => resolve(),
          onFailure: reject,
        });
      }),

    confirmPassword: (email, code, newPassword) =>
      new Promise((resolve, reject) => {
        userFor(email).confirmPassword(code.trim(), newPassword, {
          onSuccess: () => resolve(),
          onFailure: reject,
        });
      }),

    signOut: async () => {
      pending = null;
      const user = pool.getCurrentUser();
      if (user) {
        // Without a callback the library only clears its local data. With one it also revokes
        // the refresh token at Cognito, so a copy of the token (the tokens sit in sessionStorage,
        // where a script on the page can read them) stops working now, not in a day. A slow or
        // failed revoke must never keep someone signed in on this device, so it is capped.
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          new Promise<void>((resolve) => user.signOut(() => resolve())),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, REVOKE_TIMEOUT_MS);
          }),
        ]);
        clearTimeout(timer);
      }
      storage.clear();
    },
  };
}
