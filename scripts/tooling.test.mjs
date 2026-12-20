// Tests for the Node scripts in scripts/. Each test works in its own temporary folder whose path
// contains spaces; nothing here reads or writes the checkout.
import assert from 'node:assert/strict';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chunk, listGoFiles, requireCgo } from './check-go.mjs';
import { scanDataUrls, scanDist } from './check-bundle.mjs';
import { compare, formatTypeScript, genApi } from './gen-api.mjs';
import { fixtureEnv, localInit, NGOS_TABLE, WISHES_TABLE } from './local-init.mjs';
import { COMMANDS, doctor, local, parseVersion, PROJECT, versionAtLeast } from './local.mjs';
import {
  findExecutable,
  MissingCommandError,
  pnpmCommand,
  ProcessError,
  repoPath,
  repoRoot,
  run,
  ScriptError,
} from './process.mjs';

const processModule = pathToFileURL(fileURLToPath(new URL('./process.mjs', import.meta.url))).href;
let tmp;

before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'wish tree tooling '));
});
after(async () => {
  await rm(tmp, { recursive: true, force: true });
});

async function fixtureDir(name) {
  const dir = path.join(tmp, name);
  await mkdir(dir, { recursive: true });
  return dir;
}

describe('repository paths', () => {
  test('repoRoot is the folder that holds pnpm-workspace.yaml', async () => {
    await readFile(path.join(repoRoot, 'pnpm-workspace.yaml'));
    assert.equal(
      repoPath('scripts', 'process.mjs'),
      fileURLToPath(new URL('./process.mjs', import.meta.url)),
    );
  });
});

describe('run', () => {
  test('passes every argument through unchanged, without a shell', async () => {
    const cwd = await fixtureDir('args with spaces');
    const args = ['a b', '"quoted"', "it's", '$HOME', '%PATH%', '&& echo no', '*', 'ünï'];
    const { stdout } = await run(
      process.execPath,
      [
        '-e',
        'process.stdout.write(JSON.stringify([process.cwd(), ...process.argv.slice(1)]))',
        ...args,
      ],
      { cwd, capture: true },
    );
    const [seenCwd, ...seen] = JSON.parse(stdout);
    assert.deepEqual(seen, args);
    // macOS temp folders are reached through a symlink (/var is /private/var).
    assert.equal(await realpath(seenCwd), await realpath(cwd));
  });

  test('rejects a nonzero exit with the exit code', async () => {
    await assert.rejects(
      run(process.execPath, ['-e', 'process.exit(7)'], { capture: true }),
      (err) => {
        assert.ok(err instanceof ProcessError);
        assert.equal(err.code, 7);
        assert.equal(err.exitCode, 7);
        return true;
      },
    );
  });

  test('allowFailure resolves with the exit code instead', async () => {
    const result = await run(process.execPath, ['-e', 'process.exit(3)'], { allowFailure: true });
    assert.equal(result.code, 3);
  });

  test('a missing program is a MissingCommandError with the hint', async () => {
    await assert.rejects(
      run('wish-tree-no-such-program', [], { missingHint: 'Install it.' }),
      (err) => {
        assert.ok(err instanceof MissingCommandError);
        assert.match(err.message, /wish-tree-no-such-program was not found on PATH\. Install it\./);
        return true;
      },
    );
  });

  test('reports a child stopped by a signal', { skip: process.platform === 'win32' }, async () => {
    await assert.rejects(
      run(process.execPath, ['-e', "process.kill(process.pid, 'SIGTERM')"], { capture: true }),
      (err) => err instanceof ProcessError && err.signal === 'SIGTERM',
    );
  });
});

describe('main', () => {
  async function script(body) {
    const dir = await fixtureDir('main scripts');
    const file = path.join(dir, `s${Math.random().toString(36).slice(2)}.mjs`);
    await writeFile(
      file,
      `import { main, ScriptError, run } from ${JSON.stringify(processModule)};\n${body}\n`,
    );
    return file;
  }

  test('prints a ScriptError message and exits with its code', async () => {
    const file = await script("main(async () => { throw new ScriptError('broken here', 4); });");
    const result = await run(process.execPath, [file], { capture: true, allowFailure: true });
    assert.equal(result.code, 4);
    assert.equal(result.stderr.trim(), 'broken here');
  });

  test('passes on a child exit code', async () => {
    const file = await script(
      "main(async () => { await run(process.execPath, ['-e', 'process.exit(9)']); });",
    );
    const result = await run(process.execPath, [file], { capture: true, allowFailure: true });
    assert.equal(result.code, 9);
  });

  test(
    're-raises a signal that stopped the child',
    { skip: process.platform === 'win32' },
    async () => {
      const file = await script(
        "main(async () => { await run(process.execPath, ['-e', \"process.kill(process.pid, 'SIGTERM')\"]); });",
      );
      const result = await run(process.execPath, [file], { capture: true, allowFailure: true });
      assert.equal(result.signal, 'SIGTERM');
    },
  );
});

