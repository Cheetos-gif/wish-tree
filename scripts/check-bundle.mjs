// Checks that a production frontend build carries no offline-only code, and that the offline
// mode cannot be built. Run after `pnpm build` (pnpm check does).
//
//   node scripts/check-bundle.mjs [distDir]
//
// The local sign-in page, its session endpoint, the sample account emails and the local bucket
// and loopback addresses must be absent. Translation strings may stay: they are shared by both
// dictionaries and grant nothing.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ScriptError, isMain, main, repoPath, run } from './process.mjs';

export const FORBIDDEN = [
  '/__local',
  '@local.test',
  'wishtree.localSession',
  'LocalSignIn',
  'createLocalAuth',
  'wish-tree-local-',
  'localhost:',
  '127.0.0.1',
];

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)],
  );
}

/** Returns "file: text" for each forbidden text found in the built files. */
export function scanDist(dir) {
  if (!existsSync(dir)) throw new ScriptError(`${dir} does not exist. Run pnpm build first.`, 2);
  const found = [];
  for (const file of files(dir)) {
    if (!/\.(js|mjs|css|html|json|map|txt)$/.test(file)) continue;
    const text = readFileSync(file, 'utf8');
    for (const needle of FORBIDDEN) {
      if (text.includes(needle)) found.push(`${path.relative(dir, file)}: ${needle}`);
    }
  }
  return found;
}

/**
 * Returns the built scripts, styles and pages that hold a `data:` image or font. The site's
 * Content Security Policy (infra/lib/security-headers.ts) has no `data:` in img-src or font-src,
 * so the browser would block it, and the page would lose the image on the deployed site only.
 * Vite turns any small file imported from src/ into one: keep such files in public/.
 * (An SVG that carries its own embedded image is fine: it loads as one image.)
 */
export function scanDataUrls(dir) {
  if (!existsSync(dir)) throw new ScriptError(`${dir} does not exist. Run pnpm build first.`, 2);
  return files(dir)
    .filter((file) => /\.(js|mjs|css|html)$/.test(file))
    .filter((file) => /data:(?:image|font)\//.test(readFileSync(file, 'utf8')))
    .map((file) => path.relative(dir, file));
}

/** `vite build --mode offline` must fail with the development-only error. */
export async function offlineBuildRefused(frontendDir = repoPath('frontend')) {
  const vite = path.join(frontendDir, 'node_modules', 'vite', 'bin', 'vite.js');
  const r = await run(
    process.execPath,
    [vite, 'build', '--mode', 'offline', '--outDir', 'dist-offline-check'],
    {
      cwd: frontendDir,
      capture: true,
      allowFailure: true,
    },
  );
  return (
    r.code !== 0 && `${r.stdout}${r.stderr}`.includes('offline mode only runs the local dev server')
  );
}

async function checkBundle(dist = repoPath('frontend', 'dist')) {
  const found = scanDist(dist);
  if (found.length > 0) {
    throw new ScriptError(`The production build contains offline-only code:\n${found.join('\n')}`);
  }
  const dataUrls = scanDataUrls(dist);
  if (dataUrls.length > 0) {
    throw new ScriptError(
      `The production build has a data: image or font, which the site's Content Security Policy blocks. Move the file to frontend/public:\n${dataUrls.join('\n')}`,
    );
  }
  if (!(await offlineBuildRefused())) {
    throw new ScriptError(
      'vite build --mode offline did not fail with the development-only error.',
    );
  }
  console.log('Production bundle has no local sign-in or data: URLs; offline build is refused.');
}

if (isMain(import.meta.url)) {
  main(() => checkBundle(process.argv[2] ? path.resolve(process.argv[2]) : undefined));
}
