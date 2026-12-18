import { configDefaults, defineWorkspace } from 'vitest/config';

// Two kinds of tests:
// - unit: the app in jsdom, which cannot decode images.
// - browser: *.browser.test.ts, which drive a real Chromium through Playwright from Node.
export default defineWorkspace([
  {
    extends: './vitest.config.ts',
    test: {
      name: 'unit',
      exclude: [...configDefaults.exclude, 'src/**/*.browser.test.ts'],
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
