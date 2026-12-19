import { describe, expect, it, vi } from 'vitest';
import { createApiClient } from './client';

const respond = (status: number) => async () =>
  new Response(JSON.stringify(status === 200 ? { data: [], meta: { hasNext: false } } : {}), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('createApiClient', () => {
  it('sends the raw token and reports a 401', async () => {
    const onUnauthorized = vi.fn();
    const fetch = vi.fn<(req: Request) => Promise<Response>>(respond(401));
    const client = createApiClient({
      baseUrl: 'https://api.test',
      getToken: async () => 'opaque',
      fetch,
      onUnauthorized,
    });
    await client.GET('/me/wishes');
    expect(fetch.mock.calls[0]?.[0]?.headers.get('Authorization')).toBe('opaque');
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('does not report other answers', async () => {
    const onUnauthorized = vi.fn();
    for (const status of [200, 403, 404, 500]) {
      const client = createApiClient({
        baseUrl: 'https://api.test',
        getToken: async () => undefined,
        fetch: respond(status),
        onUnauthorized,
      });
      await client.GET('/wishes');
    }
    expect(onUnauthorized).not.toHaveBeenCalled();
  });
});
