// Shared helpers for the repository's Node scripts: child processes as argument arrays (never a
// shell string), exit and signal propagation, repository paths and the pnpm executable.
import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Absolute path of the repository root. */
export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Joins path segments under the repository root. */
export function repoPath(...segments) {
  return path.join(repoRoot, ...segments);
}

/** True when the module at url is the script Node was started with. */
export function isMain(url) {
  return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(url);
}

/** A failure that main() reports as a plain message, without a stack trace. */
export class ScriptError extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.name = 'ScriptError';
    this.exitCode = exitCode;
  }
}

/** A child process that exited nonzero or was killed by a signal. */
export class ProcessError extends ScriptError {
  constructor(command, args, code, signal) {
    const shown = [command, ...args].join(' ');
    super(
      signal ? `${shown} was stopped by ${signal}.` : `${shown} exited with code ${code}.`,
      code ?? 1,
    );
    this.name = 'ProcessError';
    this.command = command;
    this.args = args;
    this.code = code;
    this.signal = signal;
  }
}

/** A required program is not installed or not on PATH. */
export class MissingCommandError extends ScriptError {
  constructor(command, hint) {
    super(`${command} was not found on PATH.${hint ? ` ${hint}` : ''}`, 127);
    this.name = 'MissingCommandError';
    this.command = command;
  }
}

const forwarded = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/**
 * Runs a program with an argument array. Resolves with { code, signal, stdout, stderr } when it
 * exits zero (or when allowFailure is set); rejects with ProcessError otherwise and with
 * MissingCommandError when the program does not exist. Signals sent to this process are passed on
 * to the child while it runs.
 *
 * @param {string} command
 * @param {readonly string[]} args
 * @param {{cwd?: string, env?: NodeJS.ProcessEnv, capture?: boolean, input?: string,
 *   allowFailure?: boolean, missingHint?: string}} [options]
 */
export function run(command, args = [], options = {}) {
  const {
    cwd = repoRoot,
    env = process.env,
    capture = false,
    input,
    allowFailure = false,
  } = options;
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, [...args], {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        stdio: [
          input === undefined ? 'inherit' : 'pipe',
          capture ? 'pipe' : 'inherit',
          capture ? 'pipe' : 'inherit',
        ],
      });
    } catch (err) {
      reject(err);
      return;
    }
    const stdout = [];
    const stderr = [];
    child.stdout?.on('data', (chunk) => stdout.push(chunk));
    child.stderr?.on('data', (chunk) => stderr.push(chunk));
    if (input !== undefined) child.stdin.end(input);

    const relay = (signal) => {
      if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    };
    for (const signal of forwarded) process.on(signal, relay);
    const detach = () => {
      for (const signal of forwarded) process.off(signal, relay);
    };

    child.on('error', (err) => {
      detach();
      if (err.code === 'ENOENT') reject(new MissingCommandError(command, options.missingHint));
      else reject(err);
    });
    child.on('close', (code, signal) => {
      detach();
      const result = {
        code,
        signal,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
      };
      if ((code === 0 && !signal) || allowFailure) resolve(result);
      else {
        const error = new ProcessError(command, args, code, signal);
        error.stdout = result.stdout;
        error.stderr = result.stderr;
        reject(error);
      }
    });
  });
}

/**
 * Finds an executable on PATH without running it (PATHEXT is honoured on Windows). Returns the
 * full path, or null.
 */
export function findExecutable(command, env = process.env, platform = process.platform) {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const dirs = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  const exts =
    platform === 'win32'
      ? (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').map((ext) => ext.toLowerCase())
      : [''];
  const hasExt = platform === 'win32' && exts.includes(pathApi.extname(command).toLowerCase());
  for (const dir of dirs) {
    for (const ext of hasExt ? [''] : exts) {
      const candidate = pathApi.join(dir, command + ext);
      try {
        accessSync(candidate, platform === 'win32' ? constants.F_OK : constants.X_OK);
        return candidate;
      } catch {
        // Not in this directory.
      }
    }
  }
  return null;
}

/**
 * The command and leading arguments that run the pnpm which started this script. pnpm sets
 * npm_execpath to its CLI: a JavaScript file (run through this Node binary) or the native
 * executable from @pnpm/exe (run directly, never through cmd.exe).
 *
 * @param {string} scriptCommand the pnpm command to suggest when the context is missing
 * @returns {{command: string, args: string[]}}
 */
export function pnpmCommand(scriptCommand, env = process.env, execPath = process.execPath) {
  const cli = env.npm_execpath;
  const agent = env.npm_config_user_agent ?? '';
  if (!cli || !agent.startsWith('pnpm/')) {
    throw new ScriptError(
      `This script needs pnpm's context. Run it from the repository root with: ${scriptCommand}`,
      2,
    );
  }
  if (/\.(?:c|m)?js$/i.test(cli)) return { command: execPath, args: [cli] };
  if (/\.(?:cmd|bat|ps1)$/i.test(cli)) {
    throw new ScriptError(
      `npm_execpath points to a shell wrapper (${cli}). Install pnpm with corepack or @pnpm/exe ` +
        `and run: ${scriptCommand}`,
      2,
    );
  }
  return { command: cli, args: [] };
}

/** Runs pnpm with the given arguments through the CLI that started this script. */
export function runPnpm(scriptCommand, args, options = {}) {
  const pnpm = pnpmCommand(scriptCommand, options.env ?? process.env);
  return run(pnpm.command, [...pnpm.args, ...args], options);
}

/**
 * Runs an async entry point. Errors become a message on stderr and a nonzero exit code; a child
 * killed by a signal re-raises that signal on this process so callers see the same outcome.
 */
export function main(fn) {
  fn().then(
    () => {
      process.exitCode ??= 0;
    },
    (err) => {
      if (err instanceof ProcessError && err.signal) {
        process.kill(process.pid, err.signal);
        return;
      }
      if (err instanceof ScriptError) {
        console.error(err.message);
        process.exitCode = err.exitCode;
        return;
      }
      console.error(err);
      process.exitCode = 1;
    },
  );
}
