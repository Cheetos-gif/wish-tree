import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// envDir points at the repo root so the single root .env feeds VITE_* values.
export default defineConfig({
  plugins: [react()],
  envDir: '..',
  // amazon-cognito-identity-js expects Node's `global`.
  define: { global: 'globalThis' },
  build: { sourcemap: false },
});
