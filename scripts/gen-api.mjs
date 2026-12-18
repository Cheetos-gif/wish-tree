// Regenerates the Go and TypeScript API types from openapi/openapi.yaml.
//
//   pnpm gen:api            writes backend/internal/api/api.gen.go and shared/src/api/openapi.gen.ts
//   pnpm check:generated    generates into a temporary directory and fails when either committed
//                           file differs; the checkout is never modified.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as prettier from 'prettier';
import { isMain, main, pnpmCommand, repoRoot, run, runPnpm, ScriptError } from './process.mjs';

const GO_HINT = 'Install Go 1.26 (https://go.dev/dl/) or run `make gen` to use the container.';

/** Generates both outputs. Paths are absolute; the TypeScript output is Prettier-formatted. */
export async function generate({
  root = repoRoot,
  goOut,
  tsOut,
  scriptCommand,
  env = process.env,
}) {
  const apiDir = path.join(root, 'backend', 'internal', 'api');
  // Fail before doing any work when pnpm's context is missing.
  pnpmCommand(scriptCommand, env);
  await run(
    'go',
    [
      'tool',
      'oapi-codegen',
      '-config',
      'oapi-codegen.yaml',
      '-o',
      goOut,
      path.join(root, 'openapi', 'openapi.yaml'),
    ],
    { cwd: apiDir, env, missingHint: GO_HINT },
  );
  await runPnpm(
    scriptCommand,
    ['exec', 'openapi-typescript', path.join(root, 'openapi', 'openapi.yaml'), '-o', tsOut],
    { cwd: root, env, capture: true },
  );
  await formatTypeScript(tsOut, path.join(root, 'shared', 'src', 'api', 'openapi.gen.ts'));
}

/**
 * Formats a TypeScript file with the Prettier configuration that applies to configFor, so a
 * temporary output is formatted exactly as the committed one would be.
 */
export async function formatTypeScript(file, configFor) {
  const options = (await prettier.resolveConfig(configFor, { editorconfig: true })) ?? {};
  const source = await readFile(file, 'utf8');
  await writeFile(file, await prettier.format(source, { ...options, filepath: configFor }));
}

/** Compares generated files byte for byte. Returns the relative paths that differ or are missing. */
export async function compare(pairs, root = repoRoot) {
  const stale = [];
  for (const [generated, committed] of pairs) {
    const want = await readFile(generated);
    let have;
    try {
      have = await readFile(committed);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
    if (!have || !want.equals(have)) stale.push(path.relative(root, committed));
  }
  return stale;
}

export async function genApi({
  check = false,
  root = repoRoot,
  env = process.env,
  generator = generate,
} = {}) {
  const goTarget = path.join(root, 'backend', 'internal', 'api', 'api.gen.go');
  const tsTarget = path.join(root, 'shared', 'src', 'api', 'openapi.gen.ts');
  if (!check) {
    await generator({ root, goOut: goTarget, tsOut: tsTarget, scriptCommand: 'pnpm gen:api', env });
    console.log('Generated API types from openapi/openapi.yaml.');
    return;
  }
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wish-tree-gen-'));
  try {
    const goOut = path.join(dir, 'api.gen.go');
    const tsOut = path.join(dir, 'openapi.gen.ts');
    await generator({ root, goOut, tsOut, scriptCommand: 'pnpm check:generated', env });
    const stale = await compare(
      [
        [goOut, goTarget],
        [tsOut, tsTarget],
      ],
      root,
    );
    if (stale.length > 0) {
      throw new ScriptError(
        `Generated API types are out of date: ${stale.join(', ')}. ` +
          'Run `pnpm gen:api` and commit the result.',
      );
    }
    console.log('Generated API types are up to date.');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== '--check');
  main(async () => {
    if (unknown.length > 0) throw new ScriptError(`Unknown argument: ${unknown[0]}`, 2);
    await genApi({ check: args.includes('--check') });
  });
}