describe('pnpmCommand', () => {
  const agent = 'pnpm/11.28.6 npm/? node/v22.24.0 win32 x64';
  const node = 'C:\\Program Files\\nodejs\\node.exe';

  test('runs a JavaScript CLI through the current Node binary', () => {
    for (const cli of [
      'C:\\Users\\a b\\AppData\\Roaming\\npm\\node_modules\\pnpm\\bin\\pnpm.cjs',
      '/usr/lib/node_modules/pnpm/bin/pnpm.mjs',
      '/opt/pnpm/dist/pnpm.js',
    ]) {
      assert.deepEqual(
        pnpmCommand('pnpm x', { npm_execpath: cli, npm_config_user_agent: agent }, node),
        { command: node, args: [cli] },
      );
    }
  });

  test('runs the native @pnpm/exe binary directly', () => {
    for (const cli of [
      'C:\\Users\\a b\\AppData\\Local\\pnpm\\pnpm.exe',
      '/home/a/.local/share/pnpm/pnpm',
    ]) {
      assert.deepEqual(
        pnpmCommand('pnpm x', { npm_execpath: cli, npm_config_user_agent: agent }, node),
        { command: cli, args: [] },
      );
    }
  });

  test('never runs a .cmd or PowerShell shim', () => {
    for (const cli of [
      'C:\\npm\\pnpm.cmd',
      'C:\\npm\\pnpm.CMD',
      'C:\\npm\\pnpm.ps1',
      'C:\\pnpm.bat',
    ]) {
      assert.throws(
        () =>
          pnpmCommand('pnpm gen:api', { npm_execpath: cli, npm_config_user_agent: agent }, node),
        (err) => err instanceof ScriptError && /pnpm gen:api/.test(err.message),
      );
    }
  });

  test('without pnpm context names the pnpm command to use', () => {
    for (const env of [
      {},
      {
        npm_execpath: '/usr/lib/node_modules/npm/bin/npm-cli.js',
        npm_config_user_agent: 'npm/10.9.0',
      },
    ]) {
      assert.throws(
        () => pnpmCommand('pnpm check:generated', env, node),
        (err) =>
          err instanceof ScriptError &&
          err.message ===
            "This script needs pnpm's context. Run it from the repository root with: pnpm check:generated",
      );
    }
  });

  test('a script started without pnpm fails before doing any work', async () => {
    const env = { ...process.env };
    delete env.npm_execpath;
    delete env.npm_config_user_agent;
    const result = await run(process.execPath, [repoPath('scripts', 'gen-api.mjs'), '--check'], {
      env,
      capture: true,
      allowFailure: true,
    });
    assert.equal(result.code, 2);
    assert.match(result.stderr, /Run it from the repository root with: pnpm check:generated/);
  });
});

describe('findExecutable', () => {
  test('finds a program on PATH and returns null otherwise', async () => {
    const dir = await fixtureDir('bin dir');
    const name = process.platform === 'win32' ? 'wtool.exe' : 'wtool';
    await writeFile(path.join(dir, name), '', { mode: 0o755 });
    const env = { PATH: dir, PATHEXT: '.EXE' };
    assert.equal(findExecutable('wtool', env), path.join(dir, name));
    assert.equal(findExecutable('wtool-missing', env), null);
  });
});

