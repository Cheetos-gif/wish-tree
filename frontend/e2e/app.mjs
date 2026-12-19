// A production build of the web app on localhost, for the checks that need a real browser and a
// real build: the install and offline test (src/pwa/pwa.browser.test.ts) and Lighthouse
// (pnpm test:lighthouse). It needs no AWS and no Docker.
//
// - startApi(): a fake API on its own origin, like the real one on API Gateway. It answers the
//   signed-out pages (the wish board and a wish) and allows any origin, as the real API does.
// - buildApp(): `vite build` with VITE_* settings that point at that fake API.
// - serveApp(): serves the build the way Amplify does: hashed files cached for a year, every
//   other path falls back to index.html, text compressed.
//
// The service worker needs a secure origin; http://127.0.0.1 counts as one.

import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

export const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

// ---------- fake API ----------

const NOW = '2026-12-10T10:00:00Z';
// No redactedImageUrl: the app shows only https CDN images, and there is no https here.
const wish = (wishId, over = {}) => ({
  wishId,
  status: 'Open',
  city: 'Siliguri',
  wishText: 'I like drawing birds. I would like colour pencils of my own.',
  childAge: 8,
  giftIdea: 'Set of 24 colour pencils',
  giftPrice: 300,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const WISHES = [
  wish('w1'),
  wish('w2', { city: 'Kolkata', wishText: 'I want a football to play with my friends.' }),
  wish('w3', { city: 'Pune', giftIdea: undefined, giftPrice: undefined }),
];

/** @param {import('node:http').ServerResponse} res */
function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** @param {import('node:http').Server} server */
async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(undefined));
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('The server has no port');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve(undefined));
      }),
  };
}

/** The fake API. Returns its origin and a close function. */
export function startApi() {
  const server = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://api');
    if (req.method === 'GET' && url.pathname === '/wishes') {
      json(res, 200, { data: WISHES, meta: { hasNext: false } });
      return;
    }
    const one = /^\/wishes\/([^/]+)$/.exec(url.pathname);
    const found = one && WISHES.find((w) => w.wishId === one[1]);
    if (req.method === 'GET' && found) {
      json(res, 200, { data: found });
      return;
    }
    json(res, 404, { error: { code: 'not_found', message: 'not_found' } });
  });
  return listen(server);
}

// ---------- build ----------

/**
 * Builds the app into outDir with Vite, in a child process so the build runs as a production
 * build (NODE_ENV) and from frontend/ (Tailwind finds its files from the working directory).
 */
export async function buildApp({ outDir, apiOrigin }) {
  const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    VITE_API_URL: apiOrigin,
    VITE_CDN_URL: 'https://cdn.test',
    VITE_COGNITO_USER_POOL_ID: 'ap-southeast-2_TEST',
    VITE_COGNITO_CLIENT_ID: 'testclient',
    VITE_AWS_REGION: 'ap-southeast-2',
  };
  const child = spawn(
    process.execPath,
    [vite, 'build', '--outDir', outDir, '--emptyOutDir', '--logLevel', 'warn'],
    { cwd: FRONTEND, env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  });
  if (code !== 0) throw new Error(`vite build failed (exit ${code}):\n${output}`);
}

// ---------- static server ----------

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};
const COMPRESS = /^(text\/|application\/(json|manifest\+json)|image\/svg)/;

async function fileAt(file) {
  try {
    return (await stat(file)).isFile() ? file : null;
  } catch {
    return null;
  }
}

/** Serves a build directory. Returns its origin and a close function. */
export function serveApp(dir) {
  const root = path.resolve(dir);
  const server = createServer((req, res) => {
    void (async () => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405);
        res.end();
        return;
      }
      const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://web').pathname);
      const wanted = path.resolve(root, `.${pathname}`);
      if (wanted !== root && !wanted.startsWith(root + path.sep)) {
        res.writeHead(404);
        res.end();
        return;
      }
      // Like Amplify's rewrite: a path with no file behind it is a route of the app.
      let file = await fileAt(wanted);
      if (!file && !path.extname(pathname)) file = path.join(root, 'index.html');
      if (!file) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
        return;
      }
      const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
      const headers = {
        'Content-Type': type,
        'Cache-Control': pathname.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      };
      let body = await readFile(file);
      if (COMPRESS.test(type) && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
        body = gzipSync(body);
        headers['Content-Encoding'] = 'gzip';
        headers.Vary = 'Accept-Encoding';
      }
      res.writeHead(200, { ...headers, 'Content-Length': body.length });
      res.end(req.method === 'HEAD' ? undefined : body);
    })().catch((err) => {
      res.writeHead(500);
      res.end(String(err));
    });
  });
  return listen(server);
}
