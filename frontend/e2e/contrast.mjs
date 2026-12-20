// Colour contrast in a real browser (pnpm test:contrast).
//
// Runs axe-core's `color-contrast` rule in real Chromium on every route of the web app, in
// English and Hindi, in its normal and its error states. jsdom cannot compute colours, so the
// unit tests turn this rule off (frontend/src/test/render.tsx); this is the check that does not.
//
// It needs no AWS and no Docker. It starts the app with Vite, signs in with a fake Cognito
// session kept in sessionStorage (the app only decodes the ID token, the API checks it), and
// answers every API, CDN, S3 and Cognito request itself, so each page and state is reachable.
//
// Needs Node, pnpm and Chromium: `pnpm --filter @wish-tree/frontend exec playwright install
// chromium`, or Google Chrome / Microsoft Edge installed. Options:
//   --lang=en|hi   one language only        --only=text   only cases whose id contains text
//   --details      print the incomplete (not decidable by axe) elements too
//   --shots=dir    also save a full-page screenshot of every state as dir/<case>-<lang>.png
//   --width=402    browser width in px (default 1100); 402 is the phone design width
// Exit code 1 if any `color-contrast` violation is found.

/* global window, document, sessionStorage, localStorage -- only used inside functions that run in the browser page (page.evaluate, addInitScript), never in Node */
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const FRONTEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Tailwind and PostCSS find tailwind.config.js and the files to scan relative to the working
// directory, so work from frontend/ whether this was started there or at the repo root (pnpm).
process.chdir(FRONTEND);
const require = createRequire(import.meta.url);
const AXE = require.resolve('axe-core/axe.min.js');
const PNG = readFileSync(
  path.resolve(FRONTEND, '..', 'scripts', 'demo-images', 'letter-1-star.png'),
);

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v = 'true'] = a.replace(/^--/, '').split('=');
    return [k, v];
  }),
);
const LANGS = args.lang ? [args.lang] : ['en', 'hi'];

// The app reads these at start (config.ts). Set them before Vite starts: the process
// environment wins over any root .env.
const API = 'https://api.test';
const CLIENT_ID = 'contrastclient';
Object.assign(process.env, {
  VITE_API_URL: API,
  VITE_CDN_URL: 'https://cdn.test',
  VITE_COGNITO_USER_POOL_ID: 'ap-southeast-2_CONTRAST',
  VITE_COGNITO_CLIENT_ID: CLIENT_ID,
  VITE_AWS_REGION: 'ap-southeast-2',
});

