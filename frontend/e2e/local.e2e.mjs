// End-to-end test of the offline stack (pnpm test:local, or make smoke).
//
// It starts its own Compose project, wish-tree-smoke, on ports 15173 (web), 18080 (API),
// 18333 (S3) and 18025 (Mailpit), so the everyday wish-tree-local stack and its data are never
// touched. Only the fictional sample fixtures are used. At the end it deletes that project's
// containers and volumes, and nothing else.
//
// Needs Docker with Compose 2.24+, Node, pnpm and the locked Playwright Chromium:
//   pnpm --filter @wish-tree/frontend exec playwright install chromium
//
// Nothing here talks to AWS. Uploads go to the local S3 emulator; the AI pipeline does not run,
// so no test expects a new upload to be read or redacted.
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { run } from '../../scripts/process.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROJECT = 'wish-tree-smoke';
const PORTS = { web: 15173, api: 18080, s3: 18333, mail: 18025 };
const WEB = `http://localhost:${PORTS.web}`;
const S3 = `http://localhost:${PORTS.s3}`;
const MAIL = `http://localhost:${PORTS.mail}`;
const LETTERS = 'wish-tree-local-letters';

// Child-process environment: this project's ports, and no project name from the caller.
const ENV = {
  ...process.env,
  LOCAL_WEB_PORT: String(PORTS.web),
  LOCAL_API_PORT: String(PORTS.api),
  LOCAL_S3_PORT: String(PORTS.s3),
  LOCAL_MAIL_PORT: String(PORTS.mail),
};
delete ENV.COMPOSE_PROJECT_NAME;

const BROWSER_HINT =
  'No Playwright Chromium. Run: pnpm --filter @wish-tree/frontend exec playwright install chromium';

/** Runs `docker compose --project-name wish-tree-smoke ...` from the repository root. */
function compose(args, options = {}) {
  return run('docker', ['compose', '--project-name', PROJECT, ...args], {
    cwd: ROOT,
    env: ENV,
    missingHint: 'Install Docker with Compose 2.24 or newer.',
    ...options,
  });
}

const up = () =>
  compose(['up', '--build', '--detach', '--wait', '--wait-timeout', '600', 'web', 'api']);

// ---------- HTTP helpers ----------

