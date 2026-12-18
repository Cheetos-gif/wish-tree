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
  | 'tooMany'
  | 'generic';

export function authErrorKind(err: unknown): AuthErrorKind {
  const name =
    typeof err === 'object' && err !== null
      ? String((err as { code?: unknown; name?: unknown }).code ?? (err as { name?: unknown }).name)
      : '';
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
