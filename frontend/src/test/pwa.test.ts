import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// Vitest runs from frontend/. In jsdom, import.meta.url is not a file URL.
const frontend = process.cwd();
const publicDir = join(frontend, 'public');

interface ManifestIcon {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

interface Manifest {
  id: string;
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  lang: string;
  background_color: string;
  theme_color: string;
  icons: ManifestIcon[];
  shortcuts: { name: string; url: string; icons?: ManifestIcon[] }[];
}

const manifest = JSON.parse(
  readFileSync(join(publicDir, 'manifest.webmanifest'), 'utf8'),
) as Manifest;
const indexHtml = readFileSync(join(frontend, 'index.html'), 'utf8');

/** Width and height from a PNG's IHDR chunk. */
function pngSize(path: string): [number, number] {
  const buf = readFileSync(path);
  expect(buf.subarray(1, 4).toString('latin1')).toBe('PNG');
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

describe('web app manifest and icons', () => {
  it('has what a browser needs to offer an install', () => {
    expect(manifest).toMatchObject({
      id: '/',
      name: 'Wish Tree',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      lang: 'en',
      // The page colour, so the splash screen and title bar match the app.
      background_color: '#FBF4E8',
      theme_color: '#FBF4E8',
    });
    expect(manifest.short_name.length).toBeLessThanOrEqual(12);
    const png = manifest.icons.filter((i) => i.type === 'image/png');
    expect(png.map((i) => `${i.sizes} ${i.purpose}`)).toEqual(
      expect.arrayContaining(['192x192 any', '512x512 any', '512x512 maskable']),
    );
  });

  it('points every icon at a file of the size it claims', () => {
    const icons = [...manifest.icons, ...manifest.shortcuts.flatMap((s) => s.icons ?? [])];
    for (const icon of icons) {
      const path = join(publicDir, icon.src);
      expect(existsSync(path), icon.src).toBe(true);
      if (icon.type === 'image/png') {
        const [w, h] = icon.sizes.split('x').map(Number);
        expect(pngSize(path), icon.src).toEqual([w, h]);
      }
    }
    expect(pngSize(join(publicDir, 'apple-touch-icon.png'))).toEqual([180, 180]);
    // An ICO starts with reserved 0, then type 1.
    expect([...readFileSync(join(publicDir, 'favicon.ico')).subarray(0, 4)]).toEqual([0, 0, 1, 0]);
  });

  it('only offers shortcuts to pages the app has', () => {
    expect(manifest.shortcuts.map((s) => s.url)).toEqual(['/', '/my-wishes', '/ngo']);
  });

  it('links the manifest and icons from index.html', () => {
    for (const tag of [
      '<link rel="manifest" href="/manifest.webmanifest" />',
      '<link rel="icon" href="/favicon.svg" type="image/svg+xml" />',
      '<link rel="icon" href="/favicon.ico" sizes="32x32" />',
      '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
    ]) {
      expect(indexHtml).toContain(tag);
    }
  });
});
