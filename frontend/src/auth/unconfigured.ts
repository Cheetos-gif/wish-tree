import type { AuthService } from './types';

const notConfigured = () =>
  Promise.reject(Object.assign(new Error('Auth not configured'), { code: 'NotConfigured' }));

/** Used when the Cognito env vars are missing (for example a fresh clone): always signed out. */
export const unconfiguredAuth: AuthService = {
  getSession: async () => null,
  signIn: notConfigured,
  completeNewPassword: notConfigured,
  sendMfaCode: notConfigured,
  signUp: notConfigured,
  confirmSignUp: notConfigured,
  resendCode: notConfigured,
  forgotPassword: notConfigured,
  confirmPassword: notConfigured,
  signOut: async () => {},
};
