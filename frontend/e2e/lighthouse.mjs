// Lighthouse on a production build (pnpm test:lighthouse).
//
// Builds the web app, serves it on 127.0.0.1 with a fake API (e2e/app.mjs), and runs Lighthouse
// in Chromium on the signed-out pages, as a phone on a slow network (Lighthouse's mobile
// default). Fails if a category scores below its threshold.
//
// Lighthouse 12 dropped its PWA category. The install and offline checks it used to make live
// in src/pwa/pwa.browser.test.ts, which asks Chromium itself whether the app can be installed.
//
// Needs Chromium: `pnpm --filter @wish-tree/frontend exec playwright install chromium`, or Google
// Chrome installed (set CHROME_PATH to use another). Options:
//   --only=text   only pages whose path contains text
// Exit code 1 if any score is below its threshold.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import lighthouse from 'lighthouse';
import { chromium } from 'playwright';
import { buildApp, serveApp, startApi } from './app.mjs';

// Scores from 0 to 1. Raise them when the app gets better; never lower one to make a change pass.
// Performance is where the app stood when this check was added (December 2026: the wish board
// scored 58 on CI, from layout shift and script time), with room for a busy runner.
const THRESHOLDS = {
  performance: 0.5,
  accessibility: 1,
  'best-practices': 0.95,
  seo: 0.9,
};
const PAGES = ['/', '/wishes/w1', '/sign-in'];

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v = 'true'] = a.replace(/^--/, '').split('=');
    return [k, v];
  }),
);

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    chromium.executablePath(),
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ];
  const found = candidates.find((p) => p && existsSync(p));
  if (!found) {
    throw new Error(
      'No browser for Lighthouse. Run `pnpm --filter @wish-tree/frontend exec playwright ' +
        'install chromium` from the repository root, install Google Chrome, or set CHROME_PATH.',
    );
  }
  return found;
}

/** Starts Chromium with a DevTools port for Lighthouse. Returns the port and a stop function. */
async function startChrome(profile) {
  const child = spawn(
    chromePath(),
    [
      '--headless=new',
      // GitHub's Ubuntu runners block the sandbox's user namespaces. Only local pages load here.
      '--no-sandbox',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const port = await new Promise((resolve, reject) => {
    let err = '';
    const timer = setTimeout(() => reject(new Error(`Chromium did not start:\n${err}`)), 30_000);
    child.stderr.on('data', (d) => {
      err += d;
      const m = /DevTools listening on ws:\/\/[^:]+:(\d+)\//.exec(err);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chromium exited (${code}):\n${err}`));
    });
  });
  child.stderr.resume();
  return {
    port,
    stop: () =>
      new Promise((resolve) => {
        if (child.exitCode !== null) return resolve(undefined);
        child.once('exit', () => resolve(undefined));
        child.kill();
      }),
  };
}

const pct = (score) => (score === null ? ' n/a' : String(Math.round(score * 100)).padStart(4));

const work = await mkdtemp(path.join(tmpdir(), 'wish-tree-lighthouse-'));
const api = await startApi();
let web;
let chrome;
let failed = false;
try {
  console.log('Building the web app…');
  await buildApp({ outDir: path.join(work, 'dist'), apiOrigin: api.origin });
  web = await serveApp(path.join(work, 'dist'));
  chrome = await startChrome(path.join(work, 'profile'));

  const pages = PAGES.filter((p) => !args.only || p.includes(args.only));
  const names = Object.keys(THRESHOLDS);
  console.log(`\n${'page'.padEnd(14)}${names.map((n) => n.slice(0, 6).padStart(8)).join('')}`);
  console.log(
    `${'minimum'.padEnd(14)}${names.map((n) => pct(THRESHOLDS[n]).padStart(8)).join('')}`,
  );
  const problems = [];
  for (const route of pages) {
    const result = await lighthouse(`${web.origin}${route}`, {
      port: chrome.port,
      output: 'json',
      logLevel: 'error',
      onlyCategories: names,
    });
    if (!result) throw new Error(`Lighthouse returned nothing for ${route}`);
    const { lhr } = result;
    if (lhr.runtimeError) throw new Error(`${route}: ${lhr.runtimeError.message}`);
    const row = names.map((n) => pct(lhr.categories[n]?.score ?? null).padStart(8)).join('');
    console.log(`${route.padEnd(14)}${row}`);
    for (const name of names) {
      const category = lhr.categories[name];
      const score = category?.score ?? 0;
      if (score >= THRESHOLDS[name]) continue;
      failed = true;
      // The audits that cost points, so the failure says what to fix.
      const lost = (category?.auditRefs ?? [])
        .filter((ref) => ref.weight > 0)
        .map((ref) => lhr.audits[ref.id])
        .filter((a) => a && a.score !== null && a.score < 1)
        .map((a) => `    - ${a.title}${a.displayValue ? ` (${a.displayValue})` : ''}`);
      problems.push(`${route} ${name} ${pct(score).trim()} < ${pct(THRESHOLDS[name]).trim()}`);
      problems.push(...lost);
    }
  }
  if (failed) console.error(`\nBelow the threshold:\n${problems.join('\n')}`);
  else console.log('\nEvery page meets every threshold.');
} finally {
  await chrome?.stop();
  await web?.close();
  await api.close();
  await rm(work, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
