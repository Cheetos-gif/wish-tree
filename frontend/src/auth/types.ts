export type Group = 'ngo' | 'donor';

/** What the app knows about the signed-in user, read from the Cognito ID token. */
export interface Session {
  sub: string;
  email: string;
  name?: string;
  groups: Group[];
  /** The NGO a staff member works for (custom:ngoId). Set by an admin only. */
  ngoId?: string;
  idToken: string;
  /** Seconds since the epoch. */
  expiresAt: number;
}

export type SignInResult =
  | { kind: 'done'; session: Session }
  | { kind: 'newPasswordRequired' }
  | { kind: 'mfaRequired' }
  | { kind: 'notConfirmed' };

/** The auth backend. The real one wraps Cognito; tests pass a fake. */
export interface AuthService {
  /** The current session, refreshed if the ID token is about to expire. Null when signed out. */
  getSession(): Promise<Session | null>;
  signIn(email: string, password: string): Promise<SignInResult>;
  completeNewPassword(newPassword: string): Promise<SignInResult>;
  sendMfaCode(code: string): Promise<SignInResult>;
  signUp(email: string, password: string, name: string): Promise<void>;
  confirmSignUp(email: string, code: string): Promise<void>;
  resendCode(email: string): Promise<void>;
  forgotPassword(email: string): Promise<void>;
  confirmPassword(email: string, code: string, newPassword: string): Promise<void>;
  signOut(): Promise<void>;
  /**
   * Optional: calls the listener when the session changes outside a sign-in step (for example
   * it was ended by the API). Returns the unsubscribe function.
   */
  subscribe?(listener: (session: Session | null) => void): () => void;
}

/** Cognito error names the UI shows a specific message for. */
export type AuthErrorKind =
  | 'wrongPassword'
  | 'notConfirmed'
  | 'userExists'
  | 'badPassword'
  | 'badCode'
  | 'expiredCode'
  | 'codeNotSent'
  | 'tooMany'
  | 'generic';

/**
 * The auth call that failed. Cognito uses the same error name for different problems in
 * different calls, so the message depends on the call as well as the name.
 */
export type AuthAction =
  | 'signIn'
  | 'signUp'
  | 'confirmSignUp'
  | 'resendCode'
  | 'completeNewPassword'
  | 'sendMfaCode'
  | 'forgotPassword'
  | 'confirmPassword';

/** Calls that set a new password. Only these can fail because the password is too weak. */
const SETS_PASSWORD: ReadonlySet<AuthAction> = new Set([
  'signUp',
  'completeNewPassword',
  'confirmPassword',
]);

/** Calls that send a password. Only these can fail because the password is wrong. */
const SENDS_PASSWORD: ReadonlySet<AuthAction> = new Set(['signIn', ...SETS_PASSWORD]);

/** Calls that ask Cognito to email a code. */
const SENDS_CODE: ReadonlySet<AuthAction> = new Set(['forgotPassword', 'resendCode']);

function errorName(err: unknown): string {
  return typeof err === 'object' && err !== null
    ? String((err as { code?: unknown; name?: unknown }).code ?? (err as { name?: unknown }).name)
    : '';
}

function kindByName(name: string): AuthErrorKind {
  switch (name) {
    case 'NotAuthorizedException':
    case 'UserNotFoundException':
      return 'wrongPassword';
    case 'UserNotConfirmedException':
      return 'notConfirmed';
    case 'UsernameExistsException':
      return 'userExists';
    case 'InvalidPasswordException':
    case 'InvalidParameterException':
      return 'badPassword';
    case 'CodeMismatchException':
      return 'badCode';
    case 'ExpiredCodeException':
      return 'expiredCode';
    case 'LimitExceededException':
    case 'TooManyRequestsException':
    case 'TooManyFailedAttemptsException':
      return 'tooMany';
    default:
      return 'generic';
  }
}

/**
 * Chooses the message for a failed auth call. A password message is shown only for a call that
 * sends a password: for example Cognito answers InvalidParameterException to forgotPassword when
 * the account has no verified email, and that has nothing to do with the password.
 */
export function authErrorKind(err: unknown, action: AuthAction): AuthErrorKind {
  const kind = kindByName(errorName(err));
  const aboutPassword =
    (kind === 'badPassword' && !SETS_PASSWORD.has(action)) ||
    (kind === 'wrongPassword' && !SENDS_PASSWORD.has(action));
  if (!aboutPassword) return kind;
  return SENDS_CODE.has(action) ? 'codeNotSent' : 'generic';
}

function decodeSegment(segment: string): unknown {
  const b64 = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

/**
 * Reads the claims the UI needs from an ID token. The API checks the signature; the UI only
 * uses these claims to choose what to show.
 */
export function sessionFromIdToken(idToken: string): Session | null {
  const payload = idToken.split('.')[1];
  if (!payload) return null;
  let claims: Record<string, unknown>;
  try {
    claims = decodeSegment(payload) as Record<string, unknown>;
  } catch {
    return null;
  }
  const sub = typeof claims.sub === 'string' ? claims.sub : '';
  const exp = typeof claims.exp === 'number' ? claims.exp : 0;
  if (!sub || !exp) return null;
  const rawGroups = Array.isArray(claims['cognito:groups']) ? claims['cognito:groups'] : [];
  const groups = rawGroups.filter((g): g is Group => g === 'ngo' || g === 'donor');
  const ngoId = claims['custom:ngoId'];
  return {
    sub,
    email: typeof claims.email === 'string' ? claims.email : '',
    name: typeof claims.name === 'string' && claims.name ? claims.name : undefined,
    groups,
    ngoId: typeof ngoId === 'string' && ngoId ? ngoId : undefined,
    idToken,
    expiresAt: exp,
  };
}
