import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

const LOCAL_TESTS = 'src/**/*.local.test.{ts,tsx}';

// vite.config.ts is a function of the command and mode; tests use the normal serve shape, so
// __LOCAL_DEV__ is false in the root config. The local-unit project turns it on.
//
// Three kinds of tests (Vitest projects):
// - unit: the app in jsdom, which cannot decode images. __LOCAL_DEV__ is false, as in a build.
// - local-unit: *.local.test.ts(x), the offline-only sign-in, page and URL rules, with
//   __LOCAL_DEV__ true.
// - browser: *.browser.test.ts, which drive a real Chromium through Playwright from Node. It
//   does not extend the root config: no jsdom, no setup file, no app plugins.
// The Compose end-to-end test is frontend/e2e/local.e2e.mjs (pnpm test:local), outside Vitest.
export default mergeConfig(
  viteConfig({ command: 'serve', mode: 'test' }),
  defineConfig({
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      css: false,
      restoreMocks: true,
      // Fixed values so tests never read a developer's .env.
      env: {
        VITE_API_URL: 'https://api.test',
        VITE_CDN_URL: 'https://cdn.test',
        VITE_COGNITO_USER_POOL_ID: '',
        VITE_COGNITO_CLIENT_ID: '',
      },
      projects: [
        {
          extends: true,
          test: {
            name: 'unit',
            exclude: [...configDefaults.exclude, 'src/**/*.browser.test.ts', LOCAL_TESTS],
          },
        },
        {
          extends: true,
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
      ],
    },
  }),
);
