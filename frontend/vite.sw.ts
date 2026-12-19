import { createHash } from 'node:crypto';
import path from 'node:path';
import { build, type Plugin } from 'vite';
import { precacheList } from './src/sw/rules';

const ENTRY = 'src/sw/sw.ts';

/** Bundles src/sw/sw.ts into one classic script (service workers can't rely on modules). */
async function bundleWorker(root: string, precache: string[], version: string): Promise<string> {
  const out = await build({
    configFile: false,
    root,
    logLevel: 'warn',
    publicDir: false,
    define: {
      __SW_PRECACHE__: JSON.stringify(precache),
      __SW_VERSION__: JSON.stringify(version),
    },
    build: {
      write: false,
      sourcemap: false,
      minify: true,
      lib: { entry: path.resolve(root, ENTRY), formats: ['iife'], name: 'wishTreeWorker' },
    },
  });
  for (const result of Array.isArray(out) ? out : [out]) {
    if (!('output' in result)) continue;
    const chunk = result.output.find((o) => o.type === 'chunk');
    if (chunk && chunk.type === 'chunk') return chunk.code;
  }
  throw new Error('The service worker build produced no script');
}

/**
 * Serves /sw.js. A build emits it with the list of built files to keep offline. The dev server
 * builds it on request with an empty list: it shows notifications but caches nothing, so hot
 * reload keeps working.
 */
export function serviceWorker(): Plugin {
  let root = '';
  return {
    name: 'wish-tree-service-worker',
    configResolved(c) {
      root = c.root;
    },
    configureServer(server) {
      server.middlewares.use('/sw.js', (_req, res, next) => {
        bundleWorker(root, [], 'dev').then((code) => {
          res.setHeader('Content-Type', 'text/javascript');
          res.setHeader('Cache-Control', 'no-cache');
          res.end(code);
        }, next);
      });
    },
    async generateBundle(_options, bundle) {
      const precache = precacheList(Object.keys(bundle));
      const version = createHash('sha256').update(precache.join('\n')).digest('hex').slice(0, 12);
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: await bundleWorker(root, precache, version),
      });
    },
  };
}