describe('gen-api drift check', () => {
  async function fixture() {
    const root = await fixtureDir(`gen repo ${Math.random().toString(36).slice(2)}`);
    await mkdir(path.join(root, 'backend', 'internal', 'api'), { recursive: true });
    await mkdir(path.join(root, 'shared', 'src', 'api'), { recursive: true });
    await writeFile(
      path.join(root, '.prettierrc'),
      JSON.stringify({ singleQuote: true, semi: true, trailingComma: 'all', printWidth: 100 }),
    );
    await writeFile(path.join(root, 'backend', 'internal', 'api', 'api.gen.go'), 'package api\n');
    await writeFile(
      path.join(root, 'shared', 'src', 'api', 'openapi.gen.ts'),
      "export const a = 'x';\n",
    );
    return root;
  }
  test('formatting uses the configuration of the committed file, not the temp folder', async () => {
    const root = await fixture();
    const tmpOut = path.join(await fixtureDir('format out'), 'openapi.gen.ts');
    await writeFile(tmpOut, 'export const a = "x"\n');
    await formatTypeScript(tmpOut, path.join(root, 'shared', 'src', 'api', 'openapi.gen.ts'));
    assert.equal(await readFile(tmpOut, 'utf8'), "export const a = 'x';\n");
  });

  test('passes when the committed outputs match', async () => {
    const root = await fixture();
    await genApi({
      check: true,
      root,
      generator: async ({ goOut, tsOut }) => {
        await writeFile(goOut, 'package api\n');
        await writeFile(tsOut, 'export const a = "x"\n');
        await formatTypeScript(tsOut, path.join(root, 'shared', 'src', 'api', 'openapi.gen.ts'));
      },
    });
  });

  test('fails on drift and leaves the committed file untouched', async () => {
    const root = await fixture();
    const target = path.join(root, 'shared', 'src', 'api', 'openapi.gen.ts');
    await writeFile(target, "export const a = 'edited by hand';\n");
    let tempDir;
    await assert.rejects(
      genApi({
        check: true,
        root,
        generator: async ({ goOut, tsOut }) => {
          tempDir = path.dirname(tsOut);
          assert.ok(!tempDir.startsWith(root), 'generates outside the checkout');
          await writeFile(goOut, 'package api\n');
          await writeFile(tsOut, "export const a = 'x';\n");
        },
      }),
      (err) =>
        err instanceof ScriptError &&
        err.message.includes(path.join('shared', 'src', 'api', 'openapi.gen.ts')) &&
        err.message.includes('pnpm gen:api'),
    );
    assert.equal(await readFile(target, 'utf8'), "export const a = 'edited by hand';\n");
    await assert.rejects(readFile(path.join(tempDir, 'openapi.gen.ts')), { code: 'ENOENT' });
  });

  test('a missing committed file counts as drift', async () => {
    const root = await fixture();
    const generated = path.join(await fixtureDir('cmp'), 'g.go');
    await writeFile(generated, 'package api\n');
    assert.deepEqual(await compare([[generated, path.join(root, 'nope.go')]], root), ['nope.go']);
  });
});

describe('check-go helpers', () => {
  test('lists .go files with Node, skipping dependency folders', async () => {
    const root = await fixtureDir('go module');
    await mkdir(path.join(root, 'cmd', 'a b'), { recursive: true });
    await mkdir(path.join(root, 'node_modules', 'x'), { recursive: true });
    await mkdir(path.join(root, 'vendor'), { recursive: true });
    await writeFile(path.join(root, 'main.go'), '');
    await writeFile(path.join(root, 'cmd', 'a b', 'x.go'), '');
    await writeFile(path.join(root, 'cmd', 'a b', 'x.txt'), '');
    await writeFile(path.join(root, 'node_modules', 'x', 'y.go'), '');
    await writeFile(path.join(root, 'vendor', 'z.go'), '');
    assert.deepEqual(await listGoFiles(root), ['cmd/a b/x.go', 'main.go']);
  });

  test('chunks long file lists', () => {
    assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  });

  const hasGo = findExecutable('go') !== null;
  test(
    'a missing C compiler points to make check',
    { skip: !hasGo && 'Go is not installed' },
    async () => {
      const cwd = await fixtureDir('cgo');
      await assert.rejects(
        requireCgo({ cwd, env: { ...process.env, CC: 'wish-tree-no-such-cc', CGO_ENABLED: '1' } }),
        (err) =>
          err instanceof ScriptError &&
          err.message.includes('wish-tree-no-such-cc was not found') &&
          err.message.includes('make check'),
      );
    },
  );

  test('a missing Go names how to get it', async () => {
    await assert.rejects(
      requireCgo({ cwd: tmp, env: { PATH: path.join(tmp, 'empty'), PATHEXT: '.EXE' } }),
      (err) => err instanceof MissingCommandError && /make check/.test(err.message),
    );
  });
});

