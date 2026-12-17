const env = import.meta.env;
const trimSlash = (s: string | undefined) => (s ?? '').trim().replace(/\/+$/, '');

/** Values from the CDK stack outputs (VITE_* in the root .env, or Amplify env vars). */
export const config = {
  apiUrl: trimSlash(env.VITE_API_URL),
  region: env.VITE_AWS_REGION?.trim() || 'ap-south-1',
  userPoolId: env.VITE_COGNITO_USER_POOL_ID?.trim() ?? '',
  clientId: env.VITE_COGNITO_CLIENT_ID?.trim() ?? '',
  cdnUrl: trimSlash(env.VITE_CDN_URL),
};
