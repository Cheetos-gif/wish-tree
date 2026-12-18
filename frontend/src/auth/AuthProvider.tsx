import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { AuthService, Group, Session } from './types';

type Status = 'loading' | 'signedOut' | 'signedIn';

interface AuthState {
  status: Status;
  session: Session | null;
  service: AuthService;
  /** Call after a sign-in step returns a session. */
  setSession: (s: Session | null) => void;
  signOut: () => Promise<void>;
  hasGroup: (g: Group) => boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ service, children }: { service: AuthService; children: ReactNode }) {
  const [session, setSessionState] = useState<Session | null>(null);
  const [status, setStatus] = useState<Status>('loading');

  const setSession = useCallback((s: Session | null) => {
    setSessionState(s);
    setStatus(s ? 'signedIn' : 'signedOut');
  }, []);

  useEffect(() => {
    let live = true;
    service
      .getSession()
      .catch(() => null)
      .then((s) => {
        if (live) setSession(s);
      });
    return () => {
      live = false;
    };
  }, [service, setSession]);

  useEffect(() => service.subscribe?.((s) => setSession(s)), [service, setSession]);

  const signOut = useCallback(async () => {
    await service.signOut();
    setSession(null);
  }, [service, setSession]);

  const value = useMemo<AuthState>(
    () => ({
      status,
      session,
      service,
      setSession,
      signOut,
      hasGroup: (g) => session?.groups.includes(g) ?? false,
    }),
    [status, session, service, setSession, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