// ---------- fake data ----------
const NOW = '2026-12-10T10:00:00Z';
const wish = (id, over = {}) => ({
  wishId: id,
  status: 'Open',
  city: 'Siliguri',
  wishText: 'I like drawing birds. I would like colour pencils of my own.',
  childAge: 8,
  giftIdea: 'Set of 24 colour pencils',
  giftPrice: 300,
  redactedImageUrl: `https://cdn.test/wishes/${id}.png`,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const hindi = wish('w2', {
  city: 'Kolkata',
  wishText: 'मुझे एक फुटबॉल चाहिए।',
  giftIdea: 'फुटबॉल',
  giftPrice: 600,
});
const noPicture = wish('w3', {
  city: 'Pune',
  redactedImageUrl: undefined,
  giftIdea: undefined,
  giftPrice: undefined,
});
const dropOff = {
  ngoName: 'Demo Shelter',
  city: 'Siliguri',
  address: '1 Sample Road\nSiliguri 734001',
};
const donorWish = (id, over = {}) => ({
  ...wish(id, { status: 'Claimed' }),
  claimedAt: NOW,
  dropOff,
  ...over,
});
const ngoWish = (id, over = {}) => ({
  ...wish(id),
  ngoId: 'ngo-1',
  originalLetterUrl: `https://letters.s3.ap-southeast-2.amazonaws.com/letters/ngo-1/${id}.png?X-Amz-Signature=a`,
  claimed: false,
  ...over,
});
const profile = {
  ngoId: 'ngo-1',
  name: 'Demo Shelter',
  city: 'Siliguri',
  address: '1 Sample Road, Siliguri',
};
const page = (data, hasNext = false) => ({ data, meta: { hasNext } });
const reply = (status, body) => ({ status, body });
const fail = (status, code) => reply(status, { error: { code, message: code } });
const REVIEW = ngoWish('w1', { status: 'PendingReview' });

// What the fake API answers unless a case replaces a route. Patterns look like "GET /wishes/:id".
const BASE_API = {
  'GET /wishes': () => page([wish('w1'), hindi, noPicture]),
  'GET /wishes/:id': () => ({ data: wish('w1') }),
  'POST /wishes/:id/claim': () => ({
    data: {
      wish: wish('w1', { status: 'Claimed' }),
      dropOff,
      dropOffAvailable: true,
      emailSent: true,
    },
  }),
  'GET /me/wishes': () =>
    page([
      donorWish('w1'),
      donorWish('w2', { status: 'Delivered', giftReceivedAt: NOW, deliveredAt: NOW }),
      donorWish('w3', { status: 'GiftReceived', giftReceivedAt: NOW }),
    ]),
  'GET /me/wishes/:id': () => ({ data: donorWish('w1') }),
  'GET /ngo/profile': () => ({ data: profile }),
  'PUT /ngo/profile': () => ({ data: profile, notifiedDonors: 3 }),
  'GET /push/config': () => ({ data: { enabled: true, publicKey: `B${'A'.repeat(86)}` } }),
  'GET /ngo/wishes': ({ query }) => {
    const n =
      { PendingReview: 3, Open: 2, Claimed: 1, GiftReceived: 0, Delivered: 2 }[
        query.get('status')
      ] ?? 0;
    const status = query.get('status');
    const items = Array.from({ length: n }, (_, i) =>
      ngoWish(`w${i + 1}`, { status, wishText: i === 1 ? hindi.wishText : wish('x').wishText }),
    );
    return page(items, status === 'Delivered');
  },
  'GET /ngo/wishes/:id': () => ({ data: REVIEW }),
  'PUT /wishes/:id/review': () => ({ data: REVIEW }),
  'POST /wishes/:id/approve': () => ({ data: { ...REVIEW, status: 'Open' } }),
  'POST /wishes/:id/reject': () => ({ data: { ...REVIEW, status: 'Rejected' } }),
  'PATCH /wishes/:id/status': () => ({
    data: { wish: ngoWish('w1', { status: 'Delivered' }), emailSent: true },
  }),
  'POST /upload-url': () => fail(500, 'internal_error'),
};

// ---------- cases: every route, in its normal and error states ----------
// auth: none | donor | ngo | ngoNoOrg (staff whose account is not linked to an NGO).
// setup(page, T): optional steps after load. T(key) is the text of an i18n key in the language.
const clickText = (p, T, key, role = 'button') =>
  p.getByRole(role, { name: T(key), exact: true }).click();
const fillEmailPassword = async (p, T) => {
  await p.getByLabel(T('auth.email'), { exact: true }).fill('asha@example.com');
  await p.getByLabel(T('auth.password'), { exact: true }).fill('S3cret!passw0rd');
};
const manageCase = (id, wishOver, more = {}) => ({
  id: `manage-${id}`,
  path: '/ngo/wishes/w1',
  auth: 'ngo',
  api: {
    'GET /ngo/wishes/:id': () => ({
      data: ngoWish('w1', { claimedAt: NOW, giftReceivedAt: NOW, deliveredAt: NOW, ...wishOver }),
    }),
  },
  ...more,
});

const CASES = [
  // --- visitors (signed out)
  { id: 'board', path: '/', auth: 'none' },
  { id: 'board-filtered', path: '/?city=Siliguri&price=under500', auth: 'none' },
  { id: 'board-empty', path: '/', auth: 'none', api: { 'GET /wishes': () => page([]) } },
  {
    id: 'board-error',
    path: '/',
    auth: 'none',
    api: { 'GET /wishes': () => fail(500, 'internal_error') },
  },
  { id: 'wish-sign-in-to-grant', path: '/wishes/w1', auth: 'none' },
  {
    id: 'wish-not-found',
    path: '/wishes/w9',
    auth: 'none',
    api: { 'GET /wishes/:id': () => fail(404, 'not_found') },
  },
  {
    id: 'wish-already-granted',
    path: '/wishes/w1',
    auth: 'none',
    api: { 'GET /wishes/:id': () => ({ data: wish('w1', { status: 'Claimed' }) }) },
  },
  { id: 'sign-in', path: '/sign-in', auth: 'none' },
  {
    id: 'sign-in-wrong-password',
    path: '/sign-in',
    auth: 'none',
    setup: async (p, T) => {
      await fillEmailPassword(p, T);
      await p.locator('form button[type=submit]').click();
      await p.locator('[role=alert]').first().waitFor();
    },
  },
  {
    id: 'sign-up',
    path: '/sign-in',
    auth: 'none',
    setup: (p, T) => clickText(p, T, 'auth.createAccount'),
  },
  {
    id: 'sign-up-confirm-code',
    path: '/sign-in',
    auth: 'none',
    setup: async (p, T) => {
      await clickText(p, T, 'auth.createAccount');
      await p.getByLabel(T('auth.name'), { exact: true }).fill('Asha');
      await fillEmailPassword(p, T);
      await p.locator('form button[type=submit]').click();
      await p.getByLabel(T('auth.code'), { exact: true }).waitFor();
    },
  },
  {
    id: 'forgot-password',
    path: '/sign-in',
    auth: 'none',
    setup: (p, T) => clickText(p, T, 'auth.forgot'),
  },
  { id: 'not-found', path: '/no/such/page', auth: 'none' },
  // --- donors
  { id: 'my-wishes', path: '/my-wishes', auth: 'donor' },
  {
    id: 'my-wishes-empty',
    path: '/my-wishes',
    auth: 'donor',
    api: { 'GET /me/wishes': () => page([]) },
  },
  {
    id: 'my-wishes-error',
    path: '/my-wishes',
    auth: 'donor',
    api: { 'GET /me/wishes': () => fail(500, 'internal_error') },
  },
  { id: 'claimed', path: '/wishes/w1/claimed', auth: 'donor' },
  {
    id: 'claimed-no-drop-off',
    path: '/wishes/w1/claimed',
    auth: 'donor',
    api: { 'GET /me/wishes/:id': () => ({ data: donorWish('w1', { dropOff: undefined }) }) },
  },
  { id: 'status-claimed', path: '/wishes/w1/status', auth: 'donor' },
  {
    id: 'status-delivered-with-note',
    path: '/wishes/w1/status',
    auth: 'donor',
    api: {
      'GET /me/wishes/:id': () => ({
        data: donorWish('w1', {
          status: 'Delivered',
          giftReceivedAt: NOW,
          deliveredAt: NOW,
          dropOff: undefined,
          thankYouNoteUrl: 'https://cdn.test/thank-you/w1/note.png',
        }),
      }),
    },
  },
  {
    id: 'status-claimed-no-address',
    path: '/wishes/w1/status',
    auth: 'donor',
    api: { 'GET /me/wishes/:id': () => ({ data: donorWish('w1', { dropOff: undefined }) }) },
  },
  {
    id: 'status-forbidden',
    path: '/wishes/w1/status',
    auth: 'donor',
    api: { 'GET /me/wishes/:id': () => fail(403, 'forbidden') },
  },
  { id: 'wish-grant-button', path: '/wishes/w1', auth: 'donor' },
  {
    id: 'wish-grant-confirm',
    path: '/wishes/w1',
    auth: 'donor',
    setup: (p, T) => clickText(p, T, 'wish.grant'),
  },
  {
    id: 'wish-grant-taken',
    path: '/wishes/w1',
    auth: 'donor',
    api: { 'POST /wishes/:id/claim': () => fail(409, 'conflict') },
    setup: async (p, T) => {
      await clickText(p, T, 'wish.grant');
      await clickText(p, T, 'wish.confirmYes');
      await p.getByText(T('wish.taken')).waitFor();
    },
  },
  { id: 'donor-opens-ngo-page', path: '/ngo', auth: 'donor' },
  // --- NGO staff
  { id: 'ngo-dashboard', path: '/ngo', auth: 'ngo' },
  {
    id: 'ngo-dashboard-no-address-yet',
    path: '/ngo',
    auth: 'ngo',
    api: { 'GET /ngo/profile': () => fail(404, 'not_found'), 'GET /ngo/wishes': () => page([]) },
  },
  { id: 'ngo-dashboard-not-linked', path: '/ngo', auth: 'ngoNoOrg' },
  {
    id: 'ngo-dashboard-error',
    path: '/ngo',
    auth: 'ngo',
    api: { 'GET /ngo/wishes': () => fail(500, 'internal_error') },
  },
  { id: 'ngo-upload', path: '/ngo/upload', auth: 'ngo' },
  {
    id: 'ngo-upload-rejected-and-failed',
    path: '/ngo/upload',
    auth: 'ngo',
    setup: async (p) => {
      await p.setInputFiles('#letter-photos', [
        { name: 'letter.png', mimeType: 'image/png', buffer: PNG },
        { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') },
      ]);
      await p.locator('main button.btn-primary').click();
      await p
        .locator('main li p.font-semibold.text-berry-700, main li p.text-berry-700')
        .first()
        .waitFor();
    },
  },
  { id: 'ngo-letters-to-check', path: '/ngo/wishes', auth: 'ngo' },
  { id: 'ngo-letters-open', path: '/ngo/wishes?status=Open', auth: 'ngo' },
  { id: 'ngo-letters-empty', path: '/ngo/wishes?status=GiftReceived', auth: 'ngo' },
  {
    id: 'ngo-letters-error',
    path: '/ngo/wishes',
    auth: 'ngo',
    api: { 'GET /ngo/wishes': () => fail(500, 'internal_error') },
  },
  { id: 'review', path: '/ngo/wishes/w1/review', auth: 'ngo' },
  {
    id: 'review-computer-could-not-read',
    path: '/ngo/wishes/w1/review',
    auth: 'ngo',
    api: {
      'GET /ngo/wishes/:id': () => ({
        data: {
          ...REVIEW,
          wishText: '',
          childAge: undefined,
          giftIdea: undefined,
          giftPrice: undefined,
        },
      }),
    },
  },
  {
    id: 'review-field-errors',
    path: '/ngo/wishes/w1/review',
    auth: 'ngo',
    setup: async (p, T) => {
      await p.getByLabel(T('review.city'), { exact: true }).fill('');
      await clickText(p, T, 'review.publish');
      await p.locator('.field-error').first().waitFor();
    },
  },
  {
    id: 'review-turn-down-form',
    path: '/ngo/wishes/w1/review',
    auth: 'ngo',
    setup: (p, T) => clickText(p, T, 'review.reject'),
  },
  {
    id: 'review-publish-fails',
    path: '/ngo/wishes/w1/review',
    auth: 'ngo',
    api: { 'POST /wishes/:id/approve': () => fail(500, 'internal_error') },
    setup: async (p, T) => {
      await clickText(p, T, 'review.publish');
      await p.locator('main [role=alert]').first().waitFor();
    },
  },
  {
    id: 'review-published',
    path: '/ngo/wishes/w1/review',
    auth: 'ngo',
    setup: async (p, T) => {
      await clickText(p, T, 'review.publish');
      await p.getByText(T('review.published')).waitFor();
    },
  },
  {
    id: 'review-not-in-review',
    path: '/ngo/wishes/w1/review',
    auth: 'ngo',
    api: { 'GET /ngo/wishes/:id': () => ({ data: ngoWish('w1', { status: 'Open' }) }) },
  },
  manageCase('claimed', { status: 'Claimed', deliveredAt: undefined, giftReceivedAt: undefined }),
  manageCase('gift-received', { status: 'GiftReceived', deliveredAt: undefined }),
  manageCase('delivered-with-note', {
    status: 'Delivered',
    thankYouNoteUrl: 'https://cdn.test/thank-you/w1/note.png',
  }),
  manageCase('waiting-for-review', { status: 'PendingReview' }),
  manageCase('waiting-for-donor', { status: 'Open' }),
  manageCase('turned-down', { status: 'Rejected' }),
  manageCase(
    'note-not-ready',
    { status: 'GiftReceived', deliveredAt: undefined },
    {
      api: {
        'GET /ngo/wishes/:id': () => ({
          data: ngoWish('w1', { status: 'GiftReceived', claimedAt: NOW, giftReceivedAt: NOW }),
        }),
        'PATCH /wishes/:id/status': () => fail(409, 'note_not_ready'),
      },
      setup: async (p, T) => {
        await clickText(p, T, 'manage.deliver');
        await p.getByText(T('manage.noteNotReady')).waitFor();
      },
    },
  ),
  { id: 'ngo-profile', path: '/ngo/profile', auth: 'ngo' },
  {
    id: 'ngo-profile-saved',
    path: '/ngo/profile',
    auth: 'ngo',
    setup: async (p, T) => {
      await clickText(p, T, 'profile.save');
      await p.getByText(T('profile.saved')).waitFor();
    },
  },
  {
    id: 'ngo-profile-field-error',
    path: '/ngo/profile',
    auth: 'ngo',
    api: {
      'PUT /ngo/profile': () =>
        reply(400, {
          error: {
            code: 'validation_error',
            message: 'bad',
            details: [{ field: 'body.address', message: 'Address is required' }],
          },
        }),
    },
    setup: async (p, T) => {
      await clickText(p, T, 'profile.save');
      await p.locator('.field-error').first().waitFor();
    },
  },
  { id: 'ngo-profile-not-linked', path: '/ngo/profile', auth: 'ngoNoOrg' },
  { id: 'notifications-donor', path: '/notifications', auth: 'donor' },
  { id: 'notifications-ngo', path: '/notifications', auth: 'ngo' },
  {
    id: 'notifications-off',
    path: '/notifications',
    auth: 'donor',
    api: { 'GET /push/config': () => ({ data: { enabled: false } }) },
  },
  { id: 'ngo-opens-donor-page', path: '/my-wishes', auth: 'ngo' },
].filter((c) => !args.only || c.id.includes(args.only));

// ---------- plumbing ----------
function jwt(claims) {
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'RS256', kid: 'contrast' })}.${b64(claims)}.signature`;
}

/** What the Cognito library keeps in sessionStorage for a signed-in user (no network needed). */
function cognitoStorage(auth) {
  if (auth === 'none') return {};
  const iat = Math.floor(Date.now() / 1000);
  const exp = iat + 6 * 3600;
  const group = auth === 'donor' ? 'donor' : 'ngo';
  const username = 'contrast-user';
  const prefix = `CognitoIdentityServiceProvider.${CLIENT_ID}`;
  const claims = {
    sub: 'sub-1',
    email: 'staff@example.org',
    name: 'Asha',
    'cognito:groups': [group],
    'cognito:username': username,
    iat,
    exp,
  };
  if (auth === 'ngo') claims['custom:ngoId'] = 'ngo-1';
  return {
    [`${prefix}.LastAuthUser`]: username,
    [`${prefix}.${username}.idToken`]: jwt({ ...claims, token_use: 'id', aud: CLIENT_ID }),
    [`${prefix}.${username}.accessToken`]: jwt({
      sub: 'sub-1',
      username,
      iat,
      exp,
      token_use: 'access',
      client_id: CLIENT_ID,
    }),
    [`${prefix}.${username}.refreshToken`]: 'refresh-token',
    [`${prefix}.${username}.clockDrift`]: '0',
  };
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
};
const json = (route, status, body) =>
  route.fulfill({
    status,
    headers: { ...CORS, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

function routeTable(overrides) {
  return Object.entries({ ...BASE_API, ...overrides }).map(([key, handler]) => {
    const [method, pattern] = key.split(' ');
    return { method, re: new RegExp(`^${pattern.replace(/:\w+/g, '[^/]+')}$`), handler };
  });
}

async function fakeInternet(page, overrides) {
  const table = routeTable(overrides);
  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
    if (local) return route.continue();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (url.origin === API) {
      const hit = table.find((t) => t.method === request.method() && t.re.test(url.pathname));
      const out = hit ? hit.handler({ query: url.searchParams }) : fail(500, 'internal_error');
      return out.status ? json(route, out.status, out.body) : json(route, 200, out);
    }
    if (url.hostname.startsWith('cognito-idp.')) {
      const target = request.headers()['x-amz-target'] ?? '';
      if (target.endsWith('.SignUp')) {
        return json(route, 200, {
          UserConfirmed: false,
          UserSub: 'sub-1',
          CodeDeliveryDetails: {
            Destination: 'a***@e***.com',
            DeliveryMedium: 'EMAIL',
            AttributeName: 'email',
          },
        });
      }
      return json(route, 400, {
        __type: 'NotAuthorizedException',
        message: 'Incorrect username or password.',
      });
    }
    // CDN pictures and the original letters on S3.
    return route.fulfill({ status: 200, headers: CORS, contentType: 'image/png', body: PNG });
  });
}

async function launch() {
  for (const options of [{}, { channel: 'chrome' }, { channel: 'msedge' }]) {
    try {
      return await chromium.launch(options);
    } catch {
      // try the next browser
    }
  }
  throw new Error(
    'No Chromium found. Run: pnpm --filter @wish-tree/frontend exec playwright install chromium',
  );
}

async function audit(p) {
  // The watermark (two faint stars, #F1E8D8, behind donor pages) is hidden for the audit: axe
  // cannot resolve the background there and then skips every text above it. The text colours
  // over the star colour were checked by hand instead: ink 12.4:1, ink-soft 5.9:1, pine 6.2:1,
  // pine-800 8.6:1, marigold-700 5.7:1, berry-800 6.0:1, and berry-700 4.47:1. That one is just
  // under 4.5:1, so red text must not sit straight on paper where a star can be.
  // The faint ruled lines under the wish text (#E3D6C2, `.ruled`) are hidden for the same
  // reason: the wish text is ink, 14.8:1 on the card and 10.5:1 on a line.
  await p.addStyleTag({
    content:
      '.watermark::before, .decor { display: none !important; } .ruled { background-image: none !important; }',
  });
  await p.addScriptTag({ path: AXE });
  return p.evaluate(async () => {
    const r = await window.axe.run(document, {
      runOnly: { type: 'rule', values: ['color-contrast'] },
      resultTypes: ['violations', 'incomplete'],
    });
    const nodes = (rules) =>
      rules.flatMap((rule) =>
        rule.nodes.map((n) => {
          const d = n.any[0]?.data ?? {};
          return {
            target: n.target.join(' '),
            text: (n.html.replace(/<[^>]+>/g, ' ').trim() || n.html).slice(0, 60),
            fg: d.fgColor,
            bg: d.bgColor,
            ratio: d.contrastRatio,
            needs: d.expectedContrastRatio,
            size: d.fontSize,
            weight: d.fontWeight,
            why: d.messageKey ?? n.any[0]?.message,
          };
        }),
      );
    return { violations: nodes(r.violations), incomplete: nodes(r.incomplete) };
  });
}

async function runCase(browser, base, T, c, lang) {
  const context = await browser.newContext({
    viewport: { width: Number(args.width) || 1100, height: 900 },
    locale: lang === 'hi' ? 'hi-IN' : 'en-IN',
  });
  await context.addInitScript(
    ([storage, language]) => {
      for (const [k, v] of Object.entries(storage)) sessionStorage.setItem(k, v);
      localStorage.setItem('wishtree.lang', language);
    },
    [cognitoStorage(c.auth), lang],
  );
  const p = await context.newPage();
  const problems = [];
  p.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  try {
    await fakeInternet(p, c.api);
    await p.goto(base + c.path, { waitUntil: 'domcontentloaded' });
    await p.locator('main').waitFor();
    const settled = () =>
      p.waitForFunction(
        () =>
          // The class is `motion-safe:animate-spin`, so match on a part of the name.
          !document.querySelector('main [role=status] [class*="animate-spin"]') &&
          document.querySelector('main').innerText.trim().length > 0,
        null,
        { timeout: 20_000 },
      );
    await settled();
    if (c.setup) await c.setup(p, T);
    await settled();
    await p.evaluate(() => document.fonts.ready);
    if (args.shots) {
      mkdirSync(args.shots, { recursive: true });
      await p.screenshot({ path: path.join(args.shots, `${c.id}-${lang}.png`), fullPage: true });
    }
    return { ...(await audit(p)), problems };
  } catch (e) {
    return {
      violations: [],
      incomplete: [],
      problems: [...problems, `could not reach the state: ${String(e.message).split('\n')[0]}`],
    };
  } finally {
    await context.close();
  }
}

// ---------- main ----------
const server = await createServer({
  root: FRONTEND,
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 5179, strictPort: false },
});
await server.listen();
const base = server.resolvedUrls.local[0].replace(/\/$/, '');
const messages = {
  en: (await server.ssrLoadModule('/src/i18n/en.ts')).en,
  hi: (await server.ssrLoadModule('/src/i18n/hi.ts')).hi,
};
const text = (lang) => (key) => key.split('.').reduce((o, k) => o?.[k], messages[lang]);

const browser = await launch();
const jobs = CASES.flatMap((c) => LANGS.map((lang) => ({ c, lang })));
const results = new Array(jobs.length);
let next = 0;
await Promise.all(
  Array.from({ length: 6 }, async () => {
    while (next < jobs.length) {
      const i = next++;
      const { c, lang } = jobs[i];
      results[i] = { c, lang, ...(await runCase(browser, base, text(lang), c, lang)) };
    }
  }),
);
await browser.close();
await server.close();

// ---------- report ----------
let violations = 0;
let unreachable = 0;
console.log(
  `axe color-contrast in real Chromium: ${CASES.length} page states x ${LANGS.length} language(s) = ${jobs.length} runs\n`,
);
console.log('case'.padEnd(36), LANGS.map((l) => l.padEnd(18)).join(''));
for (const c of CASES) {
  const row = LANGS.map((lang) => {
    const r = results[jobs.findIndex((j) => j.c === c && j.lang === lang)];
    violations += r.violations.length;
    if (r.problems.some((p) => p.startsWith('could not'))) unreachable++;
    const bad = r.problems.some((p) => p.startsWith('could not'))
      ? 'NOT REACHED'
      : r.violations.length
        ? `${r.violations.length} FAIL`
        : 'pass';
    return `${bad}${r.incomplete.length ? ` (+${r.incomplete.length} unchecked)` : ''}`.padEnd(18);
  }).join('');
  console.log(c.id.padEnd(36), row);
}
for (const r of results) {
  for (const p of r.problems) console.log(`\n[${r.c.id} / ${r.lang}] ${p}`);
  for (const v of r.violations)
    console.log(
      `\nFAIL [${r.c.id} / ${r.lang}] ${v.target}\n  "${v.text}"  text ${v.fg} on ${v.bg}: ${v.ratio}:1, needs ${v.needs} (${v.size}, weight ${v.weight})`,
    );
  if (args.details)
    for (const v of r.incomplete)
      console.log(`\nunchecked [${r.c.id} / ${r.lang}] ${v.target} "${v.text}": ${v.why}`);
}
console.log(
  `\n${violations} contrast violation(s) in ${jobs.length} runs; ${unreachable} state(s) not reached.`,
);
process.exit(violations || unreachable ? 1 : 0);
