/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Relative base so the built app works on GitHub Pages under /woodworker-pro/.
// Stamped into Help > About, so it is easy to tell which version a browser has loaded.
const sha = (process.env.GITHUB_SHA ?? '').slice(0, 7) || 'local';
const built = new Date().toISOString();

export default defineConfig({
  base: './',
  define: { __BUILD__: JSON.stringify({ sha, built }) },
  plugins: [react()],
  // Tests build real solids with the CAD kernel; slow CI machines need more than the default 5 seconds.
  test: { testTimeout: 30_000 },
});
