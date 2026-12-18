import { unconfiguredAuth } from './unconfigured';
import type { AuthService, Group, Session, SignInResult } from './types';

/**
 * Offline dev server only. main.tsx imports this module inside the __LOCAL_DEV__ branch, so
 * production builds do not contain it.
 *
 * Signs in as one of the local API's fixed fixture identities (POST /__local/session). The
 * session token is an opaque random string the local API keeps; it is not a JWT and grants
 * nothing outside the offline stack.
 */

const STORAGE_KEY = 'wishtree.localSession';
const SESSION_URL = '/__local/session';

export interface LocalAuthService extends AuthService {
  /** Forgets the session, for example after the API answered 401. */
  invalidate(): void;
  subscribe(listener: (session: Session | null) => void): () => void;
}

interface Options {
  fetch?: typeof globalThis.fetch;
  storage?: Storage | null;
  /** Seconds since the epoch. */
  now?: () => number;
}

interface SimpleStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** sessionStorage, as with Cognito; in memory for the page when storage is blocked. */
function sessionStore(storage: Storage | null | undefined): SimpleStorage {
  try {
    const s = storage === undefined ? window.sessionStorage : storage;
    if (!s) throw new Error('no storage');
    const probe = '__wishtree_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    const mem = new Map<string, string>();
    return {
      getItem: (k) => mem.get(k) ?? null,
      setItem: (k, v) => void mem.set(k, v),
      removeItem: (k) => void mem.delete(k),
    };
  }
}

const isGroup = (g: unknown): g is Group => g === 'donor' || g === 'ngo';

/** Accepts only the Session shape the local API returns. */
export function parseSession(raw: unknown): Session | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.sub !== 'string' ||
    !r.sub ||
    typeof r.email !== 'string' ||
    typeof r.idToken !== 'string' ||
    !r.idToken ||
    typeof r.expiresAt !== 'number' ||
    !Array.isArray(r.groups)
  ) {
    return null;
  }
  return {
    sub: r.sub,
    email: r.email,
    name: typeof r.name === 'string' && r.name ? r.name : undefined,
    groups: r.groups.filter(isGroup),
    ngoId: typeof r.ngoId === 'string' && r.ngoId ? r.ngoId : undefined,
    idToken: r.idToken,
    expiresAt: r.expiresAt,
  };
}

function authError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

export function createLocalAuth(options: Options = {}): LocalAuthService {
  const doFetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));
  const store = sessionStore(options.storage);
  const listeners = new Set<(session: Session | null) => void>();

  let current: Session | null = null;
  let restoring: Promise<Session | null> | null = null;
  let restored = false;

  const read = (): Session | null => {
    try {
      return parseSession(JSON.parse(store.getItem(STORAGE_KEY) ?? 'null'));
    } catch {
      return null;
    }
  };
  const set = (s: Session | null, notify = true) => {
    const changed = current?.idToken !== s?.idToken;
    current = s;
    try {
      if (s) store.setItem(STORAGE_KEY, JSON.stringify(s));
      else store.removeItem(STORAGE_KEY);
    } catch {
      // Storage full or blocked: the session lasts for this page.
    }
    if (notify && changed) for (const l of listeners) l(s);
  };
  const live = (s: Session | null) => (s && s.expiresAt > now() ? s : null);

  // Checks a stored token with the local API once per page load. Concurrent callers share it.
  const restore = (): Promise<Session | null> => {
    restoring ??= (async () => {
      const stored = live(read());
      if (!stored) {
        set(null, false);
        return null;
      }
      try {
        const res = await doFetch(SESSION_URL, {
          method: 'GET',
          headers: { Authorization: stored.idToken },
          cache: 'no-store',
        });
        if (res.status === 401) {
          set(null, false);
          return null;
        }
        const fresh = res.ok ? parseSession(await res.json()) : null;
        set(live(fresh) ?? stored, false);
      } catch {
        // The API is restarting: keep the stored session. A 401 later signs out.
        set(stored, false);
      }
      return current;
    })().finally(() => {
      restored = true;
    });
    return restoring;
  };

  const getSession = async (): Promise<Session | null> => {
    if (!restored) await restore();
    if (current && !live(current)) set(null);
    return current;
  };

  const signIn = async (email: string): Promise<SignInResult> => {
    const res = await doFetch(SESSION_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
      cache: 'no-store',
    });
    if (res.status === 401) throw authError('NotAuthorizedException', 'Unknown local identity');
    if (!res.ok) throw authError('LocalSessionFailed', `Local sign-in failed (${res.status})`);
    const session = live(parseSession(await res.json()));
    if (!session) throw authError('LocalSessionFailed', 'The local API returned no session');
    restored = true;
    set(session);
    return { kind: 'done', session };
  };

  const signOut = async () => {
    const token = current?.idToken ?? read()?.idToken;
    set(null);
    if (!token) return;
    try {
      await doFetch(SESSION_URL, {
        method: 'DELETE',
        headers: { Authorization: token },
        cache: 'no-store',
      });
    } catch {
      // Signed out on this page either way; the token expires on the API.
    }
  };

  return {
    // Account lifecycle steps belong to Cognito. Locally they stay explicit errors.
    ...unconfiguredAuth,
    getSession,
    signIn,
    signOut,
    invalidate: () => {
      restored = true;
      set(null);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
