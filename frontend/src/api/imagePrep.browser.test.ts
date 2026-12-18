/**
 * Runs prepareImage in a real browser, because jsdom cannot decode images. Chromium comes from
 * Playwright (or the installed Google Chrome, as on GitHub's runners). sharp makes the test
 * photos and reads back what the browser made, so the checks do not trust the browser that did
 * the work: sharp reads the EXIF (libexif) and decodes the pixels (libjpeg-turbo) on its own.
 */
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type Page } from 'playwright';
import sharp, { type Sharp } from 'sharp';
import { build, type Rollup } from 'vite';
import { afterAll, describe, expect, it } from 'vitest';

// The upright test photo: four coloured quadrants, wider than tall, so a wrong turn or a
// mirror shows up as the wrong colour in a corner or as swapped width and height.
const COLOURS = {
  R: [220, 30, 30],
  G: [30, 200, 60],
  B: [30, 60, 220],
  Y: [240, 220, 30],
} as const;
type Colour = keyof typeof COLOURS;
const UPRIGHT = 'RGBY'; // top left, top right, bottom left, bottom right

function quadrants(width: number, height: number, alpha = false): Sharp {
  const channels = alpha ? 4 : 3;
  const raw = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const top = y < height / 2;
      const left = x < width / 2;
      const c = COLOURS[top ? (left ? 'R' : 'G') : left ? 'B' : 'Y'];
      const i = (y * width + x) * channels;
      raw.set(c, i);
      // With alpha, the right half is fully transparent.
      if (alpha) raw[i + 3] = left ? 255 : 0;
    }
  return sharp(raw, { raw: { width, height, channels } });
}

// How to store the upright photo so that a viewer that honours EXIF orientation n shows it
// upright. Checked below with sharp's own auto-orientation.
const STORE_FOR: Record<number, (s: Sharp) => Sharp> = {
  1: (s) => s,
  2: (s) => s.flop(),
  3: (s) => s.rotate(180),
  4: (s) => s.flip(),
  5: (s) => s.rotate(90).flip(),
  6: (s) => s.rotate(270),
  7: (s) => s.rotate(90).flop(),
  8: (s) => s.rotate(90),
};

// EXIF a phone might write: camera, time and GPS position. All of it must be gone after.
const PHONE_EXIF = {
  IFD0: { Make: 'TestPhone', Model: 'Camera 1', DateTime: '2026:12:17 10:00:00' },
  IFD3: {
    GPSLatitudeRef: 'N',
    GPSLatitude: '26/1 43/1 0/1',
    GPSLongitudeRef: 'E',
    GPSLongitude: '88/1 25/1 0/1',
  },
};

/** A JPEG as a phone writes it: pixels stored turned, with an EXIF orientation and GPS. */
async function phoneJpeg(orientation: number, width = 300, height = 200) {
  // Build the upright photo first, then store it turned for this orientation.
  const upright = await quadrants(width, height).png().toBuffer();
  return STORE_FOR[orientation]!(sharp(upright))
    .jpeg({ quality: 95 })
    .withExif(PHONE_EXIF)
    .withMetadata({ orientation })
    .toBuffer();
}

/** The colour names at the four corners (10% in from each edge), and the size. */
async function look(image: Buffer) {
  const { data, info } = await sharp(image)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const at = (fx: number, fy: number): Colour | '?' => {
    const x = Math.floor(info.width * fx);
    const y = Math.floor(info.height * fy);
    const i = (y * info.width + x) * info.channels;
    const px = [data[i]!, data[i + 1]!, data[i + 2]!];
    const hit = Object.entries(COLOURS).find(([, c]) =>
      c.every((v, j) => Math.abs(v - px[j]!) < 40),
    );
    return (hit?.[0] as Colour | undefined) ?? '?';
  };
  const corners = [at(0.1, 0.1), at(0.9, 0.1), at(0.1, 0.9), at(0.9, 0.9)].join('');
  return { corners, width: info.width, height: info.height };
}

// ---- the browser ----

let browser: Browser | undefined;
let page: Page | undefined;

async function launch(): Promise<Browser> {
  try {
    return await chromium.launch();
  } catch (bundled) {
    try {
      return await chromium.launch({ channel: 'chrome' });
    } catch {
      throw new Error(
        'No browser for the image tests. Run `pnpm --filter @wish-tree/frontend exec playwright ' +
          'install chromium` from the repository root, or install Google Chrome.',
        { cause: bundled },
      );
    }
  }
}

/** imagePrep.ts bundled for the page, as window.ImagePrep. */
async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      lib: {
        entry: fileURLToPath(new URL('./imagePrep.ts', import.meta.url)),
        formats: ['iife'],
        name: 'ImagePrep',
      },
    },
  })) as Rollup.RollupOutput[];
  const chunk = out[0]?.output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('imagePrep.ts did not bundle');
  return chunk.code;
}

async function openPage(): Promise<Page> {
  if (page) return page;
  const code = await bundle();
  browser = await launch();
  page = await browser.newPage();
  await page.setContent('<!doctype html><title>image prep</title>');
  await page.addScriptTag({ content: code });
  return page;
}