describe('local-init', () => {
  test('builds the fixture environment from the web origin', () => {
    const env = fixtureEnv({ LOCAL_WEB_ORIGIN: 'http://localhost:5173/', KEEP: '1' });
    assert.equal(env.CDN_URL, 'http://localhost:5173/cdn');
    assert.equal(env.WISHES_TABLE, WISHES_TABLE);
    assert.equal(env.NGOS_TABLE, NGOS_TABLE);
    assert.equal(env.KEEP, '1');
    assert.throws(
      () => fixtureEnv({}),
      (err) => err instanceof ScriptError && err.exitCode === 2,
    );
  });

  test('refuses to run outside APP_ENV=local or with an unknown command', async () => {
    await assert.rejects(
      localInit({ env: { LOCAL_WEB_ORIGIN: 'http://localhost:5173' } }),
      /APP_ENV/,
    );
    await assert.rejects(
      localInit({ command: 'reset', env: { APP_ENV: 'local' } }),
      /Unknown command "reset"/,
    );
  });

  test(
    'hands the generated fixtures to the devserver and removes them afterwards',
    { skip: process.platform === 'win32' && 'the fake devserver is a POSIX script' },
    async () => {
      const dir = await fixtureDir('local-init');
      const record = path.join(dir, 'record.json');
      const fake = path.join(dir, 'fake-devserver');
      await writeFile(
        fake,
        `#!${process.execPath}
const fs = require('node:fs');
const path = require('node:path');
const dir = process.argv.find((a) => a.startsWith('--fixtures=')).slice(11);
fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({
  args: process.argv.slice(2),
  files: fs.readdirSync(dir).sort(),
  wishes: fs.readFileSync(path.join(dir, 'wishes.json'), 'utf8'),
}));
`,
      );
      await chmod(fake, 0o755);
      const before = (await readdir(os.tmpdir())).filter((f) =>
        f.startsWith('wish-tree-fixtures-'),
      );
      await localInit({
        command: 'seed',
        env: {
          ...process.env,
          APP_ENV: 'local',
          LOCAL_WEB_ORIGIN: 'http://127.0.0.1:15173',
          LOCAL_DEVSERVER: fake,
        },
      });
      const got = JSON.parse(await readFile(record, 'utf8'));
      assert.equal(got.args[0], 'seed');
      assert.equal(got.args[2], `--images=${repoPath('scripts', 'demo-images')}`);
      assert.deepEqual(got.files, ['ngos.json', 'uploads.tsv', 'wishes.json']);
      assert.ok(got.wishes.includes(WISHES_TABLE));
      assert.ok(got.wishes.includes('http://127.0.0.1:15173/cdn/'));
      const left = (await readdir(os.tmpdir())).filter((f) => f.startsWith('wish-tree-fixtures-'));
      assert.deepEqual(left, before);
    },
  );
});

describe('check-bundle', () => {
  test('finds offline-only code in a build and passes a clean one', async () => {
    const dist = await fixtureDir('dist with spaces');
    await mkdir(path.join(dist, 'assets'), { recursive: true });
    await writeFile(path.join(dist, 'index.html'), '<script src="/assets/index.js"></script>');
    await writeFile(path.join(dist, 'assets', 'index.js'), 'fetch("https://api.example")');
    assert.deepEqual(scanDist(dist), []);
    await writeFile(path.join(dist, 'assets', 'chunk.js'), 'fetch("/__local/session")');
    assert.deepEqual(scanDist(dist), [`${path.join('assets', 'chunk.js')}: /__local`]);
  });

  test('finds a data: image the Content Security Policy would block', async () => {
    const dist = await fixtureDir('dist with data urls');
    await mkdir(path.join(dist, 'assets'), { recursive: true });
    await writeFile(path.join(dist, 'assets', 'index.css'), 'a{background:url(/assets/star.svg)}');
    // An SVG that embeds its own picture loads as one image, so it is allowed.
    await writeFile(
      path.join(dist, 'assets', 'art.svg'),
      '<svg><image href="data:image/png;base64,AA"/></svg>',
    );
    assert.deepEqual(scanDataUrls(dist), []);
    await writeFile(
      path.join(dist, 'assets', 'index.css'),
      'a{background:url("data:image/svg+xml,<svg/>")}',
    );
    assert.deepEqual(scanDataUrls(dist), [path.join('assets', 'index.css')]);
  });

  test('a missing build names what to run', () => {
    assert.throws(() => scanDist(path.join(tmp, 'no-dist')), /pnpm build/);
  });
});

