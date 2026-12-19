import { config } from '../config';
import type { AuthService } from './types';

type Load = () => Promise<AuthService>;

const loadCognito: Load = async () => (await import('./cognito')).createCognitoAuth();

/**
 * True when this tab may hold a Cognito session: the key the Cognito library itself reads first
 * (CognitoUserPool.getCurrentUser) is in sessionStorage. Without it the library answers "signed
 * out" without looking further.
 */
function mayHaveSession(clientId: string): boolean {
  try {
    return (
      window.sessionStorage.getItem(`CognitoIdentityServiceProvider.${clientId}.LastAuthUser`) !==
      null
    );
  } catch {
    // Blocked storage: the Cognito service keeps tokens in memory, so a new page has none.
    return false;
  }
}

/**
 * The Cognito auth service, with the Cognito library downloaded only when it is needed: for a
 * sign-in step, or when this tab already holds a session. A signed-out visitor on the wish board
 * never downloads or runs it.
 */
export function createLazyCognitoAuth(
  clientId: string = config.clientId,
  load: Load = loadCognito,
): AuthService {
  let service: Promise<AuthService> | null = null;
  const get = () => {
    service ??= load().catch((err: unknown) => {
      service = null;
      throw err;
    });
    return service;
  };
  const loaded = () => service !== null;

  return {
    getSession: async () => {
      if (!loaded() && !mayHaveSession(clientId)) return null;
      return (await get()).getSession();
    },
    signIn: async (email, password) => (await get()).signIn(email, password),
    completeNewPassword: async (p) => (await get()).completeNewPassword(p),
    sendMfaCode: async (code) => (await get()).sendMfaCode(code),
    signUp: async (email, password, name) => (await get()).signUp(email, password, name),
    confirmSignUp: async (email, code) => (await get()).confirmSignUp(email, code),
    resendCode: async (email) => (await get()).resendCode(email),
    forgotPassword: async (email) => (await get()).forgotPassword(email),
    confirmPassword: async (email, code, p) => (await get()).confirmPassword(email, code, p),
    signOut: async () => (await get()).signOut(),
  };
}
