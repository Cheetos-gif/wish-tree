import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// envDir points at the repo root so the single root .env feeds VITE_* values.
export default defineConfig({
  plugins: [react()],
  envDir: '..',
});
