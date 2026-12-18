// Prepares the offline stack's data: builds the existing demo fixtures with the local table names
// and CDN, then runs the local API's `init` or `seed` command on them. Existing data is never
// overwritten. Runs inside the Compose `init` service; needs APP_ENV=local.
//
//   node scripts/local-init.mjs [init|seed]
//
// LOCAL_DEVSERVER names the compiled devserver (default: wish-tree-local on PATH).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { ScriptError, isMain, main, repoPath, run } from './process.mjs';

export const WISHES_TABLE = 'wish-tree-local-wishes';
export const NGOS_TABLE = 'wish-tree-local-ngos';

/** Builds the environment for scripts/demo-wishes.mjs from the local web origin. */
export function fixtureEnv(env) {
  const origin = env.LOCAL_WEB_ORIGIN;
  if (!origin) throw new ScriptError('Set LOCAL_WEB_ORIGIN, for example http://localhost:5173.', 2);
  return {
    ...env,
    WISHES_TABLE,
    NGOS_TABLE,
    CDN_URL: `${origin.replace(/\/+$/, '')}/cdn`,
  };
}

export async function localInit({ command = 'init', env = process.env } = {}) {
  if (command !== 'init' && command !== 'seed') {
    throw new ScriptError(`Unknown command "${command}". Use init or seed.`, 2);
  }
  if (env.APP_ENV !== 'local') {
    throw new ScriptError('APP_ENV must be local: this script only prepares the offline stack.', 2);
  }
  const fixtures = mkdtempSync(path.join(tmpdir(), 'wish-tree-fixtures-'));
  try {
    await run(process.execPath, [repoPath('scripts', 'demo-wishes.mjs'), fixtures], {
      env: fixtureEnv(env),
    });
    await run(
      env.LOCAL_DEVSERVER || 'wish-tree-local',
      [command, `--fixtures=${fixtures}`, `--images=${repoPath('scripts', 'demo-images')}`],
      { env, missingHint: 'Run this inside the Compose init service (make up).' },
    );
  } finally {
    rmSync(fixtures, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  main(() => localInit({ command: process.argv[2] ?? 'init' }));
}
