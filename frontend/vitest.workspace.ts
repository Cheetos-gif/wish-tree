import { configDefaults, defineWorkspace } from 'vitest/config';

const LOCAL_TESTS = 'src/**/*.local.test.{ts,tsx}';

// Three kinds of tests:
// - unit: the app in jsdom, which cannot decode images. __LOCAL_DEV__ is false, as in a build.
// - local-unit: *.local.test.ts(x), the offline-only sign-in, page and URL rules, with
//   __LOCAL_DEV__ true.
// - browser: *.browser.test.ts, which drive a real Chromium through Playwright from Node.
// The Compose end-to-end test is frontend/e2e/local.e2e.mjs (pnpm test:local), outside Vitest.
export default defineWorkspace([
  {
    extends: './vitest.config.ts',
    test: {
      name: 'unit',
      exclude: [...configDefaults.exclude, 'src/**/*.browser.test.ts', LOCAL_TESTS],
    },
  },
  {
    extends: './vitest.config.ts',
    define: {
      __LOCAL_DEV__: 'true',
      __LOCAL_WEB_ORIGIN__: JSON.stringify('http://localhost:5173'),
      __LOCAL_S3_PUBLIC_ENDPOINT__: JSON.stringify('http://localhost:8333'),
    },
    test: {
      name: 'local-unit',
      include: [LOCAL_TESTS],
    },
  },
  {
    test: {
      name: 'browser',
      environment: 'node',
      include: ['src/**/*.browser.test.ts'],
      testTimeout: 30_000,
      hookTimeout: 60_000,
    },
  },
]);
