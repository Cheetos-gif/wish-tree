const env = import.meta.env;
const trimSlash = (s: string | undefined) => (s ?? '').trim().replace(/\/+$/, '');

/**
 * Values from the CDK stack outputs (VITE_* in the root .env, or Amplify env vars).
 *
 * In the offline dev server (__LOCAL_DEV__) the API is the Vite proxy at /api and images come
 * from the local /cdn route on the configured web origin. VITE_* and Cognito settings are not
 * read there.
 */
export const config = __LOCAL_DEV__
  ? {
      apiUrl: '/api',
      region: 'ap-southeast-2',
      userPoolId: '',
      clientId: '',
      cdnUrl: `${__LOCAL_WEB_ORIGIN__}/cdn`,
    }
  : {
      apiUrl: trimSlash(env.VITE_API_URL),
      region: env.VITE_AWS_REGION?.trim() || 'ap-south-1',
      userPoolId: env.VITE_COGNITO_USER_POOL_ID?.trim() ?? '',
      clientId: env.VITE_COGNITO_CLIENT_ID?.trim() ?? '',
      cdnUrl: trimSlash(env.VITE_CDN_URL),
    };
