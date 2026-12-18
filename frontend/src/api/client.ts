import createClient, { type Client } from 'openapi-fetch';
import type { paths } from '@wish-tree/shared';
import { ApiFailure } from './errors';

export type ApiClient = Client<paths>;

interface Options {
  baseUrl: string;
  /** The raw Cognito ID token, or undefined when signed out. */
  getToken: () => Promise<string | undefined>;
  fetch?: (input: Request) => Promise<Response>;
  /** Called when the API answers 401, so the app can drop a session the API no longer knows. */
  onUnauthorized?: () => void;
}

/** A typed client for openapi/openapi.yaml. Sends the ID token on every call when signed in. */
export function createApiClient({ baseUrl, getToken, fetch, onUnauthorized }: Options): ApiClient {
  const baseFetch = fetch ?? ((req: Request) => globalThis.fetch(req));
  const client = createClient<paths>({
    baseUrl,
    fetch: async (req) => {
      if (!baseUrl) throw new ApiFailure(0, 'not_configured', 'VITE_API_URL is not set');
      try {
        return await baseFetch(req);
      } catch (e) {
        if (e instanceof ApiFailure) throw e;
        throw new ApiFailure(0, 'network', e instanceof Error ? e.message : 'Network error');
      }
    },
  });
  client.use({
    async onRequest({ request }) {
      const token = await getToken().catch(() => undefined);
      if (token) request.headers.set('Authorization', token);
      return request;
    },
    onResponse({ response }) {
      if (response.status === 401) onUnauthorized?.();
      return response;
    },
  });
  return client;
}
