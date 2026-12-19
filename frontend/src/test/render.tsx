import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import App from '../App';
import { ApiProvider } from '../api/ApiProvider';
import { createApiClient } from '../api/client';
import type { PreparePhoto } from '../api/imagePrep';
import type { Transport } from '../api/upload';
import { AuthProvider } from '../auth/AuthProvider';
import type { AuthService, Group, Session } from '../auth/types';

export const CDN = 'https://cdn.test';
export const API = 'https://api.test';

export function makeSession(group: Group | null, extra: Partial<Session> = {}): Session {
  return {
    sub: group === 'ngo' ? 'staff-1' : 'donor-1',
    email: group === 'ngo' ? 'staff@example.org' : 'donor@example.com',
    name: 'Asha',
    groups: group ? [group] : [],
    ngoId: group === 'ngo' ? 'ngo-1' : undefined,
    idToken: `token-${group ?? 'none'}`,
    expiresAt: Math.floor(Date.now() / 1000) + 3600,
    ...extra,
  };
}

/** An auth service with a fixed session. Sign-in calls fail unless a test replaces them. */
export function fakeAuth(session: Session | null): AuthService {
  const no = () => Promise.reject(new Error('not in this test'));
  return {
    getSession: vi.fn(async () => session),
    signIn: vi.fn(no),
    completeNewPassword: vi.fn(no),
    sendMfaCode: vi.fn(no),
    signUp: vi.fn(no),
    confirmSignUp: vi.fn(no),
    resendCode: vi.fn(no),
    forgotPassword: vi.fn(no),
    confirmPassword: vi.fn(no),
    signOut: vi.fn(async () => undefined),
  };
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

export const apiError = (status: number, code: string, message = code) =>
  json({ error: { code, message } }, status);

type RouteHandler = (ctx: {
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
}) => unknown;

export interface ApiCall {
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  auth: string | null;
}

/**
 * A fake API. Routes look like "GET /wishes/:wishId". A handler returns a Response, or any
 * value, which is sent as JSON with status 200. Unknown routes fail the test with a 500.
 */
export function fakeApi(routes: Record<string, RouteHandler>) {
  const calls: ApiCall[] = [];
  const table = Object.entries(routes).map(([key, handler]) => {
    const [method, pattern = ''] = key.split(' ');
    const names: string[] = [];
    const re = new RegExp(
      '^' + pattern.replace(/:(\w+)/g, (_, n: string) => (names.push(n), '([^/]+)')) + '$',
    );
    return { method, re, names, handler };
  });
  const fetch = async (req: Request) => {
    const url = new URL(req.url);
    const path = url.pathname;
    const text = await req.text();
    const body = text ? JSON.parse(text) : undefined;
    calls.push({
      method: req.method,
      path,
      query: url.searchParams,
      body,
      auth: req.headers.get('Authorization'),
    });
    for (const r of table) {
      const m = r.method === req.method ? r.re.exec(path) : null;
      if (!m) continue;
      const params = Object.fromEntries(
        r.names.map((n, i) => [n, decodeURIComponent(m[i + 1] ?? '')]),
      );
      const out = await r.handler({ params, query: url.searchParams, body });
      return out instanceof Response ? out : json(out);
    }
    return apiError(500, 'internal_error', `No fake route for ${req.method} ${path}`);
  };
  return { fetch, calls };
}

interface RenderOptions {
  session?: Session | null;
  routes?: Record<string, RouteHandler>;
  transport?: Transport;
  prepare?: PreparePhoto;
  auth?: AuthService;
  /** Passed to the API client, as main.tsx does for the offline sign-in. */
  onUnauthorized?: () => void;
}

/** jsdom cannot decode images, so tests stand in for the browser: every photo becomes a JPEG. */
export const fakePrepare: PreparePhoto = async (photo) => new Blob([photo], { type: 'image/jpeg' });

/** Renders the whole app (layout, routes, providers) at a path, with fakes for the edges. */
export function renderApp(path: string, opts: RenderOptions = {}) {
  const session = opts.session ?? null;
  const auth = opts.auth ?? fakeAuth(session);
  const api = fakeApi(opts.routes ?? {});
  const client = createApiClient({
    baseUrl: API,
    getToken: async () => (opts.auth ? (await auth.getSession())?.idToken : session?.idToken),
    fetch: api.fetch,
    onUnauthorized: opts.onUnauthorized,
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  const transport: Transport = opts.transport ?? (async (_f, _file, onProgress) => onProgress(1));
  const prepare = opts.prepare ?? fakePrepare;
  const user = userEvent.setup();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ApiProvider client={client} transport={transport} prepare={prepare}>
        <AuthProvider service={auth}>
          <MemoryRouter initialEntries={[path]}>
            <App />
          </MemoryRouter>
        </AuthProvider>
      </ApiProvider>
    </QueryClientProvider>,
  );
  return { ...view, user, calls: api.calls, auth };
}

/**
 * Runs axe on the page. Colour contrast is left out: jsdom does not compute styles. It is
 * checked in a real browser by `pnpm test:contrast` (frontend/e2e/contrast.mjs) instead.
 */
export async function expectNoAxeViolations(node: Element = document.body) {
  const results = await axe.run(node, {
    resultTypes: ['violations'],
    rules: { 'color-contrast': { enabled: false } },
  });
  const found = results.violations.map(
    (v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`,
  );
  if (found.length > 0)
    throw new Error(`axe found ${found.length} problem(s):\n${found.join('\n')}`);
}
