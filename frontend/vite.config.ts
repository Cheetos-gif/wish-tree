import { defineConfig, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';
import { serviceWorker } from './vite.sw';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** An http(s) origin on a loopback host, with nothing after the port. */
function loopbackOrigin(name: string, raw: string): string {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`${name} is not a URL: ${raw}`);
  }
  if (
    (u.protocol !== 'http:' && u.protocol !== 'https:') ||
    !LOOPBACK_HOSTS.has(u.hostname) ||
    u.username ||
    u.password ||
    (u.pathname !== '/' && u.pathname !== '') ||
    u.search ||
    u.hash
  ) {
    throw new Error(`${name} must be a loopback origin such as http://localhost:5173, not ${raw}`);
  }
  return u.origin;
}

/** The API URL Vite proxies to: a loopback address, or the api service inside Compose. */
function proxyTarget(raw: string): string {
  const u = new URL(raw);
  if (u.protocol !== 'http:' || !(LOOPBACK_HOSTS.has(u.hostname) || u.hostname === 'api')) {
    throw new Error(`LOCAL_API_PROXY_TARGET must be http://localhost:<port> or http://api:8080`);
  }
  return u.origin;
}

// Two shapes:
// - Normal (`vite`, `vite build`): envDir is the repo root, so the root .env feeds VITE_* values
//   for a deployed stack. __LOCAL_DEV__ is false whatever the environment says.
// - Offline (`vite serve --mode offline`, started by make up): talks to the local Go API through
//   the proxies below. It reads no root .env or AWS settings. It cannot be built.
export default defineConfig(({ command, mode }) => {
  if (mode === 'offline' && command === 'build') {
    throw new Error(
      'The offline mode only runs the local dev server. Build without --mode offline for a deployed stack.',
    );
  }
  const local = mode === 'offline' && command === 'serve';
  const env = process.env;
  const webOrigin = local
    ? loopbackOrigin('LOCAL_WEB_ORIGIN', env.LOCAL_WEB_ORIGIN || 'http://localhost:5173')
    : '';
  const s3Public = local
    ? loopbackOrigin(
        'LOCAL_S3_PUBLIC_ENDPOINT',
        env.LOCAL_S3_PUBLIC_ENDPOINT || 'http://localhost:8333',
      )
    : '';
  const target = local ? proxyTarget(env.LOCAL_API_PROXY_TARGET || 'http://localhost:8080') : '';
  const proxy: Record<string, ProxyOptions> = {
    '/api': { target, rewrite: (p) => p.replace(/^\/api/, '') || '/' },
    '/__local': { target },
    '/cdn': { target },
  };

  return {
    plugins: [react(), serviceWorker()],
    // Offline mode must not read the root .env (a deployed stack's settings).
    envDir: local ? '../docker/local' : '..',
    define: {
      // amazon-cognito-identity-js expects Node's `global`.
      global: 'globalThis',
      __LOCAL_DEV__: JSON.stringify(local),
      __LOCAL_WEB_ORIGIN__: JSON.stringify(webOrigin),
      __LOCAL_S3_PUBLIC_ENDPOINT__: JSON.stringify(s3Public),
      // The dev servers register the service worker only when asked (it can hold on to old
      // files while you work). Builds always do.
      __SW_IN_DEV__: JSON.stringify(command === 'serve' && env.LOCAL_SERVICE_WORKER === '1'),
    },
    build: { sourcemap: false },
    server: local
      ? {
          // 0.0.0.0 inside the container; Compose publishes the port on 127.0.0.1 only.
          host: env.LOCAL_VITE_HOST || '127.0.0.1',
          port: 5173,
          strictPort: true,
          // The browser reaches Vite on the published port, which may differ from 5173.
          hmr: { clientPort: Number(new URL(webOrigin).port || 80) },
          // Bind mounts from Windows and macOS hosts don't deliver file events.
          watch: env.LOCAL_VITE_POLL === '1' ? { usePolling: true, interval: 300 } : undefined,
          proxy,
        }
      : undefined,
  };
});