afterAll(async () => {
  await browser?.close();
});

type Prepared = { ok: true; type: string; bytes: Buffer } | { ok: false; error: string };

/** Hands the bytes to prepareImage in the page, as a picked file would be. */
async function prepareInBrowser(bytes: Buffer, type: string): Promise<Prepared> {
  const p = await openPage();
  const result = await p.evaluate(
    async ({ b64, type }) => {
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const file = new File([arr], 'photo', { type });
      const lib = (window as unknown as { ImagePrep: typeof import('./imagePrep') }).ImagePrep;
      try {
        const out = await lib.prepareImage(file);
        const url = await new Promise<string>((resolve) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result as string);
          r.readAsDataURL(out);
        });
        return { ok: true as const, type: out.type, b64: url.slice(url.indexOf(',') + 1) };
      } catch (e) {
        return { ok: false as const, error: e instanceof Error ? e.name : String(e) };
      }
    },
    { b64: bytes.toString('base64'), type },
  );
  return result.ok
    ? { ok: true, type: result.type, bytes: Buffer.from(result.b64, 'base64') }
    : result;
}

async function prepared(bytes: Buffer, type: string) {
  const out = await prepareInBrowser(bytes, type);
  if (!out.ok) throw new Error(`prepareImage failed: ${out.error}`);
  return out;
}

/** What sharp reads back: no EXIF, XMP or IPTC block, and no orientation tag. */
async function expectNoMetadata(image: Buffer) {
  const meta = await sharp(image).metadata();
  expect(meta.format).toBe('jpeg');
  expect(meta.exif).toBeUndefined();
  expect(meta.xmp).toBeUndefined();
  expect(meta.iptc).toBeUndefined();
  expect(meta.orientation).toBeUndefined();
}

describe('the test photos', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'orientation %d is stored turned, with GPS, and sharp shows it upright',
    async (n) => {
      const jpeg = await phoneJpeg(n);
      const meta = await sharp(jpeg).metadata();
      expect(meta.orientation).toBe(n);
      expect(meta.exif?.includes('TestPhone')).toBe(true);
      expect(await look(await sharp(jpeg).rotate().toBuffer())).toEqual({
        corners: UPRIGHT,
        width: 300,
        height: 200,
      });
      if (n > 1) expect((await look(jpeg)).corners).not.toBe(UPRIGHT);
    },
  );
});

describe('prepareImage in Chromium', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'turns an orientation %d JPEG upright and drops all EXIF',
    async (n) => {
      const out = await prepared(await phoneJpeg(n), 'image/jpeg');
      expect(out.type).toBe('image/jpeg');
      expect(await look(out.bytes)).toEqual({ corners: UPRIGHT, width: 300, height: 200 });
      await expectNoMetadata(out.bytes);
    },
  );

  it('re-encodes a PNG as a JPEG, with transparency on white', async () => {
    const png = await quadrants(300, 200, true).png().toBuffer();
    const out = await prepared(png, 'image/png');
    expect(out.type).toBe('image/jpeg');
    const { data, info } = await sharp(out.bytes).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([300, 200]);
    // Top left stays red; the transparent right half comes out white, not black.
    expect((await look(out.bytes)).corners.slice(0, 1)).toBe('R');
    const i = (Math.floor(info.height * 0.1) * info.width + Math.floor(info.width * 0.9)) * 3;
    expect([data[i], data[i + 1], data[i + 2]].every((v) => v! > 240)).toBe(true);
    await expectNoMetadata(out.bytes);
  });

  it('caps the longest side of an oversized photo at 2048 px', async () => {
    const out = await prepared(await phoneJpeg(1, 3000, 2000), 'image/jpeg');
    expect(await look(out.bytes)).toEqual({ corners: UPRIGHT, width: 2048, height: 1365 });
    await expectNoMetadata(out.bytes);
  });

  it('measures the cap after turning: a sideways 2000 x 4000 photo comes out 2048 x 1024', async () => {
    const out = await prepared(await phoneJpeg(6, 4000, 2000), 'image/jpeg');
    expect(await look(out.bytes)).toEqual({ corners: UPRIGHT, width: 2048, height: 1024 });
  });

  it('keeps the prepared photo well under the 10 MB upload cap', async () => {
    const out = await prepared(await phoneJpeg(1, 4032, 3024), 'image/jpeg');
    expect(out.bytes.length).toBeLessThan(10 * 1024 * 1024);
    expect(await look(out.bytes)).toMatchObject({ width: 2048, height: 1536 });
  });

  it.each([
    [
      'random bytes',
      async () => Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7919) % 256)),
    ],
    ['an empty file', async () => Buffer.alloc(0)],
    ['a JPEG cut off inside its header', async () => (await phoneJpeg(1)).subarray(0, 200)],
  ])('fails %s with ImagePrepError', async (_name, make) => {
    expect(await prepareInBrowser(await make(), 'image/jpeg')).toEqual({
      ok: false,
      error: 'ImagePrepError',
    });
  });
});
