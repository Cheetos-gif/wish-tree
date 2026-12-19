// Runs every lib/*.test.ts with tsx's test runner. Node enumerates the files so the command works
// the same on every platform, without relying on shell glob expansion.
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main, runPnpm, ScriptError } from '../../scripts/process.mjs';

const infraDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

main(async () => {
  const files = (await readdir(path.join(infraDir, 'lib')))
    .filter((name) => name.endsWith('.test.ts'))
    .sort()
    .map((name) => path.join('lib', name));
  if (files.length === 0) throw new ScriptError('No infra tests found in infra/lib.');
  await runPnpm('pnpm --filter @wish-tree/infra test', ['exec', 'tsx', '--test', ...files], {
    cwd: infraDir,
  });
});
