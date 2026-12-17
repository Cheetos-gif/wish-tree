import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

export default mergeConfig(
  viteConfig,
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
