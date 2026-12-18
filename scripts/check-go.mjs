// Formatting, vet, lint and race-enabled tests for the Go backend.
//
//   pnpm test:go
//
// golangci-lint is optional only when it is not installed; any lint finding or crash fails.
// The race detector needs cgo and a C compiler. Without one this fails and points to the
// checks container (`make check`) rather than silently dropping -race.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { findExecutable, isMain, main, repoRoot, run, ScriptError } from './process.mjs';

const GO_HINT = 'Install Go 1.26 (https://go.dev/dl/) or run `make check` to use the container.';
const SKIP_DIRS = new Set(['node_modules', 'vendor', '.git', 'tmp']);

/** Lists .go files under dir (relative to dir, forward slashes), skipping dependency folders. */
export async function listGoFiles(dir) {
  const out = [];
  async function walk(rel) {
    const entries = await readdir(path.join(dir, rel), { withFileTypes: true });
    for (const entry of entries) {
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) await walk(child);
      } else if (entry.isFile() && entry.name.endsWith('.go')) {
        out.push(child);
      }
    }
  }
  await walk('');
  return out.sort();
}

/** Splits a list into chunks so a command line stays short enough for every platform. */
export function chunk(items, size = 100) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

/** Fails unless cgo is enabled and its C compiler can be found. */
export async function requireCgo({ cwd, env = process.env }) {
  const { stdout } = await run('go', ['env', 'CGO_ENABLED', 'CC'], {
    cwd,
    env,
    capture: true,
    missingHint: GO_HINT,
  });
  const [enabled, cc] = stdout.split(/\r?\n/);
  const compiler = (cc ?? '').trim().split(/\s+/)[0];
  if (enabled?.trim() !== '1' || !compiler || !findExecutable(compiler, env)) {
    throw new ScriptError(
      'The race detector needs cgo and a C compiler' +
        (compiler ? ` (${compiler} was not found)` : '') +
        '. Install one (gcc, clang, or MinGW-w64 on Windows) or run `make check`, ' +
        'which runs these checks in the container.',
    );
  }
}

export async function checkGo({ root = repoRoot, env = process.env, log = console } = {}) {
  const backend = path.join(root, 'backend');
  const files = await listGoFiles(backend);
  const unformatted = [];
  for (const group of chunk(files)) {
    const { stdout } = await run('gofmt', ['-l', ...group], {
      cwd: backend,
      env,
      capture: true,
      missingHint: GO_HINT,
    });
    unformatted.push(...stdout.split(/\r?\n/).filter(Boolean));
  }
  if (unformatted.length > 0) {
    throw new ScriptError(`gofmt needed on:\n${unformatted.join('\n')}`);
  }
  await run('go', ['vet', './...'], { cwd: backend, env, missingHint: GO_HINT });
  const lint = findExecutable('golangci-lint', env);
  if (lint) {
    await run(lint, ['run', './...'], { cwd: backend, env });
  } else {
    log.warn('golangci-lint is not installed, skipping lint (see README; `make check` runs it).');
  }
  await requireCgo({ cwd: backend, env });
  await run('go', ['test', '-race', './...'], { cwd: backend, env, missingHint: GO_HINT });
}

if (isMain(import.meta.url)) {
  main(async () => {
    if (process.argv.length > 2) throw new ScriptError(`Unknown argument: ${process.argv[2]}`, 2);
    await checkGo();
  });
}