describe('local stack commands', () => {
  /** A runner that records calls and answers docker version/compose version. */
  function fakeRunner({ engine = 0, compose = '2.24.0', composeCode = 0 } = {}) {
    const calls = [];
    const runner = async (command, args, options = {}) => {
      calls.push({ command, args: [...args] });
      if (args[0] === 'version') return { code: engine, stdout: '29.1.0\n', stderr: '' };
      if (args[1] === 'version') return { code: composeCode, stdout: `${compose}\n`, stderr: '' };
      assert.equal(options.allowFailure, undefined);
      return { code: 0, stdout: '', stderr: '' };
    };
    return { calls, runner };
  }
  const quiet = { log() {} };

  test('parses and compares Compose versions', () => {
    assert.deepEqual(parseVersion('v2.24.0'), [2, 24, 0]);
    assert.deepEqual(parseVersion('2.24.0-desktop.1'), [2, 24, 0]);
    assert.deepEqual(parseVersion('5.8'), [5, 8, 0]);
    assert.equal(parseVersion('unknown'), null);
    for (const ok of ['2.24.0', '2.24.1', '2.30.3', 'v2.24.0-desktop.1', '3.0.0', '5.8.1']) {
      assert.ok(versionAtLeast(ok, '2.24.0'), ok);
    }
    for (const old of ['2.23.9', '2.3.0', '1.29.2', '', 'none']) {
      assert.ok(!versionAtLeast(old, '2.24.0'), old);
    }
  });

  test('dispatches each command to docker compose as an argument array', async () => {
    for (const [name, args] of Object.entries(COMMANDS)) {
      const { calls, runner } = fakeRunner();
      await local(name, { runner, log: quiet });
      assert.deepEqual(calls, [{ command: 'docker', args }]);
      assert.deepEqual(args.slice(0, 3), ['compose', '--project-name', PROJECT]);
    }
    assert.deepEqual(COMMANDS.up.slice(3), ['up', '--build', '--detach', '--wait', 'web', 'api']);
    assert.deepEqual(COMMANDS.seed.slice(-3), ['node', 'scripts/local-init.mjs', 'seed']);
  });

  test('rejects an unknown command without running docker', async () => {
    const { calls, runner } = fakeRunner();
    await assert.rejects(local('deploy', { runner, log: quiet }), (err) => {
      assert.ok(err instanceof ScriptError);
      assert.equal(err.exitCode, 2);
      assert.match(err.message, /dev, up, down, seed, doctor/);
      return true;
    });
    assert.deepEqual(calls, []);
  });

  test('doctor checks the daemon, the Compose version and the Compose file', async () => {
    const ok = fakeRunner({ compose: '2.24.0' });
    await doctor({ runner: ok.runner, log: quiet });
    assert.deepEqual(ok.calls.at(-1).args, [
      'compose',
      '--project-name',
      PROJECT,
      'config',
      '--quiet',
    ]);

    const old = fakeRunner({ compose: '2.23.3' });
    await assert.rejects(doctor({ runner: old.runner, log: quiet }), /2\.24\.0 or newer.*2\.23\.3/);
    assert.equal(old.calls.length, 2);

    const down = fakeRunner({ engine: 1 });
    await assert.rejects(doctor({ runner: down.runner, log: quiet }), /daemon is not reachable/);
    assert.equal(down.calls.length, 1);

    const missing = fakeRunner({ composeCode: 1 });
    await assert.rejects(doctor({ runner: missing.runner, log: quiet }), /found none/);
  });

  test('a missing docker names what to install', async () => {
    const env = {
      ...process.env,
      PATH: path.join(tmp, 'empty bin'),
      Path: path.join(tmp, 'empty bin'),
    };
    await assert.rejects(
      local('down', {
        runner: (command, args, options) => run(command, args, { ...options, env }),
      }),
      (err) => err instanceof MissingCommandError && /Docker Desktop/.test(err.message),
    );
  });
});