/** Calls the API the way the browser does: through the Vite proxy on the web origin. */
async function api(method, route, { token, body } = {}) {
  const headers = { Origin: WEB };
  if (token) headers.Authorization = token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${WEB}/api${route}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

/** Signs in as a sample account through the local session endpoint; returns the token. */
async function signIn(email) {
  const res = await fetch(`${WEB}/__local/session`, {
    method: 'POST',
    headers: { Origin: WEB, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  assert.equal(res.status, 200, `sign in as ${email}`);
  const session = await res.json();
  assert.ok(session.idToken);
  return session.idToken;
}

async function eventually(what, fn, { timeout = 30_000, interval = 500 } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      last = err;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}${last ? `: ${last.message}` : ''}`);
    }
    await new Promise((r) => setTimeout(r, interval));
  }
}

/** Waits for a Mailpit message to `to` whose text contains every string in `contains`. */
function waitForMail(to, contains) {
  return eventually(`an email to ${to}`, async () => {
    const list = await (await fetch(`${MAIL}/api/v1/messages?limit=200`)).json();
    for (const m of list.messages ?? []) {
      if (!m.To?.some((t) => t.Address === to)) continue;
      const full = await (await fetch(`${MAIL}/api/v1/message/${m.ID}`)).json();
      if (contains.every((s) => full.Text.includes(s))) return full;
    }
    return null;
  });
}

// ---------- S3 helpers ----------

const enc = (s) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const hmac = (key, s) => createHmac('sha256', key).update(s).digest();

/**
 * A SigV4 presigned GET for an object in the local S3 emulator, signed with the emulator's
 * fixed local key (not an AWS credential). Lets the test see whether an object exists.
 */
function signedGet(bucket, key) {
  const now = new Date().toISOString().replace(/[-:]|\.\d{3}/g, '');
  const date = now.slice(0, 8);
  const scope = `${date}/ap-southeast-2/s3/aws4_request`;
  const uri = `/${bucket}/${key.split('/').map(enc).join('/')}`;
  const host = `localhost:${PORTS.s3}`;
  const query = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `local/${scope}`],
    ['X-Amz-Date', now],
    ['X-Amz-Expires', '60'],
    ['X-Amz-SignedHeaders', 'host'],
  ]
    .map(([k, v]) => `${enc(k)}=${enc(v)}`)
    .sort()
    .join('&');
  const canonical = ['GET', uri, query, `host:${host}`, '', 'host', 'UNSIGNED-PAYLOAD'].join('\n');
  const toSign = ['AWS4-HMAC-SHA256', now, scope, sha256(canonical)].join('\n');
  let k = hmac('AWS4local', date);
  for (const part of ['ap-southeast-2', 's3', 'aws4_request']) k = hmac(k, part);
  const signature = createHmac('sha256', k).update(toSign).digest('hex');
  return fetch(`${S3}${uri}?${query}&X-Amz-Signature=${signature}`);
}

async function objectStatus(bucket, key) {
  const res = await signedGet(bucket, key);
  await res.arrayBuffer();
  return res.status;
}

/** POSTs a file to a presigned form: every field, then the file last, named `file`. */
async function postForm(form, bytes, { fields = {}, type = 'image/jpeg' } = {}) {
  const body = new FormData();
  for (const [k, v] of Object.entries({ ...form.fields, ...fields })) body.append(k, v);
  body.append('file', new Blob([bytes], { type }), 'photo.jpg');
  const res = await fetch(form.uploadUrl, { method: 'POST', body, headers: { Origin: WEB } });
  return { status: res.status, text: await res.text() };
}

// ---------- browser helpers ----------

let browser;
async function newPage() {
  if (!browser) {
    try {
      browser = await chromium.launch();
    } catch (err) {
      throw new Error(`${BROWSER_HINT}\n${err.message}`);
    }
  }
  const context = await browser.newContext({ locale: 'en-GB' });
  return context.newPage();
}

async function signInInBrowser(page, label) {
  await page.goto(`${WEB}/sign-in`);
  await page.getByRole('heading', { name: 'Sign in with a sample account' }).waitFor();
  await page.getByLabel(label).check();
  await page.getByRole('button', { name: 'Sign in as this account' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'));
}

/** True once every matching image has loaded real pixels. */
function imagesLoaded(page, selector) {
  return page.$$eval(selector, (imgs) =>
    imgs.length > 0 ? imgs.every((img) => img.complete && img.naturalWidth > 0) : false,
  );
}

// ---------- the test ----------

const BANNER_EN = 'Local development: these are sample accounts, not real sign-in.';
const BANNER_HI = 'लोकल डेवलपमेंट: ये नमूना खाते हैं, असली साइन इन नहीं।';
const NGO3_ADDRESS = 'Smoke test desk, 3 Sample Street, Bengaluru (not a real address)';
const NGO3_NAME = 'Demo Learning Centre Three (sample data, edited by the smoke test)';
const EDITED_TEXT = 'I want a big box of colours so I can paint the hills. (edited in review)';

describe('offline stack end to end', { concurrency: false }, () => {
  let jpeg;
  let uploadedKey;
  let donorToken;
  let browserClaimed = false;

  before(
    async () => {
      jpeg = await sharp({
        create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 120, b: 40 } },
      })
        .jpeg()
        .toBuffer();
      // Start from empty volumes: an earlier interrupted run may have left this project behind.
      await compose(['down', '--volumes', '--remove-orphans']);
      await up();
    },
    { timeout: 1_200_000 },
  );

  after(
    async () => {
      await browser?.close();
      await compose(['down', '--volumes', '--remove-orphans'], { allowFailure: true });
    },
    { timeout: 300_000 },
  );

  test(
    'the board shows the sample wishes as postcards, and a wish shows its picture',
    { timeout: 120_000 },
    async () => {
      const page = await newPage();
      await page.goto(WEB);
      await page.getByText('Cricket bat (size 5)').waitFor();
      // The cards are text postcards; the letter picture is on the wish's own page.
      const cards = await page.locator('main article').count();
      assert.ok(cards >= 6, `only ${cards} wish cards`);
      assert.equal(await page.locator('main article img').count(), 0, 'a picture on a card');

      await page.locator('main article a').first().click();
      await page.getByRole('heading', { level: 1 }).waitFor();
      await eventually('wish picture', () => imagesLoaded(page, 'main img'));
      const sources = await page.$$eval('main img', (imgs) => imgs.map((img) => img.src));
      assert.ok(sources.length >= 1, 'no picture on the wish page');
      for (const src of sources) assert.ok(src.startsWith(`${WEB}/cdn/wishes/`), src);
      await page.context().close();
    },
  );

  test(
    'local sign-in, the bilingual notice and a claim in the browser',
    { timeout: 120_000 },
    async () => {
      const page = await newPage();
      await signInInBrowser(page, 'Demo donor (has claimed wishes)');
      await page.getByText(BANNER_EN).waitFor();
      await page.locator('button[lang="hi"]').first().click();
      await page.getByText(BANNER_HI).waitFor();
      await page.locator('button[lang="en"]').first().click();
      await page.getByText(BANNER_EN).waitFor();

      await page.goto(`${WEB}/wishes/demo-wish-06`);
      await page.getByRole('button', { name: "I'll grant this wish" }).click();
      await page.getByRole('button', { name: "Yes, I'll grant it" }).click();
      await page.getByRole('heading', { name: 'Thank you! This wish is yours' }).waitFor();
      await page.getByText('Demo gate 2, 2 Example Lane, Kolkata').first().waitFor();
      await waitForMail('donor@local.test', ['Kite with spool', 'Demo gate 2, 2 Example Lane']);
      browserClaimed = true;

      // The seeded Delivered wish shows its existing thank-you picture.
      await page.goto(`${WEB}/wishes/demo-wish-05/status`);
      const note = page.getByAltText("The child's thank-you note, with names and faces hidden");
      await note.waitFor();
      assert.ok(await note.evaluate((img) => img.complete && img.naturalWidth > 0));
      await page.context().close();
    },
  );

  test(
    'an NGO uploads a letter photo through the presigned form in the browser',
    { timeout: 120_000 },
    async () => {
      const page = await newPage();
      await signInInBrowser(page, 'Staff at Demo NGO 1');
      await page.goto(`${WEB}/ngo/upload`);
      await page
        .getByText('The AI pipeline does not run locally. Photos you upload are stored')
        .waitFor();
      await page.locator('input[type="file"]').setInputFiles({
        name: 'letter.jpg',
        mimeType: 'image/jpeg',
        buffer: jpeg,
      });
      await page.getByRole('button', { name: 'Upload 1 photo' }).click();
      await page.getByRole('heading', { name: 'All letters uploaded' }).waitFor();
      await page.getByText('Stored in the local letters bucket.').waitFor();
      await page.context().close();
    },
  );

  test('a claim emails the donor, and a second donor at the same moment gets 409', async () => {
    donorToken = await signIn('donor@local.test');
    const donor2 = await signIn('donor2@local.test');

    const claim = await api('POST', '/wishes/demo-wish-08/claim', { token: donorToken });
    assert.equal(claim.status, 200);
    assert.equal(claim.json.data.dropOffAvailable, true);
    await waitForMail('donor@local.test', ['Soft toy elephant', 'Demo gate 2, 2 Example Lane']);

    const both = await Promise.all([
      api('POST', '/wishes/demo-wish-07/claim', { token: donorToken }),
      api('POST', '/wishes/demo-wish-07/claim', { token: donor2 }),
    ]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.equal(both.find((r) => r.status === 409).json.error.code, 'conflict');
    assert.equal((await api('GET', '/wishes/demo-wish-07')).json.data.status, 'Claimed');

    const anonymous = await api('POST', '/wishes/demo-wish-12/claim');
    assert.equal(anonymous.status, 401);
    const ngo = await signIn('ngo1@local.test');
    assert.equal((await api('POST', '/wishes/demo-wish-12/claim', { token: ngo })).status, 403);
  });

  test('NGO staff review, publish and turn down letters', async () => {
    const ngo1 = await signIn('ngo1@local.test');
    const ngo2 = await signIn('ngo2@local.test');

    const pending = await api('GET', '/ngo/wishes/demo-wish-01', { token: ngo1 });
    assert.equal(pending.status, 200);
    assert.equal(pending.json.data.status, 'PendingReview');
    const original = pending.json.data.originalLetterUrl;
    assert.ok(original.startsWith(`${S3}/${LETTERS}/letters/demo-ngo-1/`), original);
    const letter = await fetch(original);
    assert.equal(letter.status, 200);
    assert.equal(letter.headers.get('content-type'), 'image/png');

    // Another NGO can neither see nor publish it.
    assert.equal((await api('GET', '/ngo/wishes/demo-wish-01', { token: ngo2 })).status, 403);
    assert.equal((await api('POST', '/wishes/demo-wish-01/approve', { token: ngo2 })).status, 403);

    const review = await api('PUT', '/wishes/demo-wish-01/review', {
      token: ngo1,
      body: { wishText: EDITED_TEXT },
    });
    assert.equal(review.status, 200);
    const approve = await api('POST', '/wishes/demo-wish-01/approve', { token: ngo1 });
    assert.equal(approve.status, 200);
    assert.equal(approve.json.data.status, 'Open');
    const published = await api('GET', '/wishes/demo-wish-01');
    assert.equal(published.json.data.wishText, EDITED_TEXT);
    assert.equal(published.json.data.ngoId, undefined);
    assert.equal(published.json.data.originalLetterUrl, undefined);

    assert.equal(await objectStatus(LETTERS, 'letters/demo-ngo-1/demo-02.png'), 200);
    const reject = await api('POST', '/wishes/demo-wish-02/reject', {
      token: ngo1,
      body: { reason: 'unreadable' },
    });
    assert.equal(reject.status, 200);
    assert.equal(reject.json.data.status, 'Rejected');
    assert.equal(await objectStatus(LETTERS, 'letters/demo-ngo-1/demo-02.png'), 404);
    assert.equal((await api('GET', '/wishes/demo-wish-02')).status, 404);
  });

  test('saving an NGO address queues emails to donors who claimed before it', async () => {
    const donor2 = await signIn('donor2@local.test');
    const claim = await api('POST', '/wishes/demo-wish-11/claim', { token: donor2 });
    assert.equal(claim.status, 200);
    assert.equal(claim.json.data.dropOffAvailable, false);
    assert.ok(claim.json.data.notice);

    const ngo3 = await signIn('ngo3@local.test');
    const save = await api('PUT', '/ngo/profile', {
      token: ngo3,
      body: { name: NGO3_NAME, city: 'Bengaluru', address: NGO3_ADDRESS },
    });
    assert.equal(save.status, 200);
    assert.equal(save.json.notifiedDonors, 1);
    await waitForMail('donor2@local.test', ['demo-wish-11', NGO3_NAME, NGO3_ADDRESS]);
  });

  test('uploads keep their type, key and size limits; letters are private', async () => {
    const ngo1 = await signIn('ngo1@local.test');
    const form = async () => {
      const res = await api('POST', '/upload-url', {
        token: ngo1,
        body: { contentType: 'image/jpeg' },
      });
      assert.equal(res.status, 200);
      return res.json.data;
    };

    const good = await form();
    assert.ok(good.uploadUrl.startsWith(`${S3}/${LETTERS}`), good.uploadUrl);
    assert.equal((await postForm(good, jpeg)).status, 204);
    uploadedKey = good.fields.key;
    assert.match(uploadedKey, /^letters\/demo-ngo-1\/[A-Za-z0-9_-]+\.jpg$/);
    const stored = await signedGet(LETTERS, uploadedKey);
    assert.equal(stored.status, 200);
    assert.deepEqual(Buffer.from(await stored.arrayBuffer()), jpeg);

    const wrongType = await postForm(await form(), jpeg, {
      fields: { 'Content-Type': 'image/png' },
      type: 'image/png',
    });
    assert.equal(wrongType.status, 403, wrongType.text);

    const wrongKey = await postForm(await form(), jpeg, {
      fields: { key: 'letters/demo-ngo-2/smoke-test.jpg' },
    });
    assert.equal(wrongKey.status, 403, wrongKey.text);
    assert.equal(await objectStatus(LETTERS, 'letters/demo-ngo-2/smoke-test.jpg'), 404);

    const sized = await form();
    const tooBig = await postForm(sized, Buffer.alloc(sized.maxBytes + 1, 0xff));
    assert.equal(tooBig.status, 400, tooBig.text);
    assert.match(tooBig.text, /EntityTooLarge/);

    for (const key of [uploadedKey, 'letters/demo-ngo-1/demo-03.png']) {
      const anonymous = await fetch(`${S3}/${LETTERS}/${key}`);
      assert.equal(anonymous.status, 403, key);
    }
    const donor = await signIn('donor@local.test');
    const donorForm = await api('POST', '/upload-url', {
      token: donor,
      body: { contentType: 'image/jpeg' },
    });
    assert.equal(donorForm.status, 403);
  });

  test('a new thank-you photo is not published without the AI step', async () => {
    const ngo1 = await signIn('ngo1@local.test');
    const received = await api('PATCH', '/wishes/demo-wish-04/status', {
      token: ngo1,
      body: { status: 'GiftReceived' },
    });
    assert.equal(received.status, 200);
    const form = await api('POST', '/upload-url', {
      token: ngo1,
      body: { contentType: 'image/jpeg', purpose: 'thankYou', wishId: 'demo-wish-04' },
    });
    assert.equal(form.status, 200);
    const { thankYouNotePath } = form.json.data;
    assert.match(thankYouNotePath, /^thank-you\/demo-wish-04\//);
    assert.equal((await postForm(form.json.data, jpeg)).status, 204);

    const delivered = await api('PATCH', '/wishes/demo-wish-04/status', {
      token: ngo1,
      body: { status: 'Delivered', thankYouNotePath },
    });
    assert.equal(delivered.status, 409);
    assert.equal(delivered.json.error.code, 'note_not_ready');
    const wish = await api('GET', '/ngo/wishes/demo-wish-04', { token: ngo1 });
    assert.equal(wish.json.data.status, 'GiftReceived');
  });

  test(
    'the drop-off queue retries and dead-letters on ElasticMQ',
    { timeout: 300_000 },
    async () => {
      const { stdout } = await compose(
        [
          'exec',
          '-T',
          '--env',
          'LOCAL_INTEGRATION_TEST=1',
          'api',
          'go',
          '-C',
          '/workspace/backend',
          'test',
          './internal/localdev',
          '-run',
          '^TestQueueIntegration$',
          '-count=1',
          '-v',
        ],
        { capture: true },
      );
      assert.match(stdout, /--- PASS: TestQueueIntegration/);
    },
  );

  test('data survives a restart, and init never overwrites it', { timeout: 900_000 }, async () => {
    await compose(['stop']);
    await up();
    await compose(['run', '--rm', 'init', 'node', 'scripts/local-init.mjs', 'seed']);

    // The earlier sign-in still works, and signing in again does too.
    const mine = await api('GET', '/me/wishes', { token: donorToken });
    assert.equal(mine.status, 200);
    const ids = mine.json.data.map((w) => w.wishId);
    // demo-wish-06 is claimed by the browser test, so it is only checked when that test ran.
    const claimed = browserClaimed ? ['demo-wish-06', 'demo-wish-08'] : ['demo-wish-08'];
    for (const id of claimed) assert.ok(ids.includes(id), id);
    const again = await signIn('donor@local.test');
    assert.equal((await api('GET', '/me/wishes/demo-wish-08', { token: again })).status, 200);

    const ngo3 = await signIn('ngo3@local.test');
    const profile = await api('GET', '/ngo/profile', { token: ngo3 });
    assert.equal(profile.json.data.name, NGO3_NAME);
    assert.equal(profile.json.data.address, NGO3_ADDRESS);

    const ngo1 = await signIn('ngo1@local.test');
    const rejected = await api('GET', '/ngo/wishes/demo-wish-02', { token: ngo1 });
    assert.equal(rejected.json.data.status, 'Rejected');
    assert.equal(await objectStatus(LETTERS, 'letters/demo-ngo-1/demo-02.png'), 404);
    assert.equal((await api('GET', '/wishes/demo-wish-01')).json.data.wishText, EDITED_TEXT);
    assert.equal((await api('GET', '/wishes/demo-wish-08')).json.data.status, 'Claimed');
    assert.equal(await objectStatus(LETTERS, uploadedKey), 200);
  });

  test('empty volumes bring back the original sample data', { timeout: 900_000 }, async () => {
    await compose(['down', '--volumes']);
    await up();

    assert.equal((await api('GET', '/me/wishes', { token: donorToken })).status, 401);
    assert.equal((await api('GET', '/wishes/demo-wish-08')).json.data.status, 'Open');
    const ngo1 = await signIn('ngo1@local.test');
    const two = await api('GET', '/ngo/wishes/demo-wish-02', { token: ngo1 });
    assert.equal(two.json.data.status, 'PendingReview');
    assert.equal(await objectStatus(LETTERS, 'letters/demo-ngo-1/demo-02.png'), 200);
    const one = await api('GET', '/ngo/wishes/demo-wish-01', { token: ngo1 });
    assert.equal(one.json.data.status, 'PendingReview');
    assert.notEqual(one.json.data.wishText, EDITED_TEXT);
    const ngo3 = await signIn('ngo3@local.test');
    const profile = await api('GET', '/ngo/profile', { token: ngo3 });
    assert.notEqual(profile.json.data?.name, NGO3_NAME);
  });
});
