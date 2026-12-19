import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

// vite.config.ts is a function of the command and mode; tests use the normal serve shape, so
// __LOCAL_DEV__ is false here. The local-unit project in vitest.workspace.ts turns it on.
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
    },
  }),
);
