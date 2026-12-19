/**
 * Install and offline, in a real Chromium against a real production build (frontend/e2e/app.mjs
 * builds it and serves it on 127.0.0.1 with a fake API). jsdom has no service worker, no cache
 * and no install check, so the unit tests in this folder cannot cover these.
 *
 * Each test gets its own server, so its own origin, so a fresh service worker and cache.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, serveApp, startApi, type Running } from '../../e2e/app.mjs';
import { en } from '../i18n/en';

const VISIBLE = { state: 'visible', timeout: 15_000 } as const;

let browser: Browser | undefined;
let api: Running | undefined;
let dist = '';
const open: { context: BrowserContext; web: Running }[] = [];
const profiles: string[] = [];

/**
 * Full Chromium in new headless mode (the old headless shell has no install check), else the
 * installed Google Chrome.
 */
async function withChromium<T>(start: (channel: string) => Promise<T>): Promise<T> {
  try {
    return await start('chromium');
  } catch (bundled) {
    try {
      return await start('chrome');
    } catch {
      throw new Error(
        'No browser for the install and offline tests. Run `pnpm --filter @wish-tree/frontend ' +
          'exec playwright install chromium` from the repository root, or install Google Chrome.',
        { cause: bundled },
      );
    }
  }
}

/** A new server for the build and a new browser context, so nothing carries over. */
async function visit(
  route = '/',
  newContext: () => Promise<BrowserContext> = () => browser!.newContext(),
): Promise<{ page: Page; context: BrowserContext; web: Running }> {
  const web = await serveApp(dist);
  const context = await newContext();
  open.push({ context, web });
  const page = await context.newPage();
  await page.goto(web.origin + route);
  return { page, context, web };
}

/** Waits until the service worker has installed and controls the page. */
async function waitForWorker(page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
    timeout: 15_000,
  });
}

beforeAll(async () => {
  api = await startApi();
  dist = await mkdtemp(path.join(tmpdir(), 'wish-tree-pwa-'));
  await buildApp({ outDir: dist, apiOrigin: api.origin });
  browser = await withChromium((channel) => chromium.launch({ channel }));
}, 180_000);

afterEach(async () => {
  for (const { context, web } of open.splice(0)) {
    await context.close();
    await web.close();
  }
});

afterAll(async () => {
  await browser?.close();
  await api?.close();
  for (const dir of [dist, ...profiles]) if (dir) await rm(dir, { recursive: true, force: true });
});

describe('install', () => {
  it('passes Chromium’s own install check', async () => {
    // A normal profile: Chromium never offers to install from an incognito window, and every
    // newContext() is one.
    const profile = await mkdtemp(path.join(tmpdir(), 'wish-tree-profile-'));
    profiles.push(profile);
    const { page, context } = await visit('/', () =>
      withChromium((channel) => chromium.launchPersistentContext(profile, { channel })),
    );
    await page.getByRole('heading', { name: en.board.title }).waitFor(VISIBLE);
    await waitForWorker(page);

    const cdp = await context.newCDPSession(page);
    const manifest = (await cdp.send('Page.getAppManifest')) as {
      url: string;
      errors: { message: string; critical: number }[];
    };
    expect(manifest.url).toMatch(/\/manifest\.webmanifest$/);
    expect(manifest.errors).toEqual([]);

    const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
    expect(installabilityErrors).toEqual([]);
  });

  it('shows the install banner when Chromium offers to install, and opens its dialog', async () => {
    const { page } = await visit();
    await page.getByRole('heading', { name: en.board.title }).waitFor(VISIBLE);

    // Headless Chromium never fires the event itself, so fire one the way Chromium does.
    await page.evaluate(() => {
      const w = window as unknown as { prompted: number };
      w.prompted = 0;
      const e = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: async () => {
          w.prompted += 1;
        },
        userChoice: Promise.resolve({ outcome: 'accepted' }),
      });
      window.dispatchEvent(e);
    });

    const banner = page.getByRole('region', { name: en.pwa.installTitle });
    await banner.waitFor(VISIBLE);
    await banner.getByRole('button', { name: en.pwa.install, exact: true }).click();
    await banner.waitFor({ state: 'detached', timeout: 15_000 });
    expect(await page.evaluate(() => (window as unknown as { prompted: number }).prompted)).toBe(1);
  });
});

describe('offline', () => {
  it('keeps only this build’s files, never an API answer', async () => {
    const { page, web } = await visit();
    await page.getByRole('heading', { name: en.board.title }).waitFor(VISIBLE);
    await waitForWorker(page);

    const cached = await page.evaluate(async () => {
      const urls: string[] = [];
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const req of await cache.keys()) urls.push(req.url);
      }
      return urls;
    });
    expect(cached).toContain(`${web.origin}/`);
    expect(cached.some((u) => /\/assets\/[^/]+\.js$/.test(u))).toBe(true);
    expect(cached.some((u) => /\/assets\/[^/]+\.css$/.test(u))).toBe(true);
    // Everything cached is a file of this build, on this site.
    for (const url of cached) {
      expect(new URL(url).origin).toBe(web.origin);
      expect(url).toMatch(/\/$|\/assets\/[^/?]+\.(js|css)$/);
    }
  });

  it('opens the app with no network after the first visit', async () => {
    const { page, context, web } = await visit();
    await page.getByRole('heading', { name: en.board.title }).waitFor(VISIBLE);
    await waitForWorker(page);

    // Both: the browser reports offline, and the site really is gone.
    await context.setOffline(true);
    await web.close();

    await page.reload();
    await page.getByRole('heading', { name: en.board.title }).waitFor(VISIBLE);
    await page.getByRole('status').filter({ hasText: en.pwa.offline }).waitFor(VISIBLE);

    // A page not opened before also opens: every route is the same cached app shell.
    await page.goto(`${web.origin}/sign-in`);
    await page.getByRole('heading', { name: en.auth.signInTitle }).waitFor(VISIBLE);

    // Back online, the banner goes away.
    await context.setOffline(false);
    await page.getByRole('status').filter({ hasText: en.pwa.offline }).waitFor({
      state: 'detached',
      timeout: 15_000,
    });
  });
});
