import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testsDir = path.dirname(fileURLToPath(import.meta.url));

async function main(): Promise<void> {
  const entries = await readdir(testsDir);
  const testFiles = entries
    .filter((name) => name.endsWith('.test.ts'))
    .sort()
    .map((name) => path.join(testsDir, name));

  if (testFiles.length === 0) {
    console.error(`No *.test.ts files found in ${testsDir}`);
    process.exitCode = 1;
    return;
  }

  const exitCode = await new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--test', ...testFiles], {
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (signal) {
        resolve(1);
        return;
      }
      resolve(code ?? 1);
    });
  });

  process.exitCode = exitCode;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
