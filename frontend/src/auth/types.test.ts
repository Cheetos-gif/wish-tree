import { describe, expect, it } from 'vitest';
import { authErrorKind, sessionFromIdToken } from './types';

const b64url = (o: unknown) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const token = (claims: Record<string, unknown>) =>
  `${b64url({ alg: 'RS256' })}.${b64url(claims)}.signature`;

describe('sessionFromIdToken', () => {
  it('reads the claims the UI needs', () => {
    const t = token({
      sub: 'abc',
      exp: 2000000000,
      email: 'asha@example.org',
      name: 'आशा',
      'cognito:groups': ['ngo', 'admin'],
      'custom:ngoId': 'ngo-1',
    });
    expect(sessionFromIdToken(t)).toEqual({
      sub: 'abc',
      email: 'asha@example.org',
      name: 'आशा',
      groups: ['ngo'],
      ngoId: 'ngo-1',
      idToken: t,
      expiresAt: 2000000000,
    });
  });

  it('treats a user with no groups as having none', () => {
    const s = sessionFromIdToken(token({ sub: 'abc', exp: 1 }));
    expect(s?.groups).toEqual([]);
    expect(s?.ngoId).toBeUndefined();
  });

  it.each(['', 'not-a-token', 'a.%%%.c', token({ exp: 1 }), token({ sub: 'abc' })])(
    'rejects %s',
    (t) => {
      expect(sessionFromIdToken(t)).toBeNull();
    },
  );
});

describe('authErrorKind', () => {
  it.each([
    [{ code: 'NotAuthorizedException' }, 'wrongPassword'],
    [{ name: 'UserNotConfirmedException' }, 'notConfirmed'],
    [{ code: 'CodeMismatchException' }, 'badCode'],
    [{ code: 'LimitExceededException' }, 'tooMany'],
    [new Error('boom'), 'generic'],
    [null, 'generic'],
  ])('signIn: %o -> %s', (err, want) => {
    expect(authErrorKind(err, 'signIn')).toBe(want);
  });

  it.each([
    ['signUp', { code: 'UsernameExistsException' }, 'userExists'],
    ['signUp', { code: 'InvalidPasswordException' }, 'badPassword'],
    ['signUp', { code: 'InvalidParameterException' }, 'badPassword'],
    ['completeNewPassword', { code: 'InvalidPasswordException' }, 'badPassword'],
    ['confirmPassword', { code: 'InvalidParameterException' }, 'badPassword'],
    ['confirmPassword', { code: 'CodeMismatchException' }, 'badCode'],
    ['confirmPassword', { code: 'ExpiredCodeException' }, 'expiredCode'],
  ] as const)('%s: %o -> %s (a step that sets a password)', (action, err, want) => {
    expect(authErrorKind(err, action)).toBe(want);
  });

  it.each([
    // An account with no verified email: the step sends no password.
    ['forgotPassword', { code: 'InvalidParameterException' }, 'codeNotSent'],
    ['forgotPassword', { name: 'InvalidParameterException' }, 'codeNotSent'],
    ['forgotPassword', { code: 'NotAuthorizedException' }, 'codeNotSent'],
    ['forgotPassword', { code: 'UserNotFoundException' }, 'codeNotSent'],
    ['forgotPassword', { code: 'LimitExceededException' }, 'tooMany'],
    ['resendCode', { code: 'InvalidParameterException' }, 'codeNotSent'],
    ['confirmSignUp', { code: 'NotAuthorizedException' }, 'generic'],
    ['confirmSignUp', { code: 'CodeMismatchException' }, 'badCode'],
    ['sendMfaCode', { code: 'InvalidParameterException' }, 'generic'],
    ['signIn', { code: 'InvalidParameterException' }, 'generic'],
  ] as const)('%s: %o -> %s (no password message)', (action, err, want) => {
    expect(authErrorKind(err, action)).toBe(want);
  });
});
