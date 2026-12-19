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
const METRICS = [
  ['first-contentful-paint', 'FCP'],
  ['largest-contentful-paint', 'LCP'],
  ['total-blocking-time', 'TBT'],
  ['cumulative-layout-shift', 'CLS'],
  ['speed-index', 'SI'],
];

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

/** The run with the median performance score. */
function medianRun(lhrs) {
  const sorted = [...lhrs].sort(
    (a, b) => (a.categories.performance?.score ?? 0) - (b.categories.performance?.score ?? 0),
  );
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

const nodeName = (node) =>
  String(node?.selector || node?.nodeLabel || node?.snippet || 'unknown element').slice(0, 90);

/** The metrics, the elements that moved and the slowest scripts of one run, as lines. */
function details(lhr, origin) {
  const lines = [];
  const metric = ([id, label]) => `${label} ${lhr.audits[id]?.displayValue ?? 'n/a'}`;
  lines.push(`    ${METRICS.map(metric).join(' · ')}`);
  const shifts = lhr.audits['layout-shifts']?.details?.items ?? [];
  for (const item of shifts.slice(0, 5)) {
    lines.push(`    shift ${Number(item.score ?? 0).toFixed(3)}  ${nodeName(item.node)}`);
  }
  const scripts = lhr.audits['bootup-time']?.details?.items ?? [];
  for (const item of scripts.slice(0, 3)) {
    const url = String(item.url ?? '').replace(origin, '');
    lines.push(`    script ${Math.round(item.total ?? 0)} ms  ${url}`);
  }
  return lines;
}

// TEMPORARY diagnostic: records layout shifts, LCP and font loads in a plain Playwright page with
// Lighthouse's phone viewport, to find what moves. Removed before the PR is ready.
function traceShifts(artifacts) {
  const trace = artifacts?.Trace ?? artifacts?.traces?.defaultPass;
  const events = trace?.traceEvents ?? [];
  const nav = events.find((e) => e.name === 'navigationStart' && e.args?.data?.isLoadingMainFrame);
  const t0 = nav?.ts ?? events[0]?.ts ?? 0;
  const out = [];
  for (const e of events) {
    if (e.name === 'LayoutShift') {
      const d = e.args?.data ?? {};
      const nodes = (d.impacted_nodes ?? [])
        .map((n) => `#${n.node_id} [${n.old_rect}] -> [${n.new_rect}]`)
        .join(' ');
      out.push(
        `      ${Math.round((e.ts - t0) / 1000)}ms LS ${Number(d.score ?? 0).toFixed(3)} ${nodes}`,
      );
    } else if (e.name === 'largestContentfulPaint::Candidate') {
      const d = e.args?.data ?? {};
      out.push(
        `      ${Math.round((e.ts - t0) / 1000)}ms LCP node ${d.nodeId} size ${d.size} ${d.type ?? ''}`,
      );
    } else if (e.name === 'ResourceSendRequest') {
      const u = String(e.args?.data?.url ?? '');
      out.push(
        `      ${Math.round((e.ts - t0) / 1000)}ms req ${u.replace(/^https?:\/\/[^/]+/, '').slice(0, 70)}`,
      );
    }
  }
  console.log(
    `    trace (${Object.keys(artifacts ?? {}).length} artifacts, ${events.length} events):`,
  );
  console.log(out.join('\n'));
}

async function probe(origin, route) {
  const browser = await chromium.launch({ executablePath: chromePath(), args: ['--no-sandbox'] });
  try {
    const context = await browser.newContext({
      viewport: { width: 412, height: 823 },
      deviceScaleFactor: 1.75,
      isMobile: true,
      hasTouch: true,
    });
    await context.addInitScript(() => {
      const log = [];
      window.__probe = log;
      const desc = (n) => {
        if (!n || !n.nodeName) return String(n);
        const el = n.nodeType === 1 ? n : n.parentElement;
        if (!el) return n.nodeName;
        const cls = (el.getAttribute('class') || '').split(/\s+/).slice(0, 3).join('.');
        return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls ? '.' + cls : ''} "${(el.textContent || '').trim().slice(0, 40)}"`;
      };
      const r = (x) =>
        `${Math.round(x.x)},${Math.round(x.y)} ${Math.round(x.width)}x${Math.round(x.height)}`;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          log.push(
            `${Math.round(e.startTime)}ms shift ${e.value.toFixed(3)} ` +
              (e.sources || [])
                .map((s) => `[${desc(s.node)} ${r(s.previousRect)} -> ${r(s.currentRect)}]`)
                .join(' '),
          );
        }
      }).observe({ type: 'layout-shift', buffered: true });
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          log.push(`${Math.round(e.startTime)}ms lcp ${e.size} ${desc(e.element)}`);
        }
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      document.fonts.addEventListener('loadingdone', (ev) => {
        log.push(
          `${Math.round(performance.now())}ms fonts ${ev.fontfaces.map((f) => f.family + ' ' + f.weight).join(', ')}`,
        );
      });
    });
    const page = await context.newPage();
    await page.goto(`${origin}${route}`);
    await page.waitForTimeout(4000);
    const log = await page.evaluate(() => window.__probe);
    const h = await page.evaluate(() => {
      const hd = document.querySelector('header');
      const parts = [...document.querySelectorAll('header button, header a')]
        .map(
          (el) =>
            `${(el.textContent || '').trim().slice(0, 12)}@${Math.round(el.getBoundingClientRect().x)},${Math.round(el.getBoundingClientRect().y)} w${el.getBoundingClientRect().width.toFixed(1)}`,
        )
        .join(' | ');
      console.log(parts);
      return `${parts} || header ${hd?.getBoundingClientRect().height} main top ${document.querySelector('main')?.getBoundingClientRect().top}`;
    });
    console.log(`  probe ${route}: ${h}`);
    for (const line of log) console.log(`    ${line}`);
  } finally {
    await browser.close();
  }
}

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
  const runs = Math.max(1, Number(args.runs ?? 3) || 3);
  const names = Object.keys(THRESHOLDS);
  console.log(`\n${'page'.padEnd(14)}${names.map((n) => n.slice(0, 6).padStart(8)).join('')}`);
  console.log(
    `${'minimum'.padEnd(14)}${names.map((n) => pct(THRESHOLDS[n]).padStart(8)).join('')}`,
  );
  const problems = [];
  for (const route of pages) {
    const lhrs = [];
    for (let i = 0; i < runs; i++) {
      const result = await lighthouse(`${web.origin}${route}`, {
        port: chrome.port,
        output: 'json',
        logLevel: 'error',
        onlyCategories: names,
      });
      if (!result) throw new Error(`Lighthouse returned nothing for ${route}`);
      if (result.lhr.runtimeError) throw new Error(`${route}: ${result.lhr.runtimeError.message}`);
      lhrs.push(result.lhr);
      traceShifts(result.artifacts);
    }
    const lhr = medianRun(lhrs);
    const row = names.map((n) => pct(lhr.categories[n]?.score ?? null).padStart(8)).join('');
    const all = lhrs.map((r) => pct(r.categories.performance?.score ?? null).trim()).join(', ');
    console.log(`${route.padEnd(14)}${row}   (performance runs: ${all})`);
    console.log(details(lhr, web.origin).join('\n'));
    await probe(web.origin, route);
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
