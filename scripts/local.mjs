// Starts and manages the offline stack (compose.yaml) through Docker Compose, the same commands
// the Makefile runs. It only dispatches to Docker: resources and fixtures are prepared by the
// Compose init service, never here.
//
//   pnpm dev                      foreground stack (Ctrl+C stops it)
//   node scripts/local.mjs up     detached stack, waits until web and api are healthy
//   node scripts/local.mjs down   stops the stack and keeps its data
//   node scripts/local.mjs seed   inserts missing fixtures again; never overwrites data
//   node scripts/local.mjs doctor checks Docker, Compose >= 2.24.0 and the Compose file
import { ScriptError, isMain, main, run } from './process.mjs';

export const PROJECT = 'wish-tree-local';
export const MIN_COMPOSE = '2.24.0';

const DOCKER_HINT =
  'Install Docker Desktop (Windows, macOS) or Docker Engine with the Compose plugin (Linux), ' +
  'then start it.';
const COMPOSE = ['compose', '--project-name', PROJECT];

/** Docker arguments for each command except doctor. */
export const COMMANDS = {
  dev: [...COMPOSE, 'up', '--build', 'web', 'api'],
  up: [...COMPOSE, 'up', '--build', '--detach', '--wait', 'web', 'api'],
  down: [...COMPOSE, 'down'],
  seed: [...COMPOSE, 'run', '--rm', '--build', 'init', 'node', 'scripts/local-init.mjs', 'seed'],
};

/** Parses "v2.24.0", "2.24.0-desktop.1" or "5.8.1" into [major, minor, patch], or null. */
export function parseVersion(text) {
  const match = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(text).trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : null;
}

/** True when version is at least minimum. */
export function versionAtLeast(version, minimum) {
  const have = parseVersion(version);
  const need = parseVersion(minimum);
  if (!have || !need) return false;
  for (let i = 0; i < 3; i += 1) {
    if (have[i] !== need[i]) return have[i] > need[i];
  }
  return true;
}

/** Checks the Docker daemon, the Compose version and the Compose file. Installs nothing. */
export async function doctor({ runner = run, log = console } = {}) {
  const engine = await runner('docker', ['version', '--format', '{{.Server.Version}}'], {
    capture: true,
    allowFailure: true,
    missingHint: DOCKER_HINT,
  });
  if (engine.code !== 0) {
    throw new ScriptError(`The Docker daemon is not reachable. ${DOCKER_HINT}`);
  }
  log.log(`Docker Engine ${engine.stdout.trim()}`);
  const compose = await runner('docker', ['compose', 'version', '--short'], {
    capture: true,
    allowFailure: true,
  });
  const version = compose.code === 0 ? compose.stdout.trim() : '';
  if (!versionAtLeast(version, MIN_COMPOSE)) {
    throw new ScriptError(
      `Docker Compose ${MIN_COMPOSE} or newer is required (found ${version || 'none'}).`,
    );
  }
  log.log(`Docker Compose ${version}`);
  await runner('docker', [...COMPOSE, 'config', '--quiet']);
  log.log('compose.yaml is valid.');
}

export async function local(command, { runner = run, log = console } = {}) {
  if (command === 'doctor') return doctor({ runner, log });
  const args = COMMANDS[command];
  if (!args) {
    throw new ScriptError(
      `Unknown command "${command ?? ''}". Use one of: ${[...Object.keys(COMMANDS), 'doctor'].join(', ')}.`,
      2,
    );
  }
  await runner('docker', args, { missingHint: DOCKER_HINT });
}

if (isMain(import.meta.url)) {
  main(() => local(process.argv[2]));
}
